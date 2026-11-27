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
  if (process.env.NODE_ENV === 'production' || /prod/i.test(databaseName) || (!localHost && !/test/i.test(databaseName))) {
    throw new Error('TEST_DATABASE_URL must point to a local database or a clearly named non-production test database.')
  }
}

test('integrity migration constraints reject invalid investor references and duplicate provider callbacks', {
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

    for (const migration of ['001_investor_applications.sql', '003_provider_workflows.sql', '004_nav_valuation.sql', '005_marketplace.sql', '011_workflow_data_integrity.sql', '011_workflow_data_integrity.sql']) {
      const sql = await readFile(new URL(`../migrations/${migration}`, import.meta.url), 'utf8')
      await client.query(sql)
    }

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
    let savepoint = 0
    async function expectConstraint(code, query, values) {
      const name = `rejected_case_${++savepoint}`
      await client.query(`SAVEPOINT ${name}`)
      await assert.rejects(client.query(query, values), (error) => error.code === code)
      await client.query(`ROLLBACK TO SAVEPOINT ${name}`)
      await client.query(`RELEASE SAVEPOINT ${name}`)
    }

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
