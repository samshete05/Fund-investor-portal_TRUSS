import 'dotenv/config'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import pg from 'pg'

const { Client } = pg
const testDatabaseUrl = process.env.TEST_DATABASE_URL

function assertSafeTestTarget(connectionString) {
  const url = new URL(connectionString)
  const databaseName = decodeURIComponent(url.pathname.replace(/^\/+/, ''))
  const localHost = ['localhost', '127.0.0.1', '::1'].includes(url.hostname)
  const isProductionTarget = process.env.NODE_ENV === 'production'
    || /(^|[./_-])prod(uction)?([./_-]|$)/i.test(`${url.hostname}/${databaseName}`)
  const clearlyNamedTestTarget = /(^|[._-])test([._-]|$)/i.test(databaseName)
    && (localHost || (
      process.env.ALLOW_REMOTE_TEST_DATABASE === 'true'
      && /(^|[.-])test([.-]|$)/i.test(url.hostname)
    ))
  if (isProductionTarget || !clearlyNamedTestTarget) {
    throw new Error('TEST_DATABASE_URL must target a local or explicitly allowed, clearly named non-production test database.')
  }
}

test('database constraints and investor application submission preserve integrity and idempotency', {
  skip: !testDatabaseUrl && 'Set TEST_DATABASE_URL to run PostgreSQL constraint integration tests.',
}, async () => {
  assertSafeTestTarget(testDatabaseUrl)
  const client = new Client({ connectionString: testDatabaseUrl })
  const schema = `constraint_test_${randomUUID().replace(/-/g, '')}`
  let transactionOpen = false

  try {
    await client.connect()
    await client.query('BEGIN')
    transactionOpen = true
    await client.query(`CREATE SCHEMA "${schema}"`)
    await client.query(`SET LOCAL search_path TO "${schema}"`)

    for (const migration of [
      '001_investor_applications.sql',
      '002_investor_workflow_functions.sql',
      '003_provider_workflows.sql',
      '004_nav_valuation.sql',
      '005_marketplace.sql',
      '006_marketplace_demo_contacts.sql',
      '007_interest_lifecycle.sql',
      '008_marketplace_requirements.sql',
      '009_marketplace_lifecycle.sql',
      '010_investor_form_fields.sql',
      '011_workflow_data_integrity.sql',
      '012_atomic_investor_application_submission.sql',
      '013_fund_of_funds_core.sql',
      '014_onboarding_states_nav_revisions.sql',
      '015_local_chain_demo.sql',
      '016_roles_and_demo_data.sql',
      '017_material_event_review.sql',
      '018_configured_investor_applications.sql',
    ]) {
      const sql = await readFile(new URL(`../migrations/${migration}`, import.meta.url), 'utf8')
      await client.query(sql)
    }

    const minimalDraft = await client.query(
      `INSERT INTO investor_applications (clerk_user_id, first_name, last_name, email)
       VALUES ('clerk_minimal_draft', 'Test', 'Applicant', 'applicant@example.test')
       RETURNING status, investor_kind, workflow_key, application_answers, acknowledged_documents`,
    )
    assert.equal(minimalDraft.rows[0].status, 'draft')
    assert.equal(minimalDraft.rows[0].investor_kind, null)
    assert.equal(minimalDraft.rows[0].workflow_key, null)
    assert.deepEqual(minimalDraft.rows[0].application_answers, {})
    assert.deepEqual(minimalDraft.rows[0].acknowledged_documents, [])

    async function addApplication(clerkUserId) {
      const result = await client.query(
        `INSERT INTO investor_applications (
          clerk_user_id,first_name,last_name,email,phone,postal_code,investor_type,
          investment_vehicle,accredited_status,qualified_purchaser_status,
          investment_horizon,risk_comfort,investment_experience,liquid_worth_range
        ) VALUES ($1,'Test','Investor',$2,'+15555550123','10001','Individual',
          'Individual','Yes','No','3–5 years','Moderate','2–5 years','Less than $150,000')
        RETURNING id`,
        [clerkUserId, `${clerkUserId}@example.test`],
      )
      return result.rows[0].id
    }

    const distributionStatusCheck = await client.query(
      `SELECT pg_get_constraintdef(oid) AS definition
       FROM pg_constraint
       WHERE conname='fund_distributions_status_check'
         AND connamespace=current_schema()::regnamespace`,
    )
    assert.match(distributionStatusCheck.rows[0].definition, /approved/)
    const operationStateCheck = await client.query(
      `SELECT pg_get_constraintdef(oid) AS definition
       FROM pg_constraint
       WHERE conname='fund_demo_chain_operations_status_check'
         AND connamespace=current_schema()::regnamespace`,
    )
    assert.match(operationStateCheck.rows[0].definition, /confirmed/)
    const roleAuditConstraint = await client.query(
      `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
       WHERE conname='portal_role_audit_new_role_check'
         AND connamespace=current_schema()::regnamespace`,
    )
    assert.match(roleAuditConstraint.rows[0].definition, /auditor_readonly/)
    const materialReviewColumns = await client.query(
      `SELECT table_name, column_name, is_nullable, column_default
       FROM information_schema.columns
       WHERE table_schema=current_schema()
         AND table_name IN ('fund_commitment_events','investor_capital_events')
         AND column_name IN ('status','reviewed_by_clerk_user_id','reviewed_at','review_note')
       ORDER BY table_name, column_name`,
    )
    assert.equal(materialReviewColumns.rowCount, 8)
    assert.ok(materialReviewColumns.rows.filter((column) => column.column_name === 'status').every((column) => column.is_nullable === 'NO' && column.column_default.includes('pending')))

    let savepoint = 0
    async function expectConstraint(code, query, values) {
      const name = `rejected_case_${++savepoint}`
      await client.query(`SAVEPOINT ${name}`)
      await assert.rejects(client.query(query, values), (error) => error.code === code)
      await client.query(`ROLLBACK TO SAVEPOINT ${name}`)
      await client.query(`RELEASE SAVEPOINT ${name}`)
    }

    const assignedApplicationId = await addApplication('assigned_case_test')
    await client.query(
      `INSERT INTO investor_compliance_assignments
       (application_id, reviewer_clerk_user_id, assigned_by_clerk_user_id)
       VALUES ($1,'reviewer_one','platform_admin_test')`,
      [assignedApplicationId],
    )
    await expectConstraint(
      '23505',
      `INSERT INTO investor_compliance_assignments
       (application_id, reviewer_clerk_user_id, assigned_by_clerk_user_id)
       VALUES ($1,'reviewer_one','platform_admin_test')`,
      [assignedApplicationId],
    )
    await client.query(
      `UPDATE investor_compliance_assignments SET revoked_at=NOW()
       WHERE application_id=$1 AND reviewer_clerk_user_id='reviewer_one'`,
      [assignedApplicationId],
    )
    await client.query(
      `INSERT INTO investor_compliance_assignments
       (application_id, reviewer_clerk_user_id, assigned_by_clerk_user_id)
       VALUES ($1,'reviewer_one','platform_admin_test')`,
      [assignedApplicationId],
    )
    await expectConstraint(
      '23514',
      `INSERT INTO portal_role_audit
       (actor_clerk_user_id,target_clerk_user_id,new_role,status)
       VALUES ('platform_admin_test','target_test','admin','pending')`,
    )

    const submission = {
      clerkUserId: 'clerk_submission_test',
      firstName: 'Initial',
      lastName: 'Applicant',
      email: 'submission@example.test',
      phone: '+15555550123',
      countryOfResidence: 'US',
      postalCode: '10001',
      referralSource: null,
      linkedInUrl: null,
      investorType: 'Institution',
      investmentVehicle: 'Other',
      accreditedStatus: 'Yes',
      qualifiedPurchaserStatus: 'No',
      investmentHorizon: '3–5 years',
      riskComfort: 'Moderate',
      investmentExperience: '2–5 years',
      liquidWorthRange: 'Less than $150,000',
      privacyAccepted: true,
      institutionName: 'Initial Holdings',
      institutionPeopleCount: 2,
      representativeTitle: 'Director',
      representativePhone: '+15555550124',
    }
    const firstSubmission = await client.query(
      'SELECT * FROM portal.submit_investor_application($1::jsonb)',
      [JSON.stringify(submission)],
    )
    const repeatedSubmission = await client.query(
      'SELECT * FROM portal.submit_investor_application($1::jsonb)',
      [JSON.stringify({ ...submission, firstName: 'Changed', institutionName: 'Changed Holdings' })],
    )
    assert.equal(firstSubmission.rows[0].id, repeatedSubmission.rows[0].id)
    assert.equal(firstSubmission.rows[0].status, 'submitted')
    const applicationReview = await client.query(
      `SELECT portal.review_investor_application($1, 'under_review', NULL, 'clerk_admin_test') AS result`,
      [firstSubmission.rows[0].id],
    )
    assert.equal(applicationReview.rows[0].result.outcome, 'reviewed')
    const informationRequest = await client.query(
      `SELECT portal.review_investor_application($1, 'more_information_required', 'Please clarify your investment vehicle.', 'clerk_admin_test') AS result`,
      [firstSubmission.rows[0].id],
    )
    assert.equal(informationRequest.rows[0].result.application.status, 'more_information_required')
    const applicantResponse = await client.query(
      `SELECT portal.respond_to_investor_application($1, 'I have provided the requested clarification.') AS result`,
      [submission.clerkUserId],
    )
    assert.equal(applicantResponse.rows[0].result.application.status, 'submitted')
    const lifecycle = await client.query(
      'SELECT status, applicant_response FROM investor_applications WHERE id=$1',
      [firstSubmission.rows[0].id],
    )
    assert.equal(lifecycle.rows[0].status, 'submitted')
    assert.equal(lifecycle.rows[0].applicant_response, 'I have provided the requested clarification.')
    const pendingApplication = await client.query(
      'SELECT first_name,institution_name FROM investor_applications WHERE id=$1',
      [firstSubmission.rows[0].id],
    )
    assert.equal(pendingApplication.rows[0].first_name, 'Initial')
    assert.equal(pendingApplication.rows[0].institution_name, 'Initial Holdings')

    await client.query(`UPDATE investor_applications SET status='rejected' WHERE id=$1`, [firstSubmission.rows[0].id])
    const resubmitted = await client.query(
      'SELECT * FROM portal.submit_investor_application($1::jsonb)',
      [JSON.stringify({ ...submission, firstName: 'Updated', institutionName: 'Updated Holdings' })],
    )
    assert.equal(resubmitted.rows[0].id, firstSubmission.rows[0].id)
    assert.equal(resubmitted.rows[0].status, 'submitted')
    const resubmittedApplication = await client.query(
      'SELECT first_name,institution_name,applicant_response FROM investor_applications WHERE id=$1',
      [firstSubmission.rows[0].id],
    )
    assert.equal(resubmittedApplication.rows[0].first_name, 'Updated')
    assert.equal(resubmittedApplication.rows[0].institution_name, 'Updated Holdings')
    assert.equal(resubmittedApplication.rows[0].applicant_response, null)

    const masterFund = await client.query(
      `INSERT INTO funds (name,fund_type,currency_code,created_by_clerk_user_id)
       VALUES ('Revision Test Fund','master','USD','clerk_admin_test') RETURNING id`,
    )
    const firstNavRevision = await client.query(
      `INSERT INTO fund_nav_snapshots (
        master_fund_id,reporting_date,valuation_as_of,currency_code,total_assets,total_expenses,
        total_liabilities,net_assets,units_outstanding,nav_per_unit,calculation_method,
        calculation_version,revision_number,submitted_by_clerk_user_id,status
      ) VALUES ($1,'2026-01-31','2026-01-31T23:59:00Z','USD',100,0,20,80,8,10,
        'assets less liabilities','net-assets-liabilities-v1',1,'clerk_preparer_test','approved')
      RETURNING id`,
      [masterFund.rows[0].id],
    )
    await client.query(
      `INSERT INTO fund_nav_snapshots (
        master_fund_id,reporting_date,valuation_as_of,currency_code,total_assets,total_expenses,
        total_liabilities,net_assets,units_outstanding,nav_per_unit,calculation_method,
        calculation_version,revision_number,supersedes_snapshot_id,submitted_by_clerk_user_id,status
      ) VALUES ($1,'2026-01-31','2026-01-31T23:59:00Z','USD',120,0,20,100,10,10,
        'assets less liabilities','net-assets-liabilities-v1',2,$2,'clerk_preparer_test','approved')`,
      [masterFund.rows[0].id, firstNavRevision.rows[0].id],
    )
    await expectConstraint(
      '23505',
      `INSERT INTO fund_nav_snapshots (
        master_fund_id,reporting_date,valuation_as_of,currency_code,total_assets,total_expenses,
        total_liabilities,net_assets,units_outstanding,nav_per_unit,calculation_method,
        calculation_version,revision_number,supersedes_snapshot_id,submitted_by_clerk_user_id,status
      ) VALUES ($1,'2026-01-31','2026-01-31T23:59:00Z','USD',120,0,20,100,10,10,
        'assets less liabilities','net-assets-liabilities-v1',2,$2,'clerk_preparer_test','approved')`,
      [masterFund.rows[0].id, firstNavRevision.rows[0].id],
    )
    const navRevisions = await client.query(
      'SELECT revision_number, supersedes_snapshot_id FROM fund_nav_snapshots WHERE master_fund_id=$1 ORDER BY revision_number',
      [masterFund.rows[0].id],
    )
    assert.deepEqual(navRevisions.rows.map((row) => row.revision_number), [1, 2])
    assert.equal(Number(navRevisions.rows[1].supersedes_snapshot_id), Number(firstNavRevision.rows[0].id))

    const applicationId = await addApplication('clerk_test_one')
    const secondApplicationId = await addApplication('clerk_test_two')
    const company = await client.query(
      `INSERT INTO companies (legal_name,jurisdiction,offering_type,created_by)
       VALUES ('Test Company','US','equity','clerk_test_seller') RETURNING id`,
    )
    const offering = await client.query(
      `INSERT INTO offerings (company_id,name,summary,risk_disclosures,use_of_proceeds,created_by)
       VALUES ($1,'Test Offering','Test summary','Test risks','Test use','clerk_test_seller') RETURNING id`,
      [company.rows[0].id],
    )
    await expectConstraint(
      '23505',
      `INSERT INTO investor_applications (
        clerk_user_id,first_name,last_name,email,phone,postal_code,investor_type,
        investment_vehicle,accredited_status,qualified_purchaser_status,
        investment_horizon,risk_comfort,investment_experience,liquid_worth_range
      ) VALUES ('clerk_test_one','Duplicate','Identity','other@example.test','+15555550124','10001',
        'Individual','Individual','Yes','No','3–5 years','Moderate','2–5 years','Less than $150,000')`,
    )

    await expectConstraint(
      '23503',
      `INSERT INTO investor_provider_workflows (
        application_id,clerk_user_id,kyc_provider,kyc_environment,esign_provider,esign_environment
      ) VALUES ($1,'clerk_test_one','persona','sandbox','docusign','sandbox')`,
      [secondApplicationId],
    )

    await expectConstraint(
      '23503',
      `INSERT INTO fund_positions (clerk_user_id,fund_name,units)
       VALUES ('clerk_missing','Test Fund',1)`,
    )

    await expectConstraint(
      '23503',
      `INSERT INTO expressions_of_interest (offering_id,investor_clerk_user_id,intended_amount)
       VALUES ($1,'clerk_missing',100)`,
      [offering.rows[0].id],
    )

    await expectConstraint(
      '23514',
      `INSERT INTO investor_provider_workflows (
        application_id,clerk_user_id,kyc_provider,kyc_status,kyc_environment,esign_provider,esign_environment
      ) VALUES ($1,'clerk_test_two','persona','pending','sandbox','docusign','sandbox')`,
      [secondApplicationId],
    )

    await expectConstraint(
      '23514',
      `INSERT INTO investor_provider_workflows (
        application_id,clerk_user_id,kyc_provider,kyc_environment,esign_provider,esign_status,esign_environment
      ) VALUES ($1,'clerk_test_two','persona','sandbox','docusign','sent','sandbox')`,
      [secondApplicationId],
    )

    await client.query(
      `INSERT INTO investor_provider_workflows (
        application_id,clerk_user_id,kyc_provider,kyc_environment,esign_provider,esign_environment
      ) VALUES ($1,'clerk_test_one','persona','sandbox','docusign','sandbox')`,
      [applicationId],
    )
    const providerReviewState = await client.query(
      'SELECT kyc_review_status FROM investor_provider_workflows WHERE application_id=$1',
      [applicationId],
    )
    assert.equal(providerReviewState.rows[0].kyc_review_status, 'not_reviewed')
    await expectConstraint(
      '23514',
      `UPDATE investor_provider_workflows SET kyc_review_status='approved' WHERE application_id=$1`,
      [applicationId],
    )
    await client.query(
      `INSERT INTO fund_positions (clerk_user_id,fund_name,units)
       VALUES ('clerk_test_one','Test Fund',1)`,
    )
    await client.query(
      `INSERT INTO expressions_of_interest (offering_id,investor_clerk_user_id,intended_amount)
       VALUES ($1,'clerk_test_one',100)`,
      [offering.rows[0].id],
    )
    await client.query(
      `INSERT INTO provider_webhook_events (provider,provider_event_id,event_type,provider_object_id)
       VALUES ('persona','event-1','inquiry.updated','case-1')`,
    )
    await expectConstraint(
      '23505',
      `INSERT INTO provider_webhook_events (provider,provider_event_id,event_type,provider_object_id)
       VALUES ('persona','event-1','inquiry.updated','case-1')`,
    )

    await expectConstraint(
      '23503',
      `INSERT INTO investor_workflow_audit (application_id,provider,provider_event_id,event_type)
       VALUES ($1,'persona','missing-event','inquiry.updated')`,
      [applicationId],
    )
    await expectConstraint(
      '23514',
      `INSERT INTO investor_workflow_audit (application_id,provider_event_id,event_type)
       VALUES ($1,'event-without-provider','inquiry.updated')`,
      [applicationId],
    )

    await client.query(
      `INSERT INTO investor_workflow_audit (application_id,provider,provider_event_id,event_type)
       VALUES ($1,'persona','event-1','inquiry.updated')`,
      [applicationId],
    )
  } finally {
    if (transactionOpen) await client.query('ROLLBACK')
    await client.end()
  }
})
