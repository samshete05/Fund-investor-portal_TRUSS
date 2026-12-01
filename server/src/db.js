import pg from 'pg'
import { agreementTransitionAllowed, claimEventOnce, kycTransitionAllowed } from './integrations/security.js'
import { integrationMode, kycProvider, esignProvider } from './integrations/config.js'

const { Pool } = pg
const connectionString = process.env.DATABASE_URL?.trim()

export const pool = connectionString
  ? new Pool({ connectionString, ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined })
  : null

function database() {
  if (!pool) throw new Error('Database is not configured.')
  return pool
}

export async function ensureInvestorApplicationDraft({ clerkUserId, firstName, lastName, email }) {
  const client = await database().connect()
  try {
    await client.query('BEGIN')
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [clerkUserId])
    let result = await client.query(
      `INSERT INTO investor_applications (clerk_user_id, first_name, last_name, email, status)
       VALUES ($1, $2, $3, $4, 'draft')
       ON CONFLICT (clerk_user_id) DO NOTHING
       RETURNING id, status`,
      [clerkUserId, firstName, lastName, email],
    )
    const created = result.rows[0]
    if (created) {
      await client.query(
        `INSERT INTO investor_application_status_events
           (application_id, actor_clerk_user_id, previous_status, new_status, note)
         VALUES ($1, $2, NULL, 'draft', 'Account registration created an application draft.')`,
        [created.id, clerkUserId],
      )
    }
    result = await client.query(
      `SELECT id, status FROM investor_applications
       WHERE clerk_user_id=$1 AND is_demo=FALSE`,
      [clerkUserId],
    )
    if (!result.rows[0]) throw new Error('Unable to create the investor application draft.')
    await client.query('COMMIT')
    return result.rows[0]
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function saveInvestorApplicationDraft({
  clerkUserId,
  firstName,
  lastName,
  email,
  investorKind,
  workflow,
  answers,
  fieldSnapshot,
  acknowledgedDocuments,
}) {
  const client = await database().connect()
  try {
    await client.query('BEGIN')
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [clerkUserId])
    const currentResult = await client.query(
      `SELECT id, status, acknowledged_documents
       FROM investor_applications
       WHERE clerk_user_id=$1 AND is_demo=FALSE
       FOR UPDATE`,
      [clerkUserId],
    )
    const current = currentResult.rows[0]
    if (!current) throw new Error('The investor application draft is not available.')
    if (!['draft', 'more_information_required', 'rejected'].includes(current.status)) {
      await client.query('ROLLBACK')
      return { outcome: 'not_editable' }
    }

    const previousAcknowledgements = Array.isArray(current.acknowledged_documents)
      ? current.acknowledged_documents
      : []
    const savedAcknowledgements = acknowledgedDocuments.map(({ id, version }) => {
      const previous = previousAcknowledgements.find((item) => item.id === id && item.version === version)
      return {
        id,
        version,
        acknowledgedAt: previous?.acknowledgedAt ?? new Date().toISOString(),
      }
    })
    const nextStatus = current.status === 'rejected' ? 'draft' : current.status
    await client.query(
      `UPDATE investor_applications
       SET first_name=$2, last_name=$3, email=$4, investor_kind=$5,
           workflow_key=$6, workflow_version=$7, workflow_jurisdiction=$8,
           workflow_fund_id=$9, application_answers=$10::jsonb,
           application_field_snapshot=$11::jsonb, acknowledged_documents=$12::jsonb,
           status=$13, submitted_at=CASE WHEN $13='draft' THEN NULL ELSE submitted_at END,
           admin_note=CASE WHEN $14='rejected' THEN NULL ELSE admin_note END,
           reviewed_by_clerk_user_id=CASE WHEN $14='rejected' THEN NULL ELSE reviewed_by_clerk_user_id END,
           reviewed_at=CASE WHEN $14='rejected' THEN NULL ELSE reviewed_at END,
           updated_at=NOW()
       WHERE id=$1`,
      [
        current.id,
        firstName,
        lastName,
        email,
        investorKind,
        workflow?.key ?? null,
        workflow?.version ?? null,
        workflow?.jurisdictionCode ?? null,
        workflow?.masterFundId ?? null,
        JSON.stringify(answers),
        JSON.stringify(fieldSnapshot),
        JSON.stringify(savedAcknowledgements),
        nextStatus,
        current.status,
      ],
    )
    if (nextStatus !== current.status) {
      await client.query(
        `INSERT INTO investor_application_status_events
           (application_id, actor_clerk_user_id, previous_status, new_status, note)
         VALUES ($1, $2, $3, $4, 'Applicant resumed an application after a prior decision.')`,
        [current.id, clerkUserId, current.status, nextStatus],
      )
    }
    await client.query('COMMIT')
    return { outcome: 'saved' }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function submitInvestorApplication(payload) {
  const client = await database().connect()
  try {
    await client.query('BEGIN')
    const result = await client.query('SELECT * FROM portal.submit_investor_application($1::jsonb)', [JSON.stringify(payload)])
    const application = result.rows[0]
    if (!application) throw new Error('Investor application was not saved.')
    await insertInvestorWorkflow(client, application.id, payload.clerkUserId)
    await client.query('COMMIT')
    return application
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

async function insertInvestorWorkflow(executor, applicationId, clerkUserId) {
  await executor.query(
    `INSERT INTO investor_provider_workflows (application_id, clerk_user_id, kyc_provider, esign_provider, kyc_environment, esign_environment)
     VALUES ($1,$2,$3,$4,$5,$5) ON CONFLICT (application_id) DO NOTHING`,
    [applicationId, clerkUserId, kycProvider, esignProvider, integrationMode],
  )
}

export async function ensureInvestorWorkflow(applicationId, clerkUserId) {
  await insertInvestorWorkflow(database(), applicationId, clerkUserId)
}

export async function getInvestorApplication(clerkUserId) {
  const result = await database().query(
    `SELECT id, clerk_user_id, first_name, last_name, email, status, admin_note,
       applicant_response, investor_kind, workflow_key, workflow_version,
       workflow_jurisdiction, workflow_fund_id, application_answers,
       application_field_snapshot, acknowledged_documents,
       reviewed_at, submitted_at, created_at, updated_at
     FROM investor_applications WHERE clerk_user_id=$1 AND is_demo=FALSE`,
    [clerkUserId],
  )
  return result.rows[0] ?? null
}

export async function submitInvestorDraft(clerkUserId) {
  const result = await database().query('SELECT portal.submit_investor_draft($1) AS result', [clerkUserId])
  return result.rows[0].result
}

export async function respondToInvestorApplication(clerkUserId, response) {
  const result = await database().query('SELECT portal.respond_to_investor_application($1, $2) AS result', [clerkUserId, response])
  return result.rows[0].result
}

export async function getInvestorProfileSnapshot(clerkUserId) {
  const result = await database().query(
    `SELECT first_name,last_name,email,phone,country_of_residence,investor_type,institution_name,representative_title
     FROM investor_applications WHERE clerk_user_id=$1 AND status='approved' AND is_demo=FALSE`,
    [clerkUserId],
  )
  return result.rows[0] ?? null
}

export async function listAdminApplications() {
  const result = await database().query(
    `SELECT id, clerk_user_id, first_name, last_name, email, phone, country_of_residence,
      postal_code, referral_source, linkedin_url, investor_type, institution_name,
      representative_title, investment_vehicle, accredited_status,
      qualified_purchaser_status, investment_horizon, risk_comfort,
      investment_experience, liquid_worth_range, investor_kind, workflow_key,
      workflow_version, workflow_jurisdiction, workflow_fund_id,
      application_answers, application_field_snapshot, acknowledged_documents, status, admin_note,
      applicant_response, created_at, reviewed_at, is_demo
     FROM investor_applications
     WHERE is_demo=FALSE
     ORDER BY created_at DESC`,
  )
  return result.rows
}

export async function getAdminDashboard() {
  const [counts, applications] = await Promise.all([
    database().query(
      `SELECT
        (SELECT COUNT(*)::int FROM investor_applications) AS total_investors,
        (SELECT COUNT(*)::int FROM investor_applications WHERE status IN ('submitted','under_review')) AS pending_investors,
        (SELECT COUNT(*)::int FROM investor_applications WHERE status='approved') AS approved_investors,
        (SELECT COUNT(*)::int FROM investor_applications WHERE status='rejected') AS rejected_investors,
        (SELECT COUNT(*)::int FROM companies) AS total_companies,
        (SELECT COUNT(*)::int FROM companies WHERE status='pending_review') AS pending_companies,
        (SELECT COUNT(*)::int FROM companies WHERE status='approved') AS approved_companies,
        (SELECT COUNT(*)::int FROM companies WHERE status='rejected') AS rejected_companies,
        (SELECT COUNT(*)::int FROM offerings WHERE status='published') AS published_offerings,
        (SELECT COUNT(*)::int FROM expressions_of_interest WHERE status NOT IN ('not_interested','withdrawn')) AS active_interest_requests,
        (SELECT COUNT(DISTINCT fund_name)::int FROM fund_positions) AS active_funds,
        (SELECT COUNT(*)::int FROM investor_applications WHERE status IN ('submitted','under_review')) +
        (SELECT COUNT(*)::int FROM companies WHERE status='pending_review') +
        (SELECT COUNT(*)::int FROM offerings WHERE status='pending_review') AS pending_reviews`,
    ),
    database().query(
      `SELECT first_name,last_name,status,created_at,submitted_at
       FROM investor_applications ORDER BY COALESCE(submitted_at,created_at) DESC LIMIT 4`,
    ),
  ])
  return {
    ...counts.rows[0],
    recent_activity: applications.rows.map((application) => ({
      title: `${application.first_name} ${application.last_name}`,
      detail: `Investor application · ${application.status}`,
      date: new Date(application.submitted_at ?? application.created_at).toLocaleDateString('en-US'),
    })),
  }
}

export async function getPublicStats() {
  const result = await database().query(
    `SELECT
      (SELECT COUNT(*)::int FROM investor_applications WHERE status='approved' AND is_demo=FALSE) AS approved_investors,
      (SELECT COUNT(*)::int FROM funds WHERE fund_type='master' AND status='active' AND is_demo=FALSE) AS active_master_funds,
      (SELECT COUNT(*)::int FROM fund_nav_snapshots WHERE status='approved' AND is_demo=FALSE) AS approved_nav_snapshots`,
  )
  return result.rows[0]
}

export async function getInvestorNav(clerkUserId) {
  const result = await database().query(
    `SELECT p.fund_name, p.units::text AS units, v.nav_per_unit::text AS nav_per_unit,
       (p.units * v.nav_per_unit)::text AS market_value, v.valuation_as_of, v.source,
       COALESCE(SUM(p.units * v.nav_per_unit) OVER (), 0)::text AS portfolio_value
     FROM fund_positions p
     JOIN investor_applications a ON a.clerk_user_id=p.clerk_user_id AND a.status='approved'
     LEFT JOIN LATERAL (
       SELECT nav_per_unit, valuation_as_of, source FROM fund_nav_valuations
       WHERE fund_name=p.fund_name AND status='approved'
       ORDER BY valuation_as_of DESC, id DESC LIMIT 1
     ) v ON TRUE
     WHERE p.clerk_user_id=$1 ORDER BY p.fund_name`, [clerkUserId],
  )
  const history = await database().query(
    `WITH ranked_history AS (
       SELECT v.id, v.fund_name, v.nav_per_unit::text AS nav_per_unit,
         v.valuation_as_of, v.source,
         ROW_NUMBER() OVER (PARTITION BY v.fund_name ORDER BY v.valuation_as_of DESC, v.id DESC) AS fund_rank
       FROM fund_nav_valuations v
       WHERE v.status='approved'
         AND EXISTS (
           SELECT 1 FROM fund_positions p
           JOIN investor_applications a ON a.clerk_user_id=p.clerk_user_id AND a.status='approved'
           WHERE p.clerk_user_id=$1 AND p.fund_name=v.fund_name
         )
     )
     SELECT id, fund_name, nav_per_unit, valuation_as_of, source
     FROM ranked_history WHERE fund_rank <= 50
     ORDER BY valuation_as_of DESC, id DESC`, [clerkUserId],
  )
  const positions = result.rows.map(({ portfolio_value, ...position }) => position)
  return { positions, portfolioValue: result.rows[0]?.portfolio_value ?? '0', history: history.rows }
}

export async function submitFundNav({ fundName, navPerUnit, valuationAsOf, source, sourceData, actor }) {
  const client = await database().connect()
  try {
    await client.query('BEGIN')
    const inserted = await client.query(
      `INSERT INTO fund_nav_valuations (fund_name, nav_per_unit, valuation_as_of, source, source_data, submitted_by)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6) RETURNING *`,
      [fundName, navPerUnit, valuationAsOf, source, JSON.stringify(sourceData), actor],
    )
    const valuation = inserted.rows[0]
    await client.query(`INSERT INTO fund_nav_audit (valuation_id,event_type,actor_clerk_user_id,details) VALUES ($1,'submitted',$2,$3::jsonb)`, [valuation.id, actor, JSON.stringify({ source, sourceData })])
    await client.query('COMMIT')
    return valuation
  } catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
}

export async function reviewFundNav(id, status, actor, note) {
  const client = await database().connect()
  try {
    await client.query('BEGIN')
    const result = await client.query(
      `UPDATE fund_nav_valuations SET status=$2, reviewed_by=$3, review_note=$4, reviewed_at=NOW()
       WHERE id=$1 AND status='pending' RETURNING *`, [id, status, actor, note],
    )
    if (!result.rowCount) { await client.query('ROLLBACK'); return null }
    await client.query(`INSERT INTO fund_nav_audit (valuation_id,event_type,actor_clerk_user_id,details) VALUES ($1,$2,$3,$4::jsonb)`, [id, status, actor, JSON.stringify({ note })])
    await client.query('COMMIT')
    return result.rows[0]
  } catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
}

export async function assignFundPosition({ clerkUserId, fundName, units, actor }) {
  const client = await database().connect()
  try {
    await client.query('BEGIN')
    const investor = await client.query(
      `SELECT 1 FROM investor_applications
       WHERE clerk_user_id=$1 AND status='approved' FOR SHARE`,
      [clerkUserId],
    )
    if (!investor.rowCount) {
      await client.query('ROLLBACK')
      return false
    }

    await client.query(
      'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
      [clerkUserId, fundName],
    )
    const previous = await client.query(
      `SELECT id, units FROM fund_positions
       WHERE clerk_user_id=$1 AND fund_name=$2 FOR UPDATE`,
      [clerkUserId, fundName],
    )
    const saved = await client.query(
      `INSERT INTO fund_positions (clerk_user_id,fund_name,units)
       VALUES ($1,$2,$3)
       ON CONFLICT (clerk_user_id,fund_name) DO UPDATE SET units=EXCLUDED.units
       RETURNING id, units`,
      [clerkUserId, fundName, units],
    )
    await client.query(
      `INSERT INTO fund_position_audit (position_id,actor_clerk_user_id,previous_units,new_units)
       VALUES ($1,$2,$3,$4)`,
      [saved.rows[0].id, actor, previous.rows[0]?.units ?? null, saved.rows[0].units],
    )
    await client.query('COMMIT')
    return true
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function reviewInvestorApplication(id, status, note, reviewer) {
  const result = await database().query('SELECT portal.review_investor_application($1, $2, $3, $4) AS result', [id, status, note, reviewer])
  return result.rows[0].result
}

export async function withApplicationLock(applicationId, operation) {
  const client = await database().connect()
  try {
    await client.query('BEGIN')
    await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [applicationId])
    const result = await operation(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function getApplicationForWorkflow(client, clerkUserId) {
  const result = await client.query(
    'SELECT id, status, first_name, last_name, email FROM investor_applications WHERE clerk_user_id=$1 AND is_demo=FALSE',
    [clerkUserId],
  )
  return result.rows[0] ?? null
}

export async function createCompany({ clerkUserId, legalName, jurisdiction, offeringType, description, authorityConfirmed }) {
  const client = await database().connect()
  try {
    await client.query('BEGIN')
    const company = await client.query(
      `INSERT INTO companies (legal_name, jurisdiction, offering_type, description, authority_confirmed, created_by)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [legalName, jurisdiction, offeringType, description, authorityConfirmed, clerkUserId],
    )
    await client.query(
      `INSERT INTO company_memberships (company_id, clerk_user_id, role) VALUES ($1,$2,'representative')`,
      [company.rows[0].id, clerkUserId],
    )
    await client.query(
      `INSERT INTO marketplace_audit_events (actor_clerk_user_id, entity_type, entity_id, event_type, new_status, details)
       VALUES ($1,'company',$2,'created','draft',$3::jsonb)`,
      [clerkUserId, company.rows[0].id, JSON.stringify({ legalName })],
    )
    await client.query('COMMIT')
    return company.rows[0]
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally { client.release() }
}

export async function createSellerOnboarding({ clerkUserId, contactEmail, legalName, displayName, jurisdiction, sector, website, representativeName, representativePhone, offeringType, description, supportingDocuments, offeringName, summary, instrumentType, targetAmount, minimumInterestAmount, maximumInterestAmount, unitPrice, openingDate, closingDate, riskDisclosures, useOfProceeds, eligibilityCriteria, documentReferences, proposedTerms }) {
  const client = await database().connect()
  try {
    await client.query('BEGIN')
    const company = await client.query(
      `INSERT INTO companies (legal_name,display_name,jurisdiction,sector,website,offering_type,description,contact_email,representative_name,representative_email,representative_phone,supporting_documents,authority_confirmed,status,created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$8,$10,$11::jsonb,TRUE,'pending_review',$12) RETURNING *`,
      [legalName, displayName, jurisdiction, sector, website, offeringType, description, contactEmail, representativeName, representativePhone, JSON.stringify(supportingDocuments), clerkUserId],
    )
    await client.query(
      `INSERT INTO company_memberships (company_id,clerk_user_id,role) VALUES ($1,$2,'representative')`,
      [company.rows[0].id, clerkUserId],
    )
    const offering = await client.query(
      `INSERT INTO offerings (company_id,name,summary,instrument_type,target_amount,minimum_interest_amount,maximum_interest_amount,unit_price,opening_date,closing_date,proposed_terms,eligibility_criteria,risk_disclosures,use_of_proceeds,document_references,status,created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13,$14,$15::jsonb,'pending_review',$16) RETURNING *`,
      [company.rows[0].id, offeringName, summary, instrumentType, targetAmount, minimumInterestAmount, maximumInterestAmount, unitPrice, openingDate, closingDate, JSON.stringify(proposedTerms), JSON.stringify(eligibilityCriteria), riskDisclosures, useOfProceeds, JSON.stringify(documentReferences), clerkUserId],
    )
    await client.query(
      `INSERT INTO offering_versions (offering_id,version_number,terms,eligibility_criteria,author_clerk_user_id,change_note)
       VALUES ($1,1,$2::jsonb,'{}'::jsonb,$3,'Initial seller onboarding draft')`,
      [offering.rows[0].id, JSON.stringify(proposedTerms), clerkUserId],
    )
    await client.query(
      `INSERT INTO marketplace_audit_events (actor_clerk_user_id,entity_type,entity_id,event_type,new_status,details)
       VALUES ($1,'company',$2,'submitted','pending_review',$3::jsonb),($1,'offering',$4,'submitted','pending_review',$3::jsonb)`,
      [clerkUserId, company.rows[0].id, JSON.stringify({ source: 'seller_signup' }), offering.rows[0].id],
    )
    await client.query('COMMIT')
    return { company: company.rows[0], offering: offering.rows[0] }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally { client.release() }
}

export async function listMemberCompanies(clerkUserId, executor = database()) {
  const result = await executor.query(
    `SELECT c.*, cm.role AS membership_role
     FROM companies c JOIN company_memberships cm ON cm.company_id=c.id
     WHERE cm.clerk_user_id=$1 AND cm.role='representative'
     ORDER BY c.created_at DESC`, [clerkUserId],
  )
  return result.rows
}

export async function listMemberOfferings(clerkUserId, executor = database()) {
  const result = await executor.query(
    `SELECT o.*, c.legal_name
     FROM offerings o JOIN companies c ON c.id=o.company_id
     JOIN company_memberships cm ON cm.company_id=c.id
     WHERE cm.clerk_user_id=$1 AND cm.role='representative'
     ORDER BY o.created_at DESC`, [clerkUserId],
  )
  return result.rows
}

export async function createOffering({ clerkUserId, companyId, name, summary, proposedTerms, eligibilityCriteria, riskDisclosures, useOfProceeds }) {
  const client = await database().connect()
  try {
    await client.query('BEGIN')
    const membership = await client.query(
      `SELECT 1 FROM company_memberships WHERE company_id=$1 AND clerk_user_id=$2 AND role='representative'`,
      [companyId, clerkUserId],
    )
    if (!membership.rowCount) {
      await client.query('ROLLBACK')
      return null
    }
    const offering = await client.query(
      `INSERT INTO offerings (company_id,name,summary,proposed_terms,eligibility_criteria,risk_disclosures,use_of_proceeds,created_by)
       VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8) RETURNING *`,
      [companyId, name, summary, JSON.stringify(proposedTerms), JSON.stringify(eligibilityCriteria), riskDisclosures, useOfProceeds, clerkUserId],
    )
    await client.query(
      `INSERT INTO offering_versions (offering_id,version_number,terms,eligibility_criteria,author_clerk_user_id,change_note)
       VALUES ($1,1,$2::jsonb,$3::jsonb,$4,'Initial draft')`,
      [offering.rows[0].id, JSON.stringify(proposedTerms), JSON.stringify(eligibilityCriteria), clerkUserId],
    )
    await client.query(
      `INSERT INTO marketplace_audit_events (actor_clerk_user_id,entity_type,entity_id,event_type,new_status)
       VALUES ($1,'offering',$2,'created','draft')`, [clerkUserId, offering.rows[0].id],
    )
    await client.query('COMMIT')
    return offering.rows[0]
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally { client.release() }
}

export async function listPublishedOfferings(clerkUserId) {
  const result = await database().query(
    `SELECT o.id,o.company_id,o.name,o.summary,o.instrument_type,o.target_amount::text,o.minimum_interest_amount::text,
           o.maximum_interest_amount::text,o.unit_price::text,o.opening_date,o.closing_date,o.proposed_terms,
           o.eligibility_criteria,o.risk_disclosures,o.use_of_proceeds,o.document_references,
           c.legal_name,c.display_name,c.contact_email,c.jurisdiction,c.sector,c.website,c.offering_type,
           e.id AS interest_id,e.status AS interest_status,e.intended_amount::text AS interest_amount,
           e.decision_note AS interest_decision_note,e.decided_at AS interest_decided_at
     FROM offerings o JOIN companies c ON c.id=o.company_id
     LEFT JOIN expressions_of_interest e ON e.offering_id=o.id AND e.investor_clerk_user_id=$1
     WHERE o.status='published' AND c.status='approved'
     ORDER BY o.created_at DESC`, [clerkUserId],
  )
  return result.rows
}

export async function createExpressionOfInterest({ investorClerkUserId, offeringId, intendedAmount, note, investorProfileSnapshot, decision = 'interested' }) {
  const client = await database().connect()
  try {
    await client.query('BEGIN')
    const allowed = await client.query(
      `SELECT o.id FROM offerings o JOIN companies c ON c.id=o.company_id
       JOIN investor_applications a ON a.clerk_user_id=$1
       WHERE o.id=$2 AND o.status='published' AND c.status='approved' AND a.status='approved'
       AND NOT EXISTS (
         SELECT 1 FROM expressions_of_interest existing
         JOIN offerings existing_offering ON existing_offering.id=existing.offering_id
         WHERE existing.investor_clerk_user_id=$1 AND existing_offering.company_id=o.company_id
       )`,
      [investorClerkUserId, offeringId],
    )
    if (!allowed.rowCount) {
      await client.query('ROLLBACK')
      return null
    }
    const inserted = await client.query(
      `INSERT INTO expressions_of_interest (offering_id,investor_clerk_user_id,intended_amount,note,investor_profile_snapshot,status)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6) RETURNING *`,
      [offeringId, investorClerkUserId, intendedAmount, note, JSON.stringify(investorProfileSnapshot), decision === 'not_interested' ? 'not_interested' : 'submitted'],
    )
    await client.query(
      `INSERT INTO marketplace_audit_events (actor_clerk_user_id,entity_type,entity_id,event_type,new_status,details)
       VALUES ($1,'expression_of_interest',$2,$3,$3,$4::jsonb)`,
      [investorClerkUserId, inserted.rows[0].id, decision === 'not_interested' ? 'not_interested' : 'submitted', JSON.stringify({ offeringId, decision })],
    )
    await client.query('COMMIT')
    return inserted.rows[0]
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally { client.release() }
}

export async function listInvestorInterests(clerkUserId) {
  const result = await database().query(
    `SELECT e.*,o.name AS offering_name,c.legal_name
     FROM expressions_of_interest e JOIN offerings o ON o.id=e.offering_id
     JOIN companies c ON c.id=o.company_id
     WHERE e.investor_clerk_user_id=$1 ORDER BY e.created_at DESC`, [clerkUserId],
  )
  return result.rows
}

export async function listAcceptedInvestorInterests(clerkUserId) {
  const result = await database().query(
    `SELECT e.id,e.intended_amount::text,e.decision_note,e.decided_at,
       o.name AS offering_name,c.legal_name
     FROM expressions_of_interest e
     JOIN offerings o ON o.id=e.offering_id
     JOIN companies c ON c.id=o.company_id
     WHERE e.investor_clerk_user_id=$1 AND e.status='accepted'
     ORDER BY e.decided_at DESC, e.created_at DESC`, [clerkUserId],
  )
  return result.rows
}

export async function listCompanyInterests(clerkUserId, executor = database()) {
  const result = await executor.query(
    `SELECT e.*,o.name AS offering_name,c.id AS company_id,c.legal_name,c.display_name,
       a.first_name,a.last_name,a.email,a.investor_type,a.institution_name,a.representative_title
     FROM expressions_of_interest e JOIN offerings o ON o.id=e.offering_id
     JOIN companies c ON c.id=o.company_id
     JOIN investor_applications a ON a.clerk_user_id=e.investor_clerk_user_id
     JOIN company_memberships cm ON cm.company_id=c.id
     WHERE cm.clerk_user_id=$1 AND cm.role IN ('reviewer','representative') AND e.status <> 'not_interested'
     ORDER BY e.created_at DESC`, [clerkUserId],
  )
  return result.rows
}

export async function decideExpression({ clerkUserId, id, status, note }) {
  const client = await database().connect()
  try {
    await client.query('BEGIN')
    const current = await client.query('SELECT status FROM expressions_of_interest WHERE id=$1 FOR UPDATE', [id])
    if (!current.rowCount) {
      await client.query('ROLLBACK')
      return null
    }
    const result = await client.query(
      `UPDATE expressions_of_interest e SET status=$2,decision_note=$3,decided_by=$1,decided_at=NOW(),updated_at=NOW()
       WHERE e.id=$4 AND EXISTS (
         SELECT 1 FROM offerings o JOIN company_memberships cm ON cm.company_id=o.company_id
         WHERE o.id=e.offering_id AND cm.clerk_user_id=$1 AND cm.role IN ('reviewer','representative')
       ) AND e.status IN ('submitted','under_review','needs_information') RETURNING e.*`,
      [clerkUserId, status, note, id],
    )
    if (!result.rowCount) {
      await client.query('ROLLBACK')
      return null
    }
    await client.query(
      `INSERT INTO marketplace_audit_events (actor_clerk_user_id,entity_type,entity_id,event_type,previous_status,new_status,details)
       VALUES ($1,'expression_of_interest',$2,'decision',$3,$4,$5::jsonb)`,
      [clerkUserId, id, current.rows[0].status, status, JSON.stringify({ note })],
    )
    await client.query('COMMIT')
    return result.rows[0]
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally { client.release() }
}

export async function reviewCompany({ id, status, note, reviewer }) {
  const client = await database().connect()
  try {
    await client.query('BEGIN')
    const currentCompany = await client.query('SELECT status FROM companies WHERE id=$1 FOR UPDATE', [id])
    if (!currentCompany.rowCount || !['pending_review', 'needs_changes'].includes(currentCompany.rows[0].status)) {
      await client.query('ROLLBACK')
      return null
    }

    const companyResult = await client.query(
      `UPDATE companies SET status=$2,review_note=$3,reviewed_by=$4,reviewed_at=NOW(),updated_at=NOW()
       WHERE id=$1 RETURNING *`,
      [id, status, note, reviewer],
    )
    if (!companyResult.rowCount) {
      await client.query('ROLLBACK')
      return null
    }
    const offeringStatus = status === 'approved' ? 'published' : ['rejected', 'suspended'].includes(status) ? 'paused' : null
    if (offeringStatus) {
      const offerings = await client.query(
        `WITH current AS (
           SELECT id,status FROM offerings
           WHERE company_id=$1 AND status IN ('pending_review','approved','published')
         )
         UPDATE offerings o SET status=$2,review_note=$3,reviewed_by=$4,reviewed_at=NOW(),updated_at=NOW()
         FROM current
         WHERE o.id=current.id
         RETURNING o.id,o.status,current.status AS previous_status`,
        [id, offeringStatus, note || `Offering updated because company is ${status}.`, reviewer],
      )
      for (const offering of offerings.rows) {
        await client.query(
          `INSERT INTO marketplace_audit_events (actor_clerk_user_id,entity_type,entity_id,event_type,previous_status,new_status,details)
           VALUES ($1,'offering',$2,'company_review',$3,$4,$5::jsonb)`,
          [reviewer, offering.id, offering.previous_status, offeringStatus, JSON.stringify({ companyId: id })],
        )
      }
    }
    await client.query(
      `INSERT INTO marketplace_audit_events (actor_clerk_user_id,entity_type,entity_id,event_type,previous_status,new_status,details)
       VALUES ($1,'company',$2,'review',$3,$4,$5::jsonb)`,
      [reviewer, id, currentCompany.rows[0].status, status, JSON.stringify({ note })],
    )
    await client.query('COMMIT')
    return companyResult.rows[0]
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally { client.release() }
}

export async function reviewOffering({ id, status, note, reviewer }) {
  const client = await database().connect()
  try {
    await client.query('BEGIN')
    const result = await client.query(
      `WITH current AS (
         SELECT o.id,o.status FROM offerings o
         WHERE o.id=$1 AND o.status IN ('pending_review','needs_changes','approved','published','paused')
           AND ($2 <> 'published' OR EXISTS (
             SELECT 1 FROM companies c WHERE c.id=o.company_id AND c.status='approved'
           ))
       )
       UPDATE offerings o SET status=$2,review_note=$3,reviewed_by=$4,reviewed_at=NOW(),updated_at=NOW()
       FROM current WHERE o.id=current.id
       RETURNING o.*,current.status AS previous_status`,
      [id, status, note, reviewer],
    )
    if (!result.rowCount) {
      await client.query('ROLLBACK')
      return null
    }
    await client.query(
      `INSERT INTO marketplace_audit_events (actor_clerk_user_id,entity_type,entity_id,event_type,previous_status,new_status,details)
       VALUES ($1,'offering',$2,'review',$3,$4,$5::jsonb)`,
      [reviewer, id, result.rows[0].previous_status, status, JSON.stringify({ note })],
    )
    await client.query('COMMIT')
    return result.rows[0]
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally { client.release() }
}

export async function getWorkflowForApplication(client, applicationId) {
  const result = await client.query(
    'SELECT * FROM investor_provider_workflows WHERE application_id=$1 AND is_demo=FALSE FOR UPDATE',
    [applicationId],
  )
  return result.rows[0] ?? null
}

export async function createKycCase(client, { applicationId, clerkUserId, provider, caseId, environment, nextAction }) {
  const result = await client.query(
    `UPDATE investor_provider_workflows SET kyc_provider=$3, kyc_case_id=$4, kyc_status='pending', kyc_next_action=$5,
      kyc_review_status='not_reviewed', kyc_reviewed_by_clerk_user_id=NULL, kyc_reviewed_at=NULL, kyc_review_note=NULL,
      kyc_environment=$6, kyc_started_at=NOW(), kyc_updated_at=NOW(), kyc_provider_updated_at=NOW(), updated_at=NOW()
     WHERE application_id=$1 AND clerk_user_id=$2 AND is_demo=FALSE AND kyc_status='not_started' AND kyc_case_id IS NULL
     RETURNING *`,
    [applicationId, clerkUserId, provider, caseId, nextAction, environment],
  )
  if (!result.rowCount) throw new Error('A verification case already exists or could not be linked to the investor application.')
  await client.query(
    `INSERT INTO investor_workflow_audit (application_id, provider, event_type, old_status, new_status, next_action, environment)
     VALUES ($1,$2,'kyc_case_started','not_started','pending',$3,$4)`,
    [applicationId, provider, nextAction, environment],
  )
  return result.rows[0]
}

export async function saveAgreementEnvelope(client, { applicationId, provider, envelopeId, environment, agreementVersion, nextAction }) {
  const result = await client.query(
    `UPDATE investor_provider_workflows SET esign_provider=$2, esign_envelope_id=$3, esign_status='sent',
      agreement_version=$4, esign_next_action=$5, esign_sent_at=NOW(), esign_provider_updated_at=NOW(),
      esign_environment=$6, updated_at=NOW()
     WHERE application_id=$1 AND is_demo=FALSE AND kyc_status='approved' AND kyc_review_status='proceed' AND esign_status='not_sent'
     RETURNING *`,
    [applicationId, provider, envelopeId, agreementVersion, nextAction, environment],
  )
  if (!result.rowCount) throw new Error('Agreement could not be started because provider evidence has not been reviewed or an agreement already exists.')
  await client.query(
    `INSERT INTO investor_workflow_audit (application_id, provider, event_type, old_status, new_status, next_action, agreement_version, environment)
     VALUES ($1,$2,'agreement_sent','not_sent','sent',$3,$4,$5)`,
    [applicationId, provider, nextAction, agreementVersion, environment],
  )
  return result.rows[0]
}

export async function reviewKycEvidence({ applicationId, decision, reviewer, note }) {
  const client = await database().connect()
  try {
    await client.query('BEGIN')
    const current = await client.query(
      `SELECT a.status AS application_status, w.kyc_status, w.kyc_case_id,
        w.kyc_review_status, w.kyc_provider, w.kyc_environment, w.esign_status
       FROM investor_applications a
       JOIN investor_provider_workflows w ON w.application_id=a.id
       WHERE a.id=$1 AND a.is_demo=FALSE AND w.is_demo=FALSE AND EXISTS (
         SELECT 1 FROM investor_compliance_assignments ca
         WHERE ca.application_id=a.id AND ca.reviewer_clerk_user_id=$2 AND ca.revoked_at IS NULL
       )
       FOR UPDATE OF a, w`,
      [applicationId, reviewer],
    )
    if (!current.rowCount) {
      await client.query('ROLLBACK')
      return { outcome: 'not_assigned' }
    }
    const workflow = current.rows[0]
    if (!['submitted', 'under_review', 'more_information_required', 'approved'].includes(workflow.application_status) || !workflow.kyc_case_id) {
      await client.query('ROLLBACK')
      return { outcome: 'case_not_ready' }
    }
    if (workflow.esign_status !== 'not_sent') {
      await client.query('ROLLBACK')
      return { outcome: 'agreement_started' }
    }
    if (decision === 'proceed' && workflow.kyc_status !== 'approved') {
      await client.query('ROLLBACK')
      return { outcome: 'provider_evidence_not_approved' }
    }
    if (workflow.kyc_review_status === decision) {
      await client.query('ROLLBACK')
      return { outcome: 'unchanged' }
    }

    await client.query(
      `UPDATE investor_provider_workflows
       SET kyc_review_status=$2, kyc_reviewed_by_clerk_user_id=$3, kyc_reviewed_at=NOW(),
         kyc_review_note=$4, updated_at=NOW()
       WHERE application_id=$1`,
      [applicationId, decision, reviewer, note],
    )
    await client.query(
      `INSERT INTO investor_workflow_audit
        (application_id, provider, actor_clerk_user_id, event_type, old_status, new_status, admin_note, environment)
       VALUES ($1,$2,$3,'kyc_evidence_review',$4,$5,$6,$7)`,
      [applicationId, workflow.kyc_provider, reviewer, workflow.kyc_review_status, decision, note, workflow.kyc_environment],
    )
    await client.query('COMMIT')
    return { outcome: 'reviewed', decision }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function getInvestorWorkflow(clerkUserId) {
  const application = await database().query(
    'SELECT id FROM investor_applications WHERE clerk_user_id=$1 AND is_demo=FALSE',
    [clerkUserId],
  )
  if (!application.rowCount) return null
  await ensureInvestorWorkflow(application.rows[0].id, clerkUserId)
  const result = await database().query(
    `SELECT a.id AS application_id, a.status AS application_status, a.is_demo,
      COALESCE(w.kyc_provider, $2) AS kyc_provider, COALESCE(w.kyc_status, 'not_started') AS kyc_status,
      COALESCE(w.kyc_review_status, 'not_reviewed') AS kyc_review_status,
      w.kyc_case_id, w.kyc_next_action,
      COALESCE(w.esign_provider, $3) AS esign_provider, COALESCE(w.esign_status, 'not_sent') AS esign_status,
      w.esign_envelope_id, w.esign_next_action, w.agreement_version,
      w.kyc_environment, w.esign_environment,
      w.kyc_started_at, w.kyc_updated_at, w.kyc_decided_at, w.esign_sent_at, w.esign_viewed_at, w.esign_signed_at, w.esign_declined_at
     FROM investor_applications a LEFT JOIN investor_provider_workflows w ON w.application_id=a.id
     WHERE a.clerk_user_id=$1 AND a.is_demo=FALSE AND COALESCE(w.is_demo,FALSE)=FALSE`,
    [clerkUserId, process.env.KYC_PROVIDER ?? 'persona', process.env.ESIGN_PROVIDER ?? 'docusign'],
  )
  if (!result.rowCount) return null
  const audit = await database().query(
    `SELECT event_type, old_status, new_status, next_action, agreement_version, created_at
     FROM investor_workflow_audit WHERE application_id=$1 ORDER BY created_at DESC LIMIT 30`,
    [result.rows[0].application_id],
  )
  return { ...result.rows[0], audit: audit.rows }
}

export async function listAssignedComplianceWorkflows(reviewerId) {
  const result = await database().query(
    `SELECT a.id AS application_id, a.status AS application_status,
      COALESCE(w.kyc_provider, $1) AS kyc_provider, COALESCE(w.kyc_status, 'not_started') AS kyc_status,
      COALESCE(w.kyc_review_status, 'not_reviewed') AS kyc_review_status,
      w.kyc_reviewed_by_clerk_user_id, w.kyc_reviewed_at, w.kyc_review_note,
      w.kyc_case_id, w.kyc_next_action, COALESCE(w.esign_provider, $2) AS esign_provider,
      COALESCE(w.esign_status, 'not_sent') AS esign_status, w.esign_envelope_id, w.esign_next_action,
      w.agreement_version, w.kyc_environment, w.esign_environment,
      w.kyc_updated_at, w.esign_sent_at, w.esign_signed_at
     FROM investor_applications a LEFT JOIN investor_provider_workflows w ON w.application_id=a.id
     JOIN investor_compliance_assignments ca ON ca.application_id=a.id
       AND ca.reviewer_clerk_user_id=$3 AND ca.revoked_at IS NULL
     WHERE a.is_demo=FALSE AND COALESCE(w.is_demo,FALSE)=FALSE
     ORDER BY a.created_at DESC`,
    [process.env.KYC_PROVIDER ?? 'persona', process.env.ESIGN_PROVIDER ?? 'docusign', reviewerId],
  )
  return result.rows
}

export async function addWorkflowAdminNote(applicationId, reviewerId, note) {
  const result = await database().query(
    `INSERT INTO investor_workflow_audit (application_id, actor_clerk_user_id, event_type, admin_note)
     SELECT a.id, $2, 'compliance_exception_note', $3 FROM investor_applications a
     WHERE a.id=$1 AND a.is_demo=FALSE AND EXISTS (
       SELECT 1 FROM investor_compliance_assignments ca
       WHERE ca.application_id=a.id AND ca.reviewer_clerk_user_id=$2 AND ca.revoked_at IS NULL
     )
     RETURNING id, created_at`, [applicationId, reviewerId, note],
  )
  return result.rows[0] ?? null
}

export async function listComplianceAssignmentCandidates() {
  const result = await database().query(
    `SELECT id AS application_id, status, is_demo, created_at
     FROM investor_applications
     WHERE is_demo=FALSE AND status IN ('submitted', 'approved', 'under_review', 'more_information_required')
     ORDER BY created_at DESC`,
  )
  return result.rows
}

export async function listComplianceAssignments() {
  const result = await database().query(
    `SELECT ca.id, ca.application_id, a.status AS application_status, a.is_demo,
      ca.reviewer_clerk_user_id, ca.assigned_by_clerk_user_id, ca.assigned_at,
      ca.revoked_by_clerk_user_id, ca.revoked_at
     FROM investor_compliance_assignments ca
     JOIN investor_applications a ON a.id=ca.application_id
     WHERE a.is_demo=FALSE
     ORDER BY ca.assigned_at DESC, ca.id DESC`,
  )
  return result.rows
}

export async function assignComplianceReviewer({ applicationId, reviewerId, actorId }) {
  const client = await database().connect()
  try {
    await client.query('BEGIN')
    const application = await client.query(
      `SELECT id FROM investor_applications
       WHERE id=$1 AND is_demo=FALSE AND status IN ('submitted', 'approved', 'under_review', 'more_information_required')
       FOR UPDATE`,
      [applicationId],
    )
    if (!application.rowCount) {
      await client.query('ROLLBACK')
      return null
    }
    await client.query(
      `UPDATE investor_compliance_assignments SET revoked_at=NOW(), revoked_by_clerk_user_id=$3
       WHERE application_id=$1 AND revoked_at IS NULL AND reviewer_clerk_user_id<>$2`,
      [applicationId, reviewerId, actorId],
    )
    const assignment = await client.query(
      `INSERT INTO investor_compliance_assignments
       (application_id, reviewer_clerk_user_id, assigned_by_clerk_user_id)
       VALUES ($1,$2,$3)
       ON CONFLICT (application_id, reviewer_clerk_user_id) WHERE revoked_at IS NULL
       DO UPDATE SET assigned_at=NOW(), assigned_by_clerk_user_id=EXCLUDED.assigned_by_clerk_user_id
       RETURNING id, application_id, reviewer_clerk_user_id, assigned_at`,
      [applicationId, reviewerId, actorId],
    )
    await client.query('COMMIT')
    return assignment.rows[0]
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function beginPortalRoleChange({ actorId, targetId, previousRole, newRole }) {
  const result = await database().query(
    `INSERT INTO portal_role_audit
       (actor_clerk_user_id, target_clerk_user_id, previous_role, new_role, status)
     VALUES ($1,$2,$3,$4,'pending') RETURNING id`,
    [actorId, targetId, previousRole, newRole],
  )
  return result.rows[0].id
}

export async function finishPortalRoleChange(id, status, failureCode = null) {
  await database().query(
    `UPDATE portal_role_audit SET status=$2, failure_code=$3,
      completed_at=CASE WHEN $2='pending' THEN NULL ELSE NOW() END
     WHERE id=$1`,
    [id, status, failureCode],
  )
}

export async function processProviderWebhook(provider, event, kind) {
  const client = await database().connect()
  try {
    await client.query('BEGIN')
    const claimed = await claimEventOnce(async () => {
      const result = await client.query(
        `INSERT INTO provider_webhook_events (provider, provider_event_id, event_type, provider_object_id, provider_created_at)
         VALUES ($1,$2,$3,$4,$5) ON CONFLICT (provider, provider_event_id) DO NOTHING RETURNING id`,
        [provider, event.id, event.type, event.objectId, event.createdAt ? new Date(event.createdAt) : null],
      )
      return result.rowCount > 0
    })
    if (!claimed) { await client.query('COMMIT'); return { duplicate: true } }

    const query = kind === 'kyc'
      ? `SELECT * FROM investor_provider_workflows WHERE kyc_provider=$1 AND kyc_case_id=$2 AND is_demo=FALSE FOR UPDATE`
      : `SELECT * FROM investor_provider_workflows WHERE esign_provider=$1 AND esign_envelope_id=$2 AND is_demo=FALSE FOR UPDATE`
    const workflowResult = await client.query(query, [provider, event.objectId])
    if (!workflowResult.rowCount) throw new Error(`No workflow is linked to provider object ${event.objectId}.`)
    const workflow = workflowResult.rows[0]
    const statusColumn = kind === 'kyc' ? 'kyc_status' : 'esign_status'
    const timestampColumn = kind === 'kyc' ? 'kyc_provider_updated_at' : 'esign_provider_updated_at'
    const environmentColumn = kind === 'kyc' ? 'kyc_environment' : 'esign_environment'
    const oldStatus = workflow[statusColumn]
    const transitionAllowed = kind === 'kyc' ? kycTransitionAllowed : agreementTransitionAllowed
    const eventTime = event.createdAt ? new Date(event.createdAt) : new Date()
    const storedTime = workflow[timestampColumn]
    const stale = storedTime && eventTime < storedTime
    const accepted = !stale && transitionAllowed(oldStatus, event.status)
    const nextStatus = accepted ? event.status : oldStatus
    const action = accepted
      ? kind === 'kyc'
        ? ({ pending: 'Complete verification with the provider.', needs_information: 'Continue with the provider and provide the requested information.', approved: 'Verification approved by provider.', rejected: 'Contact the portal administrator for help.' })[nextStatus]
        : ({ sent: 'Check your email for the secure signing link.', viewed: 'Review and sign the agreement with the provider.', signed: 'Agreement signed with the provider.', declined: 'Contact the portal administrator for help.' })[nextStatus]
      : null

    if (accepted && kind === 'kyc') {
      await client.query(
        `UPDATE investor_provider_workflows SET kyc_status=$2, kyc_next_action=$3, kyc_updated_at=NOW(),
          kyc_review_status='not_reviewed', kyc_reviewed_by_clerk_user_id=NULL,
          kyc_reviewed_at=NULL, kyc_review_note=NULL,
          kyc_provider_updated_at=$4, kyc_decided_at=CASE WHEN $2 IN ('approved','rejected') THEN $4 ELSE kyc_decided_at END,
          updated_at=NOW() WHERE id=$1`,
        [workflow.id, nextStatus, action, eventTime],
      )
    } else if (accepted) {
      await client.query(
        `UPDATE investor_provider_workflows SET esign_status=$2, esign_next_action=$3,
          esign_viewed_at=CASE WHEN $2='viewed' THEN $4 ELSE esign_viewed_at END,
          esign_signed_at=CASE WHEN $2='signed' THEN $4 ELSE esign_signed_at END,
          esign_declined_at=CASE WHEN $2='declined' THEN $4 ELSE esign_declined_at END,
          esign_provider_updated_at=$4, updated_at=NOW() WHERE id=$1`,
        [workflow.id, nextStatus, action, eventTime],
      )
      if (nextStatus === 'signed' || nextStatus === 'declined') {
        const commitmentStatus = nextStatus === 'signed' ? 'signed' : 'rejected'
        const commitment = await client.query(
          `UPDATE investor_commitments SET status=$2, signed_at=CASE WHEN $2='signed' THEN $3 ELSE signed_at END, updated_at=NOW()
           WHERE agreement_envelope_id=$1 AND status='documents_sent'
           RETURNING id`,
          [workflow.esign_envelope_id, commitmentStatus, eventTime],
        )
        if (commitment.rowCount) {
          await client.query(
            `INSERT INTO fund_audit_events
              (actor_clerk_user_id,entity_type,entity_id,event_type,source_reference,details)
             VALUES ('provider:docusign','investor_commitment',$1,$2,$3,$4::jsonb)`,
            [commitment.rows[0].id, `docusign_${nextStatus}`, event.id, JSON.stringify({ envelopeId: workflow.esign_envelope_id })],
          )
        }
      }
    }
    await client.query(
      `INSERT INTO investor_workflow_audit (
        application_id, provider, provider_event_id, event_type, old_status, new_status, next_action, agreement_version, environment
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [workflow.application_id, provider, event.id, event.type, oldStatus, nextStatus, action, workflow.agreement_version, workflow[environmentColumn]],
    )
    await client.query('COMMIT')
    return { duplicate: false, accepted }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export function requireDatabase(_req, res, next) {
  if (!pool) return res.status(503).json({ message: 'Database is not configured. Set DATABASE_URL in server/.env and restart the API.' })
  next()
}
