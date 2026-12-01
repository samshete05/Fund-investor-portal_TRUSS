import { pool } from './db.js'
import { randomUUID } from 'node:crypto'

function database() {
  if (!pool) {
    const error = new Error('Database is not configured.')
    error.status = 503
    throw error
  }
  return pool
}

function failure(status, message) {
  const error = new Error(message)
  error.status = status
  throw error
}

async function transaction(operation) {
  const client = await database().connect()
  try {
    await client.query('BEGIN')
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

async function audit(client, actor, entityType, entityId, eventType, sourceReference, details = {}) {
  await client.query(
    `INSERT INTO fund_audit_events
       (actor_clerk_user_id, entity_type, entity_id, event_type, source_reference, details)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb)`,
    [actor, entityType, entityId, eventType, sourceReference, JSON.stringify(details)],
  )
}

export async function listApprovedInvestors() {
  const result = await database().query(
    `SELECT id, clerk_user_id, first_name, last_name, email, is_demo
     FROM investor_applications WHERE status='approved' AND is_demo=FALSE
     ORDER BY last_name, first_name`,
  )
  return result.rows
}

export async function getAdminFundOverview() {
  const [funds, holdings, commitments, commitmentEvents, valuationInputs, expensesLiabilities, investorCommitments, capitalEvents, unitLedger, navSnapshots, reports, distributions, demoWallets, chainOperations] = await Promise.all([
    database().query('SELECT * FROM funds WHERE is_demo=FALSE ORDER BY fund_type, name, id'),
    database().query(
      `SELECT h.*, m.name AS master_fund_name, u.name AS underlying_fund_name,
        u.asset_class, m.currency_code
       FROM fund_holdings h
       JOIN funds m ON m.id=h.master_fund_id
       JOIN funds u ON u.id=h.underlying_fund_id
       WHERE h.is_demo=FALSE AND m.is_demo=FALSE AND u.is_demo=FALSE
       ORDER BY h.created_at DESC`,
    ),
    database().query(
      `SELECT c.*, h.master_fund_id, m.name AS master_fund_name, u.name AS underlying_fund_name
       FROM fund_commitments c
       JOIN fund_holdings h ON h.id=c.holding_id
       JOIN funds m ON m.id=h.master_fund_id
       JOIN funds u ON u.id=h.underlying_fund_id
       WHERE c.is_demo=FALSE AND h.is_demo=FALSE AND m.is_demo=FALSE AND u.is_demo=FALSE
       ORDER BY c.created_at DESC`,
    ),
    database().query(
      `SELECT e.*, c.holding_id, h.master_fund_id
       FROM fund_commitment_events e
       JOIN fund_commitments c ON c.id=e.commitment_id
       JOIN fund_holdings h ON h.id=c.holding_id
       JOIN funds m ON m.id=h.master_fund_id
       JOIN funds u ON u.id=h.underlying_fund_id
       WHERE e.is_demo=FALSE AND c.is_demo=FALSE AND h.is_demo=FALSE
         AND m.is_demo=FALSE AND u.is_demo=FALSE
       ORDER BY e.effective_at DESC, e.id DESC`,
    ),
    database().query(
      `SELECT v.*, h.underlying_fund_id, u.name AS underlying_fund_name
       FROM fund_valuation_inputs v
       JOIN funds m ON m.id=v.master_fund_id AND m.is_demo=FALSE
       LEFT JOIN fund_holdings h ON h.id=v.holding_id AND h.master_fund_id=v.master_fund_id AND h.is_demo=FALSE
       LEFT JOIN funds u ON u.id=h.underlying_fund_id AND u.is_demo=FALSE
       WHERE v.is_demo=FALSE AND (v.holding_id IS NULL OR (h.id IS NOT NULL AND u.id IS NOT NULL))
       ORDER BY v.valuation_as_of DESC, v.id DESC`,
    ),
    database().query(
      `SELECT e.* FROM fund_expenses_liabilities e
       JOIN funds f ON f.id=e.master_fund_id
       WHERE e.is_demo=FALSE AND f.is_demo=FALSE
       ORDER BY e.effective_as_of DESC, e.id DESC`,
    ),
    database().query(
      `SELECT c.*, a.clerk_user_id, a.first_name, a.last_name, a.email, f.name AS fund_name
       FROM investor_commitments c
       JOIN investor_applications a ON a.id=c.application_id
       JOIN funds f ON f.id=c.master_fund_id
       WHERE c.is_demo=FALSE AND a.is_demo=FALSE AND f.is_demo=FALSE
       ORDER BY c.created_at DESC`,
    ),
    database().query(
      `SELECT e.*, a.clerk_user_id, a.first_name, a.last_name, f.name AS fund_name
       FROM investor_capital_events e
       JOIN investor_applications a ON a.id=e.application_id
       JOIN funds f ON f.id=e.master_fund_id
       WHERE e.is_demo=FALSE AND a.is_demo=FALSE AND f.is_demo=FALSE
       ORDER BY e.effective_at DESC, e.id DESC`,
    ),
    database().query(
      `SELECT l.*, a.clerk_user_id, a.first_name, a.last_name, f.name AS fund_name
       FROM investor_unit_ledger l
       JOIN investor_applications a ON a.id=l.application_id
       JOIN funds f ON f.id=l.master_fund_id
       WHERE l.is_demo=FALSE AND a.is_demo=FALSE AND f.is_demo=FALSE
       ORDER BY l.effective_at DESC, l.id DESC`,
    ),
    database().query(
      `SELECT n.*, f.name AS fund_name
       FROM fund_nav_snapshots n JOIN funds f ON f.id=n.master_fund_id
       WHERE n.is_demo=FALSE AND f.is_demo=FALSE
       ORDER BY n.reporting_date DESC, n.revision_number DESC, n.id DESC`,
    ),
    database().query(
      `SELECT r.*, f.name AS fund_name
       FROM fund_reports r JOIN funds f ON f.id=r.master_fund_id
       WHERE r.is_demo=FALSE AND f.is_demo=FALSE
       ORDER BY r.reporting_period_end DESC, r.id DESC`,
    ),
    database().query(
      `SELECT d.*, f.name AS fund_name,
        COALESCE(SUM(a.amount),0)::text AS allocated_amount,
        COUNT(a.id)::int AS allocation_count
       FROM fund_distributions d
       JOIN funds f ON f.id=d.master_fund_id
       LEFT JOIN fund_distribution_allocations a ON a.distribution_id=d.id AND a.is_demo=FALSE
       WHERE d.is_demo=FALSE AND f.is_demo=FALSE
       GROUP BY d.id, f.name
       ORDER BY d.distribution_date DESC, d.id DESC`,
    ),
    database().query(
      `SELECT w.application_id, w.wallet_address, w.assigned_by_clerk_user_id, w.assigned_at,
        a.first_name, a.last_name, a.email
       FROM investor_demo_wallets w
       JOIN investor_applications a ON a.id=w.application_id
       WHERE w.is_demo=TRUE AND a.is_demo=FALSE
       ORDER BY a.last_name, a.first_name`,
    ),
    database().query(
      `SELECT o.*, a.first_name, a.last_name, a.email
       FROM fund_demo_chain_operations o
       LEFT JOIN investor_applications a ON a.id=o.application_id
       WHERE o.is_demo=TRUE AND (a.id IS NULL OR a.is_demo=FALSE)
       ORDER BY o.created_at DESC, o.operation_id DESC`,
    ),
  ])
  return {
    funds: funds.rows,
    holdings: holdings.rows,
    commitments: commitments.rows,
    commitmentEvents: commitmentEvents.rows,
    valuationInputs: valuationInputs.rows,
    expensesLiabilities: expensesLiabilities.rows,
    investorCommitments: investorCommitments.rows,
    capitalEvents: capitalEvents.rows,
    unitLedger: unitLedger.rows,
    navSnapshots: navSnapshots.rows,
    reports: reports.rows,
    distributions: distributions.rows,
    demoWallets: demoWallets.rows,
    chainOperations: chainOperations.rows,
    demoChainEnabled: process.env.NODE_ENV !== 'production' && process.env.DEMO_CHAIN_ENABLED === 'true',
  }
}

export async function getManagerFundOverview() {
  const [funds, holdings, valuationInputs, navSnapshots] = await Promise.all([
    database().query('SELECT * FROM funds WHERE is_demo=FALSE ORDER BY fund_type, name, id'),
    database().query(
      `SELECT h.*, m.name AS master_fund_name, u.name AS underlying_fund_name,
        u.asset_class, m.currency_code
       FROM fund_holdings h
       JOIN funds m ON m.id=h.master_fund_id
       JOIN funds u ON u.id=h.underlying_fund_id
       WHERE h.is_demo=FALSE AND m.is_demo=FALSE AND u.is_demo=FALSE
       ORDER BY h.created_at DESC`,
    ),
    database().query(
      `SELECT v.*, h.underlying_fund_id, u.name AS underlying_fund_name
       FROM fund_valuation_inputs v
       JOIN funds m ON m.id=v.master_fund_id AND m.is_demo=FALSE
       LEFT JOIN fund_holdings h ON h.id=v.holding_id AND h.master_fund_id=v.master_fund_id AND h.is_demo=FALSE
       LEFT JOIN funds u ON u.id=h.underlying_fund_id AND u.is_demo=FALSE
       WHERE v.is_demo=FALSE AND (v.holding_id IS NULL OR (h.id IS NOT NULL AND u.id IS NOT NULL))
       ORDER BY v.valuation_as_of DESC, v.id DESC`,
    ),
    database().query(
      `SELECT n.*, f.name AS fund_name FROM fund_nav_snapshots n
       JOIN funds f ON f.id=n.master_fund_id
      WHERE n.is_demo=FALSE AND f.is_demo=FALSE
       ORDER BY n.reporting_date DESC, n.revision_number DESC, n.id DESC`,
    ),
  ])
  return {
    funds: funds.rows,
    holdings: holdings.rows,
    commitments: [],
    commitmentEvents: [],
    valuationInputs: valuationInputs.rows,
    expensesLiabilities: [],
    investorCommitments: [],
    capitalEvents: [],
    unitLedger: [],
    navSnapshots: navSnapshots.rows,
    reports: [],
    distributions: [],
    demoWallets: [],
    chainOperations: [],
    demoChainEnabled: false,
  }
}

export async function createFund({ name, fundType, assetClass, currencyCode, description, sourceReference, tokenSymbol, tokenUnitsPerFundUnit, actor }) {
  return transaction(async (client) => {
    const result = await client.query(
      `INSERT INTO funds
        (name, fund_type, asset_class, currency_code, description, source_reference,
         token_symbol, token_units_per_fund_unit, created_by_clerk_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING *`,
      [name, fundType, assetClass, currencyCode, description, sourceReference, tokenSymbol, tokenUnitsPerFundUnit, actor],
    )
    const fund = result.rows[0]
    await audit(client, actor, 'fund', fund.id, 'created', sourceReference, { fundType, assetClass, currencyCode })
    return fund
  })
}

export async function updateFundStatus(id, status, actor, sourceReference) {
  return transaction(async (client) => {
    const result = await client.query(
      `UPDATE funds SET status=$2, updated_at=NOW()
       WHERE id=$1
         AND ((status='draft' AND $2 IN ('active','closed')) OR (status='active' AND $2='closed'))
       RETURNING *`,
      [id, status],
    )
    if (!result.rowCount) return null
    await audit(client, actor, 'fund', id, `status_${status}`, sourceReference)
    return result.rows[0]
  })
}

export async function createFundHolding({ masterFundId, underlyingFundId, sourceReference, managerNote, actor }) {
  return transaction(async (client) => {
    const funds = await client.query(
      `SELECT id, fund_type, currency_code, status FROM funds WHERE id=ANY($1::bigint[]) FOR SHARE`,
      [[masterFundId, underlyingFundId]],
    )
    const master = funds.rows.find((fund) => Number(fund.id) === Number(masterFundId))
    const underlying = funds.rows.find((fund) => Number(fund.id) === Number(underlyingFundId))
    if (!master || !underlying || master.fund_type !== 'master' || underlying.fund_type !== 'underlying') {
      failure(400, 'Choose an existing master fund and an underlying fund.')
    }
    if (master.status === 'closed' || underlying.status === 'closed') failure(409, 'Closed funds cannot be linked as a new holding.')
    if (master.currency_code !== underlying.currency_code) failure(409, 'Cross-currency holdings require an approved conversion model, which is not configured.')

    const result = await client.query(
      `INSERT INTO fund_holdings
        (master_fund_id, underlying_fund_id, source_reference, manager_note, created_by_clerk_user_id)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [masterFundId, underlyingFundId, sourceReference, managerNote, actor],
    )
    await audit(client, actor, 'holding', result.rows[0].id, 'selected', sourceReference, { masterFundId, underlyingFundId })
    return result.rows[0]
  })
}

export async function updateFundHoldingStatus(id, status, actor, sourceReference) {
  return transaction(async (client) => {
    const result = await client.query(
      `UPDATE fund_holdings SET status=$2
       WHERE id=$1
         AND (($2='active' AND status='selected' AND EXISTS (
           SELECT 1 FROM funds m JOIN funds u ON u.id=fund_holdings.underlying_fund_id
           WHERE m.id=fund_holdings.master_fund_id AND m.status='active' AND u.status='active'
         )) OR ($2='exited' AND status='active'))
       RETURNING *`,
      [id, status],
    )
    if (!result.rowCount) return null
    await audit(client, actor, 'holding', id, `status_${status}`, sourceReference)
    return result.rows[0]
  })
}

export async function createFundCommitment({ holdingId, commitmentAmount, currencyCode, commitmentDate, sourceReference, sourceNote, actor }) {
  return transaction(async (client) => {
    const result = await client.query(
      `SELECT h.id, h.master_fund_id, h.underlying_fund_id, h.status AS holding_status,
        m.currency_code AS master_currency, u.currency_code AS underlying_currency
       FROM fund_holdings h
       JOIN funds m ON m.id=h.master_fund_id
       JOIN funds u ON u.id=h.underlying_fund_id
       WHERE h.id=$1 FOR SHARE`,
      [holdingId],
    )
    const holding = result.rows[0]
    if (!holding) failure(404, 'Fund holding not found.')
    if (holding.holding_status === 'exited') failure(409, 'A commitment cannot be added to an exited holding.')
    if (holding.master_currency !== currencyCode || holding.underlying_currency !== currencyCode) {
      failure(409, 'Commitments must use the fund currency until currency conversion is configured.')
    }
    const inserted = await client.query(
      `INSERT INTO fund_commitments
        (holding_id, commitment_amount, currency_code, commitment_date, source_reference, source_note, created_by_clerk_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [holdingId, commitmentAmount, currencyCode, commitmentDate, sourceReference, sourceNote, actor],
    )
    await audit(client, actor, 'fund_commitment', inserted.rows[0].id, 'created', sourceReference, { holdingId, commitmentAmount, currencyCode })
    return inserted.rows[0]
  })
}

export async function createFundCommitmentEvent({ commitmentId, eventType, amount, currencyCode, effectiveAt, sourceReference, sourceNote, actor }) {
  return transaction(async (client) => {
    const commitment = await client.query(
      `SELECT c.id, c.currency_code, c.status, c.is_demo
       FROM fund_commitments c WHERE c.id=$1 AND c.is_demo=FALSE FOR SHARE`,
      [commitmentId],
    )
    if (!commitment.rowCount) failure(404, 'Underlying fund commitment not found.')
    if (commitment.rows[0].status !== 'approved') failure(409, 'Only approved underlying fund commitments can have capital events.')
    if (commitment.rows[0].currency_code !== currencyCode) failure(409, 'Capital event currency must match the commitment currency.')
    const result = await client.query(
      `INSERT INTO fund_commitment_events
        (commitment_id, event_type, amount, currency_code, effective_at, source_reference, source_note, recorded_by_clerk_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [commitmentId, eventType, amount, currencyCode, effectiveAt, sourceReference, sourceNote, actor],
    )
    await audit(client, actor, 'commitment_event', result.rows[0].id, eventType, sourceReference, { commitmentId, amount, currencyCode })
    return result.rows[0]
  })
}

export async function createValuationInput({ masterFundId, holdingId, inputType, lineItemKey, valueAmount, currencyCode, valuationAsOf, sourceName, sourceReference, sourceNote, sourceData, actor }) {
  return transaction(async (client) => {
    const fund = await client.query('SELECT fund_type, currency_code, status FROM funds WHERE id=$1 FOR SHARE', [masterFundId])
    if (!fund.rowCount || fund.rows[0].fund_type !== 'master') failure(404, 'Master fund not found.')
    if (fund.rows[0].status === 'closed') failure(409, 'Closed funds cannot receive new valuation inputs.')
    if (fund.rows[0].currency_code !== currencyCode) failure(409, 'Valuation input currency must match the master fund currency.')
    if (inputType === 'holding_value') {
      const holding = await client.query(
        `SELECT id, status FROM fund_holdings WHERE id=$1 AND master_fund_id=$2 FOR SHARE`,
        [holdingId, masterFundId],
      )
      if (!holding.rowCount || holding.rows[0].status !== 'active') failure(409, 'Choose an active holding in this master fund for a holding valuation.')
    }
    const inserted = await client.query(
      `INSERT INTO fund_valuation_inputs
        (master_fund_id, holding_id, input_type, line_item_key, value_amount, currency_code, valuation_as_of,
         source_name, source_reference, source_note, source_data, submitted_by_clerk_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12) RETURNING *`,
      [masterFundId, holdingId, inputType, lineItemKey, valueAmount, currencyCode, valuationAsOf, sourceName, sourceReference, sourceNote, JSON.stringify(sourceData), actor],
    )
    await audit(client, actor, 'valuation_input', inserted.rows[0].id, 'submitted', sourceReference, { inputType, lineItemKey, valueAmount, currencyCode, valuationAsOf })
    return inserted.rows[0]
  })
}

export async function createExpenseLiability({ masterFundId, entryType, description, amount, currencyCode, effectiveAsOf, dueDate, sourceReference, sourceNote, actor }) {
  return transaction(async (client) => {
    const fund = await client.query('SELECT fund_type, currency_code FROM funds WHERE id=$1 FOR SHARE', [masterFundId])
    if (!fund.rowCount || fund.rows[0].fund_type !== 'master') failure(404, 'Master fund not found.')
    if (fund.rows[0].currency_code !== currencyCode) failure(409, 'Expense/liability currency must match the master fund currency.')
    const result = await client.query(
      `INSERT INTO fund_expenses_liabilities
        (master_fund_id, entry_type, description, amount, currency_code, effective_as_of, due_date,
         source_reference, source_note, submitted_by_clerk_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [masterFundId, entryType, description, amount, currencyCode, effectiveAsOf, dueDate, sourceReference, sourceNote, actor],
    )
    await audit(client, actor, 'expense_liability', result.rows[0].id, 'submitted', sourceReference, { entryType, amount, currencyCode, effectiveAsOf })
    return result.rows[0]
  })
}

export async function reviewFundSource({ recordType, id, status, actor, note }) {
  const targets = {
    valuation: 'fund_valuation_inputs',
    expense_liability: 'fund_expenses_liabilities',
    underlying_commitment: 'fund_commitments',
    commitment_event: 'fund_commitment_events',
    capital_event: 'investor_capital_events',
    unit_entry: 'investor_unit_ledger',
    report: 'fund_reports',
  }
  const table = targets[recordType]
  if (!table) failure(400, 'Unsupported fund record type.')
  return transaction(async (client) => {
    if (recordType === 'unit_entry' && status === 'approved') {
      const entry = await client.query(
        `SELECT application_id, master_fund_id, entry_type, effective_at, units_delta
         FROM investor_unit_ledger
         WHERE id=$1 AND status='pending' AND is_demo=FALSE
         FOR UPDATE`,
        [id],
      )
      if (!entry.rowCount) return null
      const unit = entry.rows[0]
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtextextended($1::text || ':' || $2::text, 0))`,
        [unit.application_id, unit.master_fund_id],
      )
      const balance = await client.query(
        `WITH ledger_events AS (
           SELECT id, effective_at, units_delta
           FROM investor_unit_ledger
           WHERE application_id=$1 AND master_fund_id=$2 AND status='approved' AND is_demo=FALSE
           UNION ALL
           SELECT id, effective_at, units_delta
           FROM investor_unit_ledger WHERE id=$3
         ), balances AS (
           SELECT SUM(units_delta) OVER (ORDER BY effective_at, id) AS units
           FROM ledger_events
         )
         SELECT COALESCE(BOOL_AND(units >= 0), TRUE) AS valid FROM balances`,
        [unit.application_id, unit.master_fund_id, id],
      )
      if (!balance.rows[0].valid) failure(409, 'Approving this unit entry would make the investor balance negative.')
      if (unit.entry_type === 'issue') {
        const capital = await client.query(
          `SELECT (
             COALESCE(SUM(amount) FILTER (WHERE event_type='capital_received'),0) -
             COALESCE(SUM(amount) FILTER (WHERE event_type='capital_returned'),0)
           ) > 0 AS valid
           FROM investor_capital_events
           WHERE application_id=$1 AND master_fund_id=$2 AND effective_at<=$3
             AND status='approved' AND is_demo=FALSE`,
          [unit.application_id, unit.master_fund_id, unit.effective_at],
        )
        if (!capital.rows[0].valid) failure(409, 'An issue entry requires approved, unreturned capital at its effective date.')
      }
    }

    if (recordType === 'capital_event' && status === 'approved') {
      const event = await client.query(
        `SELECT application_id, master_fund_id, event_type, amount, effective_at
         FROM investor_capital_events
         WHERE id=$1 AND status='pending' AND is_demo=FALSE
         FOR UPDATE`,
        [id],
      )
      if (!event.rowCount) return null
      const item = event.rows[0]
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtextextended($1::text || ':' || $2::text, 0))`,
        [item.application_id, item.master_fund_id],
      )
      const totals = await client.query(
        `SELECT
           COALESCE((SELECT SUM(requested_amount) FROM investor_commitments
             WHERE application_id=$1 AND master_fund_id=$2 AND status='approved' AND is_demo=FALSE),0)::numeric AS approved_commitment,
           COALESCE(SUM(amount) FILTER (WHERE event_type='capital_received' AND status='approved'),0)::numeric AS received,
           COALESCE(SUM(amount) FILTER (WHERE event_type='capital_returned' AND status='approved'),0)::numeric AS returned
         FROM investor_capital_events
         WHERE application_id=$1 AND master_fund_id=$2 AND effective_at<=$3 AND is_demo=FALSE`,
        [item.application_id, item.master_fund_id, item.effective_at],
      )
      const total = totals.rows[0]
      const valid = item.event_type === 'capital_received'
        ? await client.query(
          'SELECT $1::numeric + $2::numeric <= $3::numeric AS valid',
          [total.received, item.amount, total.approved_commitment],
        )
        : await client.query(
          'SELECT $1::numeric <= $2::numeric - $3::numeric AS valid',
          [item.amount, total.received, total.returned],
        )
      if (!valid.rows[0].valid) {
        failure(409, item.event_type === 'capital_received'
          ? 'Approving this capital receipt would exceed the approved subscription amount.'
          : 'Approving this capital return would exceed approved capital received less prior returns.')
      }
    }

    const result = await client.query(
      `UPDATE ${table}
       SET status=$2, reviewed_by_clerk_user_id=$3, reviewed_at=NOW()
       ${['report', 'commitment_event', 'capital_event', 'unit_entry'].includes(recordType) ? ', review_note=$4' : ''}
       WHERE id=$1 AND status IN ('pending','draft') AND is_demo=FALSE RETURNING *`,
      ['report', 'commitment_event', 'capital_event', 'unit_entry'].includes(recordType)
        ? [id, status, actor, note]
        : [id, status, actor],
    )
    if (!result.rowCount) return null
    await audit(client, actor, recordType, id, `review_${status}`, null, { note })
    return result.rows[0]
  })
}

export async function createInvestorCommitment({ clerkUserId, masterFundId, requestedAmount, sourceReference }) {
  return transaction(async (client) => {
    const result = await client.query(
      `INSERT INTO investor_commitments (application_id, master_fund_id, requested_amount, currency_code, source_reference)
       SELECT a.id, f.id, $3, f.currency_code, $4
       FROM investor_applications a
       JOIN funds f ON f.id=$2 AND f.fund_type='master' AND f.status='active'
       JOIN investor_provider_workflows w ON w.application_id=a.id AND w.kyc_status='approved'
       WHERE a.clerk_user_id=$1 AND a.status='approved'
         AND w.esign_envelope_id IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM investor_commitments existing
           WHERE existing.application_id=a.id AND existing.status IN ('pending','documents_sent','signed','approved')
         )
       RETURNING *`,
      [clerkUserId, masterFundId, requestedAmount, sourceReference],
    )
    if (!result.rowCount) failure(409, 'An approved application, approved verification, active master fund, and no existing subscription workflow are required. The current DocuSign workflow supports one subscription envelope per investor account.')
    await audit(client, clerkUserId, 'investor_commitment', result.rows[0].id, 'requested', sourceReference, { requestedAmount })
    return result.rows[0]
  })
}

export async function getPendingInvestorCommitment(client, applicationId) {
  const result = await client.query(
    `SELECT id, master_fund_id, requested_amount::text, currency_code
     FROM investor_commitments
     WHERE application_id=$1 AND status='pending'
     ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
    [applicationId],
  )
  return result.rows[0] ?? null
}

export async function linkInvestorCommitmentAgreement(client, { commitmentId, envelopeId, agreementVersion, actor }) {
  const result = await client.query(
    `UPDATE investor_commitments SET status='documents_sent', agreement_envelope_id=$2, agreement_version=$3, updated_at=NOW()
     WHERE id=$1 AND status='pending' RETURNING id`,
    [commitmentId, envelopeId, agreementVersion],
  )
  if (!result.rowCount) failure(409, 'The subscription request is no longer waiting for documents.')
  await audit(client, actor, 'investor_commitment', commitmentId, 'documents_sent', envelopeId, { agreementVersion })
  return result.rows[0]
}

export async function reviewInvestorCommitment({ id, status, actor, sourceReference, note }) {
  return transaction(async (client) => {
    const result = await client.query(
      `UPDATE investor_commitments
       SET status=$2, review_note=$3, reviewed_by_clerk_user_id=$4, reviewed_at=NOW(), updated_at=NOW()
       WHERE id=$1 AND (($2='approved' AND status='signed') OR ($2='rejected' AND status IN ('pending','documents_sent','signed')))
       RETURNING *`,
      [id, status, note, actor],
    )
    if (!result.rowCount) return null
    await audit(client, actor, 'investor_commitment', id, `review_${status}`, sourceReference)
    return result.rows[0]
  })
}

export async function recordInvestorCapitalEvent({ applicationId, masterFundId, eventType, amount, currencyCode, effectiveAt, sourceReference, sourceNote, actor }) {
  return transaction(async (client) => {
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtextextended($1::text || ':' || $2::text, 0))`,
      [applicationId, masterFundId],
    )
    const result = await client.query(
      `SELECT a.id, f.fund_type, f.currency_code,
        EXISTS (
          SELECT 1 FROM investor_commitments c
          WHERE c.application_id=a.id AND c.master_fund_id=f.id AND c.status='approved' AND c.is_demo=FALSE
        ) AS has_approved_commitment
       FROM investor_applications a CROSS JOIN funds f
       WHERE a.id=$1 AND a.status='approved' AND a.is_demo=FALSE
         AND f.id=$2 AND f.fund_type='master' AND f.is_demo=FALSE
       FOR SHARE OF a, f`,
      [applicationId, masterFundId],
    )
    if (!result.rowCount) failure(404, 'Approved investor or master fund not found.')
    if (result.rows[0].currency_code !== currencyCode) failure(409, 'Capital event currency must match the master fund currency.')
    if (eventType === 'capital_received' && !result.rows[0].has_approved_commitment) {
      failure(409, 'Capital can be recorded only after a signed subscription request is approved.')
    }
    const balances = await client.query(
      `SELECT
         COALESCE((SELECT SUM(requested_amount) FROM investor_commitments
           WHERE application_id=$1 AND master_fund_id=$2 AND status='approved' AND is_demo=FALSE),0)::numeric AS approved_amount,
         COALESCE(SUM(amount) FILTER (WHERE event_type='capital_received'),0)::numeric AS received,
         COALESCE(SUM(amount) FILTER (WHERE event_type='capital_returned'),0)::numeric AS returned
       FROM investor_capital_events
       WHERE application_id=$1 AND master_fund_id=$2 AND effective_at<=$3
         AND status IN ('pending','approved') AND is_demo=FALSE`,
      [applicationId, masterFundId, effectiveAt],
    )
    const balance = balances.rows[0]
    if (eventType === 'capital_received') {
      const exceedsApproved = await client.query(
        'SELECT ($1::numeric + $2::numeric) > $3::numeric AS exceeds',
        [balance.received, amount, balance.approved_amount],
      )
      if (exceedsApproved.rows[0].exceeds) failure(409, 'Recorded capital received cannot exceed the approved subscription request amount.')
    } else {
      const exceedsReceived = await client.query(
        'SELECT $1::numeric > ($2::numeric - $3::numeric) AS exceeds',
        [amount, balance.received, balance.returned],
      )
      if (exceedsReceived.rows[0].exceeds) failure(409, 'A capital return cannot exceed recorded capital received less prior returns.')
    }
    const inserted = await client.query(
      `INSERT INTO investor_capital_events
        (application_id, master_fund_id, event_type, amount, currency_code, effective_at, source_reference, source_note, recorded_by_clerk_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [applicationId, masterFundId, eventType, amount, currencyCode, effectiveAt, sourceReference, sourceNote, actor],
    )
    await audit(client, actor, 'investor_capital_event', inserted.rows[0].id, eventType, sourceReference, { applicationId, masterFundId, amount, currencyCode })
    return inserted.rows[0]
  })
}

export async function recordInvestorUnits({ applicationId, masterFundId, entryType, unitsDelta, effectiveAt, sourceReference, sourceNote, actor }) {
  return transaction(async (client) => {
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtextextended($1::text || ':' || $2::text, 0))`,
      [applicationId, masterFundId],
    )
    const access = await client.query(
      `SELECT a.id, f.id AS fund_id, f.fund_type, f.status
       FROM investor_applications a CROSS JOIN funds f
       WHERE a.id=$1 AND a.status='approved' AND a.is_demo=FALSE
         AND f.id=$2 AND f.fund_type='master' AND f.is_demo=FALSE
       FOR SHARE OF a, f`,
      [applicationId, masterFundId],
    )
    if (!access.rowCount) failure(404, 'Approved investor or master fund not found.')
    if (access.rows[0].status === 'closed') failure(409, 'Closed funds cannot issue or redeem units.')
    if (entryType === 'issue') {
      const received = await client.query(
        `SELECT (
             COALESCE(SUM(amount) FILTER (WHERE event_type='capital_received'),0) -
             COALESCE(SUM(amount) FILTER (WHERE event_type='capital_returned'),0)
         ) > 0 AS exists
         FROM investor_capital_events
         WHERE application_id=$1 AND master_fund_id=$2 AND effective_at<=$3
           AND status='approved' AND is_demo=FALSE`,
        [applicationId, masterFundId, effectiveAt],
      )
      if (!received.rows[0].exists) failure(409, 'Units can be issued only after capital receipt is recorded with its source.')
    }
    const next = await client.query(
      `WITH ledger_events AS (
         SELECT id, effective_at, units_delta
         FROM investor_unit_ledger
         WHERE application_id=$1 AND master_fund_id=$2 AND status='approved' AND is_demo=FALSE
         UNION ALL
         SELECT COALESCE(MAX(id),0)+1, $3::timestamptz, $4::numeric
         FROM investor_unit_ledger
         WHERE application_id=$1 AND master_fund_id=$2 AND status='approved' AND is_demo=FALSE
       ), balances AS (
         SELECT SUM(units_delta) OVER (ORDER BY effective_at, id) AS balance
         FROM ledger_events
       )
       SELECT COALESCE(BOOL_AND(balance >= 0), TRUE) AS valid FROM balances`,
      [applicationId, masterFundId, effectiveAt, unitsDelta],
    )
    if (!next.rows[0].valid) failure(409, 'The unit entry would make the investor balance negative at or after its effective date.')
    const inserted = await client.query(
      `INSERT INTO investor_unit_ledger
        (application_id, master_fund_id, entry_type, units_delta, effective_at, source_reference, source_note,
         status, created_by_clerk_user_id, reviewed_by_clerk_user_id, reviewed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',$8,NULL,NULL) RETURNING *`,
      [applicationId, masterFundId, entryType, unitsDelta, effectiveAt, sourceReference, sourceNote, actor],
    )
    await audit(client, actor, 'investor_unit_entry', inserted.rows[0].id, entryType, sourceReference, { applicationId, masterFundId, unitsDelta })
    return inserted.rows[0]
  })
}

export async function calculateFundNav({ masterFundId, reportingDate, valuationAsOf, assetInputIds, adjustmentIds, revisionOfSnapshotId, actor }) {
  return transaction(async (client) => {
    await client.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      [`nav:${masterFundId}:${reportingDate}`],
    )
    const fundResult = await client.query(
      `SELECT id, fund_type, currency_code, status FROM funds WHERE id=$1 AND is_demo=FALSE FOR SHARE`,
      [masterFundId],
    )
    const fund = fundResult.rows[0]
    if (!fund || fund.fund_type !== 'master') failure(404, 'Master fund not found.')
    if (fund.status === 'closed') failure(409, 'Closed funds cannot receive new NAV snapshots.')

    const priorSnapshot = await client.query(
      `SELECT id, revision_number, status
       FROM fund_nav_snapshots
       WHERE master_fund_id=$1 AND reporting_date=$2
       ORDER BY revision_number DESC
       LIMIT 1
       FOR UPDATE`,
      [masterFundId, reportingDate],
    )
    let revisionNumber = 1
    let supersedesSnapshotId = null
    if (priorSnapshot.rowCount) {
      const prior = priorSnapshot.rows[0]
      if (prior.status === 'pending') failure(409, 'Review the pending NAV snapshot before creating another version.')
      if (!revisionOfSnapshotId || Number(revisionOfSnapshotId) !== Number(prior.id)) {
        failure(409, `This reporting date already has NAV revision ${prior.revision_number}; select it as the revision to replace.`)
      }
      revisionNumber = Number(prior.revision_number) + 1
      supersedesSnapshotId = prior.id
    } else if (revisionOfSnapshotId) {
      failure(409, 'The selected NAV revision does not exist for this fund and reporting date.')
    }

    const assets = await client.query(
      `SELECT id, line_item_key, value_amount::text AS value_amount, currency_code, valuation_as_of
       FROM fund_valuation_inputs
       WHERE master_fund_id=$1 AND id=ANY($2::bigint[]) AND status='approved'
         AND is_demo=FALSE AND valuation_as_of<=$3
       ORDER BY id`,
      [masterFundId, assetInputIds, valuationAsOf],
    )
    if (assets.rowCount !== assetInputIds.length) failure(409, 'Every selected asset input must be approved, belong to this fund, and be dated on or before the snapshot.')
    if (new Set(assets.rows.map((asset) => asset.line_item_key)).size !== assets.rowCount) {
      failure(409, 'Select only one source value per asset line item for a NAV snapshot.')
    }
    if (assets.rows.some((asset) => asset.currency_code !== fund.currency_code)) failure(409, 'All selected asset inputs must use the master fund currency.')

    const adjustments = await client.query(
      `SELECT id, entry_type, amount::text AS amount, currency_code, effective_as_of
       FROM fund_expenses_liabilities
       WHERE master_fund_id=$1 AND id=ANY($2::bigint[]) AND status='approved' AND is_demo=FALSE
         AND entry_type='liability' AND effective_as_of<=$3
       ORDER BY id`,
      [masterFundId, adjustmentIds, valuationAsOf],
    )
    if (adjustments.rowCount !== adjustmentIds.length) failure(409, 'Every selected liability must be approved, belong to this fund, and be dated on or before the snapshot.')
    if (adjustments.rows.some((adjustment) => adjustment.currency_code !== fund.currency_code)) failure(409, 'All selected liabilities must use the master fund currency.')

    const unitsResult = await client.query(
      `SELECT COALESCE(SUM(units_delta),0)::numeric > 0 AS valid
       FROM investor_unit_ledger
       WHERE master_fund_id=$1 AND status='approved' AND is_demo=FALSE AND effective_at<=$2`,
      [masterFundId, valuationAsOf],
    )
    if (!unitsResult.rows[0].valid) failure(409, 'A NAV per unit cannot be calculated until approved unit entries exist for the valuation date.')

    const sums = await client.query(
      `SELECT
         COALESCE((SELECT SUM(value_amount) FROM fund_valuation_inputs WHERE id=ANY($1::bigint[]) AND is_demo=FALSE),0)::numeric AS assets,
         COALESCE((SELECT SUM(amount) FROM fund_expenses_liabilities WHERE id=ANY($2::bigint[]) AND entry_type='liability' AND is_demo=FALSE),0)::numeric AS liabilities`,
      [assetInputIds, adjustmentIds],
    )
    const computed = await client.query(
      `SELECT $1::numeric AS assets, 0::numeric AS expenses, $2::numeric AS liabilities,
        ($1::numeric-$2::numeric) AS net_assets,
        ROUND(($1::numeric-$2::numeric)/$3::numeric,10) AS nav_per_unit,
        ($1::numeric-$2::numeric) >= 0 AS valid_net_assets`,
      [sums.rows[0].assets, sums.rows[0].liabilities, units],
    )
    const totals = computed.rows[0]
    if (!totals.valid_net_assets) failure(409, 'Selected liabilities exceed selected assets; NAV cannot be calculated from this source set.')
    const inserted = await client.query(
      `INSERT INTO fund_nav_snapshots
        (master_fund_id, reporting_date, valuation_as_of, currency_code, total_assets, total_expenses,
         total_liabilities, net_assets, units_outstanding, nav_per_unit, calculation_method,
         calculation_version, revision_number, supersedes_snapshot_id, submitted_by_clerk_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
      [masterFundId, reportingDate, valuationAsOf, fund.currency_code, totals.assets, totals.expenses, totals.liabilities,
        totals.net_assets, units, totals.nav_per_unit, 'Total assets less selected approved liabilities, divided by approved units outstanding as of the valuation timestamp.',
        'net-assets-liabilities-v1', revisionNumber, supersedesSnapshotId, actor],
    )
    const snapshot = inserted.rows[0]
    for (const asset of assets.rows) {
      await client.query(
        'INSERT INTO fund_nav_snapshot_sources (snapshot_id, valuation_input_id) VALUES ($1,$2)',
        [snapshot.id, asset.id],
      )
    }
    for (const adjustment of adjustments.rows) {
      await client.query(
        'INSERT INTO fund_nav_snapshot_sources (snapshot_id, expense_liability_id) VALUES ($1,$2)',
        [snapshot.id, adjustment.id],
      )
    }
    await audit(client, actor, 'nav_snapshot', snapshot.id, 'calculated_pending_review', null, {
      assetInputIds, liabilityInputIds: adjustmentIds, unitsOutstanding: units, reportingDate, valuationAsOf,
      calculationVersion: snapshot.calculation_version, revisionNumber, supersedesSnapshotId,
    })
    return snapshot
  })
}

export async function reviewNavSnapshot({ id, status, actor, note }) {
  return transaction(async (client) => {
    const result = await client.query(
      `UPDATE fund_nav_snapshots SET status=$2, reviewed_by_clerk_user_id=$3, review_note=$4, reviewed_at=NOW()
       WHERE id=$1 AND status='pending' RETURNING *`,
      [id, status, actor, note],
    )
    if (!result.rowCount) return null
    await audit(client, actor, 'nav_snapshot', id, `review_${status}`, null, { note })
    return result.rows[0]
  })
}

export async function createFundReport({ masterFundId, title, periodStart, periodEnd, documentReference, sourceNote, actor }) {
  return transaction(async (client) => {
    const result = await client.query(
      `INSERT INTO fund_reports
        (master_fund_id, title, reporting_period_start, reporting_period_end, document_reference, source_note, submitted_by_clerk_user_id)
       SELECT id,$2,$3,$4,$5,$6,$7 FROM funds WHERE id=$1 AND fund_type='master'
       RETURNING *`,
      [masterFundId, title, periodStart, periodEnd, documentReference, sourceNote, actor],
    )
    if (!result.rowCount) failure(404, 'Master fund not found.')
    await audit(client, actor, 'fund_report', result.rows[0].id, 'submitted', documentReference)
    return result.rows[0]
  })
}

export async function getInvestorFundPortfolio(clerkUserId) {
  const application = await database().query(
    `SELECT id FROM investor_applications WHERE clerk_user_id=$1 AND status='approved' AND is_demo=FALSE`,
    [clerkUserId],
  )
  if (!application.rowCount) failure(403, 'An approved investor application is required to view fund records.')
  const applicationId = application.rows[0].id
  const [funds, commitments, capitalEvents, reports, distributions, availableFunds, underlyingFunds, navHistory, chainOperations] = await Promise.all([
    database().query(
      `SELECT f.id, f.name, f.currency_code, f.description,
        COALESCE(u.units,0)::text AS units,
        CASE WHEN f.token_units_per_fund_unit IS NULL THEN NULL
          ELSE ROUND(COALESCE(u.units,0)*f.token_units_per_fund_unit,10)::text END AS expected_token_units,
        w.wallet_address AS demo_wallet_address,
        c.status AS commitment_status,
        n.reporting_date, n.valuation_as_of, n.total_assets::text, n.total_expenses::text,
        n.total_liabilities::text, n.net_assets::text, n.units_outstanding::text,
        n.nav_per_unit::text AS nav_per_unit,
        CASE WHEN n.id IS NULL THEN NULL ELSE (COALESCE(u.units,0)*n.nav_per_unit)::text END AS market_value,
        n.id AS nav_snapshot_id,
        f.token_symbol, f.token_units_per_fund_unit::text AS token_units_per_fund_unit
       FROM funds f
       LEFT JOIN LATERAL (
         SELECT SUM(l.units_delta)::numeric AS units
         FROM investor_unit_ledger l
         WHERE l.master_fund_id=f.id AND l.application_id=$1
           AND l.status='approved' AND l.is_demo=FALSE AND l.effective_at<=NOW()
       ) u ON TRUE
       LEFT JOIN LATERAL (
         SELECT status FROM investor_commitments
         WHERE master_fund_id=f.id AND application_id=$1 AND is_demo=FALSE
         ORDER BY created_at DESC, id DESC LIMIT 1
       ) c ON TRUE
       LEFT JOIN LATERAL (
         SELECT s.*
         FROM fund_nav_snapshots s
         WHERE s.master_fund_id=f.id AND s.status='approved' AND s.is_demo=FALSE
         ORDER BY s.reporting_date DESC, s.revision_number DESC, s.id DESC LIMIT 1
       ) n ON TRUE
       LEFT JOIN investor_demo_wallets w ON w.application_id=$1 AND w.is_demo=TRUE
       WHERE f.fund_type='master' AND f.is_demo=FALSE
         AND (COALESCE(u.units,0) <> 0 OR c.status IN ('pending','documents_sent','signed','approved'))
       ORDER BY f.name`,
      [applicationId],
    ),
    database().query(
      `SELECT c.id, c.master_fund_id, f.name AS fund_name, c.requested_amount::text,
        c.currency_code, c.status, c.source_reference, c.agreement_version, c.signed_at, c.created_at
       FROM investor_commitments c JOIN funds f ON f.id=c.master_fund_id
       WHERE c.application_id=$1 AND c.is_demo=FALSE AND f.is_demo=FALSE ORDER BY c.created_at DESC`,
      [applicationId],
    ),
    database().query(
      `SELECT event_type, amount::text, currency_code, effective_at, source_reference
       FROM investor_capital_events WHERE application_id=$1 AND status='approved' AND is_demo=FALSE
       ORDER BY effective_at DESC, id DESC`,
      [applicationId],
    ),
    database().query(
      `SELECT r.id, r.master_fund_id, f.name AS fund_name, r.title,
        r.reporting_period_start, r.reporting_period_end, r.document_reference, r.created_at
       FROM fund_reports r JOIN funds f ON f.id=r.master_fund_id
       WHERE r.status='approved' AND r.is_demo=FALSE AND f.is_demo=FALSE AND EXISTS (
         SELECT 1 FROM investor_unit_ledger l
         WHERE l.application_id=$1 AND l.master_fund_id=r.master_fund_id AND l.status='approved' AND l.is_demo=FALSE
         GROUP BY l.application_id, l.master_fund_id
         HAVING SUM(l.units_delta)>0
       )
       ORDER BY r.reporting_period_end DESC, r.id DESC`,
      [applicationId],
    ),
    database().query(
      `SELECT d.id AS distribution_id, f.name AS fund_name, d.distribution_date,
        d.currency_code, a.amount::text, a.source_reference, d.status,
        o.operation_id, o.status AS chain_status
       FROM fund_distribution_allocations a
       JOIN fund_distributions d ON d.id=a.distribution_id AND d.status IN ('approved','recorded')
       JOIN funds f ON f.id=d.master_fund_id
       LEFT JOIN fund_demo_chain_operations o ON o.distribution_id=d.id AND o.is_demo=TRUE
       WHERE a.application_id=$1 AND a.is_demo=FALSE AND d.is_demo=FALSE AND f.is_demo=FALSE
       ORDER BY d.distribution_date DESC, d.id DESC`,
      [applicationId],
    ),
    database().query(
       `SELECT f.id, f.name, f.currency_code, f.description
        FROM funds f
        WHERE f.fund_type='master' AND f.status='active' AND f.is_demo=FALSE
          AND NOT EXISTS (
            SELECT 1 FROM investor_commitments c
            WHERE c.application_id=$1 AND c.status IN ('pending','documents_sent','signed','approved') AND c.is_demo=FALSE
          )
          AND NOT EXISTS (
            SELECT 1 FROM investor_provider_workflows w
            WHERE w.application_id=$1 AND w.esign_envelope_id IS NOT NULL AND w.is_demo=FALSE
          )
        ORDER BY f.name`,
       [applicationId],
    ),
    database().query(
       `SELECT m.id AS master_fund_id, m.name AS master_fund_name,
         u.name AS underlying_fund_name, u.asset_class, h.status, h.selected_at
        FROM fund_holdings h
        JOIN funds m ON m.id=h.master_fund_id AND m.fund_type='master' AND m.is_demo=FALSE
        JOIN funds u ON u.id=h.underlying_fund_id AND u.fund_type='underlying' AND u.is_demo=FALSE
        WHERE h.is_demo=FALSE AND (
        EXISTS (
          SELECT 1 FROM investor_unit_ledger l
          WHERE l.master_fund_id=m.id AND l.application_id=$1 AND l.status='approved' AND l.is_demo=FALSE
          GROUP BY l.application_id, l.master_fund_id HAVING SUM(l.units_delta)>0
        ) OR EXISTS (
          SELECT 1 FROM investor_commitments c
          WHERE c.master_fund_id=m.id AND c.application_id=$1
            AND c.status IN ('pending','documents_sent','signed','approved') AND c.is_demo=FALSE
        ))
        ORDER BY m.name, u.name`,
       [applicationId],
    ),
    database().query(
       `SELECT n.id, n.master_fund_id, f.name AS fund_name, n.reporting_date,
         n.valuation_as_of, n.net_assets::text, n.nav_per_unit::text, n.currency_code,
         n.calculation_version, n.revision_number, n.supersedes_snapshot_id
        FROM fund_nav_snapshots n
        JOIN funds f ON f.id=n.master_fund_id
        WHERE n.status='approved' AND n.is_demo=FALSE AND f.is_demo=FALSE AND EXISTS (
          SELECT 1 FROM investor_unit_ledger l
          WHERE l.master_fund_id=n.master_fund_id AND l.application_id=$1 AND l.status='approved' AND l.is_demo=FALSE
          GROUP BY l.application_id, l.master_fund_id HAVING SUM(l.units_delta)>0
        )
        ORDER BY n.reporting_date DESC, n.revision_number DESC, n.id DESC`,
       [applicationId],
    ),
    database().query(
      `      SELECT operation_id, master_fund_id, action, status, error_code, transaction_hash,
        unit_ledger_entry_id, distribution_id
       FROM fund_demo_chain_operations
      WHERE is_demo=TRUE AND (
        application_id=$1 OR distribution_id IN (
          SELECT distribution_id FROM fund_distribution_allocations
          WHERE application_id=$1 AND is_demo=FALSE
        )
      )
       ORDER BY created_at, operation_id`,
      [applicationId],
    ),
  ])
  return {
    funds: funds.rows, commitments: commitments.rows, capitalEvents: capitalEvents.rows,
    reports: reports.rows, distributionPreviews: distributions.rows, availableFunds: availableFunds.rows,
    underlyingFunds: underlyingFunds.rows, navHistory: navHistory.rows, chainOperations: chainOperations.rows,
  }
}

export async function listApprovedUnitLedgerEntriesForMirror(masterFundId) {
  const result = await database().query(
    `SELECT l.id
     FROM investor_unit_ledger l
     JOIN investor_applications a ON a.id=l.application_id AND a.is_demo=FALSE
     JOIN funds f ON f.id=l.master_fund_id AND f.is_demo=FALSE
     WHERE l.master_fund_id=$1 AND l.status='approved' AND l.is_demo=FALSE
       AND a.status='approved' AND f.fund_type='master'
       AND f.token_symbol IS NOT NULL AND f.token_units_per_fund_unit IS NOT NULL
     ORDER BY l.effective_at, l.id`,
    [masterFundId],
  )
  return result.rows.map((row) => row.id)
}

export async function listExistingDistributionOperationsForMirror(masterFundId) {
  const result = await database().query(
    `SELECT o.*
     FROM fund_demo_chain_operations o
     JOIN fund_distributions d ON d.id=o.distribution_id AND d.is_demo=FALSE
     WHERE o.master_fund_id=$1 AND o.action='record_distribution' AND o.is_demo=TRUE
       AND d.status IN ('approved','recorded')
       AND d.approved_by_clerk_user_id IS NOT NULL AND d.approved_at IS NOT NULL
     ORDER BY d.distribution_date, d.id`,
    [masterFundId],
  )
  return result.rows
}

export async function createTokenizationPreview({ masterFundId, applicationId, actor }) {
  return transaction(async (client) => {
    const result = await client.query(
      `SELECT f.name, f.currency_code, f.token_symbol, f.token_units_per_fund_unit::text,
        a.status AS application_status,
        COALESCE(SUM(l.units_delta),0)::numeric AS units
       FROM funds f
       CROSS JOIN investor_applications a
       LEFT JOIN investor_unit_ledger l
         ON l.master_fund_id=f.id AND l.application_id=a.id AND l.status='approved' AND l.effective_at<=NOW()
       WHERE f.id=$1 AND f.fund_type='master' AND a.id=$2
       GROUP BY f.id, a.id`,
      [masterFundId, applicationId],
    )
    const row = result.rows[0]
    if (!row || row.application_status !== 'approved') failure(404, 'Approved investor or master fund not found.')
    if (!row.token_symbol || !row.token_units_per_fund_unit) failure(409, 'Set a token symbol and units-per-fund-unit conversion before creating a token preview.')
    if (Number(row.units) <= 0) failure(409, 'The investor has no approved units to preview.')
    const tokenUnits = await client.query(
      'SELECT ROUND($1::numeric*$2::numeric,10)::text AS amount',
      [row.units, row.token_units_per_fund_unit],
    )
    const payload = {
      mode: 'simulation_only',
      action: 'mint_preview',
      fundName: row.name,
      currencyCode: row.currency_code,
      tokenSymbol: row.token_symbol,
      fundUnits: String(row.units),
      tokenUnits: tokenUnits.rows[0].amount,
      network: null,
      wallet: null,
      contractAddress: null,
      transactionHash: null,
      notice: 'No token was minted and no ownership record was changed.',
    }
    const saved = await client.query(
      `INSERT INTO fund_tokenization_previews
        (master_fund_id, application_id, units_snapshot, token_payload, created_by_clerk_user_id)
       VALUES ($1,$2,$3,$4::jsonb,$5) RETURNING id, created_at`,
      [masterFundId, applicationId, row.units, JSON.stringify(payload), actor],
    )
    await audit(client, actor, 'tokenization_preview', saved.rows[0].id, 'simulation_only', null, payload)
    return { ...saved.rows[0], payload }
  })
}

export async function createDistribution({ masterFundId, distributionDate, currencyCode, totalAmount, sourceReference, sourceNote, actor }) {
  return transaction(async (client) => {
    const result = await client.query(
      `INSERT INTO fund_distributions
        (master_fund_id, distribution_date, currency_code, total_amount, source_reference, source_note, created_by_clerk_user_id)
       SELECT id,$2,$3,$4,$5,$6,$7 FROM funds
       WHERE id=$1 AND fund_type='master' AND status='active' AND is_demo=FALSE AND currency_code=$3
       RETURNING *`,
      [masterFundId, distributionDate, currencyCode, totalAmount, sourceReference, sourceNote, actor],
    )
    if (!result.rowCount) failure(409, 'Choose an active master fund and use its configured currency.')
    await audit(client, actor, 'distribution', result.rows[0].id, 'created_preview_only', sourceReference, { totalAmount, currencyCode })
    return result.rows[0]
  })
}

export async function addDistributionAllocation({ distributionId, applicationId, amount, sourceReference, actor }) {
  return transaction(async (client) => {
    const result = await client.query(
      `SELECT d.master_fund_id, d.total_amount::text, d.currency_code, d.status, a.status AS investor_status
       FROM fund_distributions d
       JOIN funds f ON f.id=d.master_fund_id AND f.is_demo=FALSE
       JOIN investor_applications a ON a.id=$2 AND a.is_demo=FALSE
       WHERE d.id=$1 AND d.is_demo=FALSE FOR UPDATE OF d`,
      [distributionId, applicationId],
    )
    const distribution = result.rows[0]
    if (!distribution || distribution.investor_status !== 'approved') failure(404, 'Distribution or approved investor not found.')
    if (!['draft', 'previewed'].includes(distribution.status)) failure(409, 'Allocations can be edited only before a distribution is approved.')
    const sum = await client.query(
      `SELECT COALESCE(SUM(amount),0)::numeric AS allocated
       FROM fund_distribution_allocations WHERE distribution_id=$1 AND is_demo=FALSE`,
      [distributionId],
    )
    const check = await client.query(
      `SELECT ($1::numeric + $2::numeric) <= $3::numeric AS valid`,
      [sum.rows[0].allocated, amount, distribution.total_amount],
    )
    if (!check.rows[0].valid) failure(409, 'Manual allocations cannot exceed the distribution total.')
    const units = await client.query(
      `SELECT COALESCE(SUM(units_delta),0)::numeric > 0 AS has_units
       FROM investor_unit_ledger
       WHERE master_fund_id=$1 AND application_id=$2 AND status='approved' AND is_demo=FALSE`,
      [distribution.master_fund_id, applicationId],
    )
    if (!units.rows[0].has_units) failure(409, 'Only investors with a positive approved unit balance can receive a preview allocation.')
    const inserted = await client.query(
      `INSERT INTO fund_distribution_allocations
        (distribution_id, application_id, amount, currency_code, source_reference, created_by_clerk_user_id)
       SELECT $1,$2,$3,d.currency_code,$4,$5 FROM fund_distributions d
       WHERE d.id=$1 AND d.is_demo=FALSE RETURNING *`,
      [distributionId, applicationId, amount, sourceReference, actor],
    )
    await client.query(
      `UPDATE fund_distributions SET status='draft'
       WHERE id=$1 AND status='previewed'`,
      [distributionId],
    )
    await audit(client, actor, 'distribution_allocation', inserted.rows[0].id, 'admin_entered_preview', sourceReference, { distributionId, applicationId, amount })
    return inserted.rows[0]
  })
}

export async function createDistributionPreview({ distributionId, actor }) {
  return transaction(async (client) => {
    const distributionResult = await client.query(
      `SELECT d.*, f.name AS fund_name
       FROM fund_distributions d JOIN funds f ON f.id=d.master_fund_id AND f.is_demo=FALSE
       WHERE d.id=$1 AND d.is_demo=FALSE FOR UPDATE OF d`,
      [distributionId],
    )
    const distribution = distributionResult.rows[0]
    if (!distribution) failure(404, 'Distribution preview not found.')
    if (!['draft', 'previewed'].includes(distribution.status)) failure(409, 'This distribution preview is not available.')
    const allocations = await client.query(
      `SELECT a.application_id, a.amount::text, a.currency_code, a.source_reference
       FROM fund_distribution_allocations a
       WHERE a.distribution_id=$1 AND a.is_demo=FALSE ORDER BY a.application_id`,
      [distributionId],
    )
    if (!allocations.rowCount) failure(409, 'Add at least one admin-entered allocation before previewing.')
    const payload = {
      mode: 'simulation_only',
      method: 'admin_entered_allocations',
      operation: 'distribution_preview',
      fund: distribution.fund_name,
      distributionDate: distribution.distribution_date,
      totalAmount: String(distribution.total_amount),
      currencyCode: distribution.currency_code,
      recipients: allocations.rows,
      network: null,
      contractAddress: null,
      transactionHash: null,
      paymentStatus: 'not_sent',
      notice: 'This is a demonstration payload only. No smart contract, wallet, payment rail, or blockchain network was called.',
    }
    const updated = await client.query(
      `UPDATE fund_distributions SET status='previewed' WHERE id=$1 AND is_demo=FALSE RETURNING id,status`,
      [distributionId],
    )
    const saved = await client.query(
      `INSERT INTO fund_distribution_previews (distribution_id,preview_payload,created_by_clerk_user_id)
       VALUES ($1,$2::jsonb,$3) RETURNING id,created_at`,
      [distributionId, JSON.stringify(payload), actor],
    )
    await audit(client, actor, 'distribution_preview', saved.rows[0].id, 'simulation_only', distribution.source_reference, payload)
    return { distribution: updated.rows[0], preview: { ...saved.rows[0], payload } }
  })
}

export async function assignInvestorDemoWallet({ applicationId, walletAddress, actor }) {
  return transaction(async (client) => {
    const application = await client.query(
      `SELECT id, status FROM investor_applications WHERE id=$1 AND is_demo=FALSE FOR UPDATE`,
      [applicationId],
    )
    if (!application.rowCount || application.rows[0].status !== 'approved') {
      failure(404, 'An approved investor application is required for a demo wallet.')
    }
    const existingWallet = await client.query(
      `SELECT wallet_address FROM investor_demo_wallets WHERE application_id=$1 AND is_demo=TRUE`,
      [applicationId],
    )
    if (existingWallet.rowCount && existingWallet.rows[0].wallet_address.toLowerCase() !== walletAddress.toLowerCase()) {
      const used = await client.query(
        `SELECT EXISTS (
           SELECT 1 FROM fund_demo_chain_operations WHERE application_id=$1
           UNION ALL
           SELECT 1 FROM fund_distribution_allocations a
           JOIN fund_distributions d ON d.id=a.distribution_id
           WHERE a.application_id=$1 AND d.status IN ('approved','recorded')
         ) AS exists`,
        [applicationId],
      )
      if (used.rows[0].exists) failure(409, 'The demo wallet cannot be changed after token operations or an approved distribution exist.')
    }
    const existingOwner = await client.query(
      `SELECT application_id FROM investor_demo_wallets
       WHERE lower(wallet_address)=lower($1) AND application_id<>$2`,
      [walletAddress, applicationId],
    )
    if (existingOwner.rowCount) failure(409, 'That demo wallet is already assigned to another investor.')
    const assigned = await client.query(
      `INSERT INTO investor_demo_wallets (application_id, wallet_address, assigned_by_clerk_user_id)
       VALUES ($1,$2,$3)
       ON CONFLICT (application_id) DO UPDATE
       SET wallet_address=EXCLUDED.wallet_address, assigned_by_clerk_user_id=EXCLUDED.assigned_by_clerk_user_id,
         assigned_at=NOW()
       RETURNING application_id, wallet_address, assigned_by_clerk_user_id, assigned_at`,
      [applicationId, walletAddress.toLowerCase(), actor],
    )
    await audit(client, actor, 'demo_wallet', applicationId, 'assigned', null, { walletAddress: walletAddress.toLowerCase() })
    return assigned.rows[0]
  })
}

export async function approveFundDistribution({ distributionId, actor }) {
  return transaction(async (client) => {
    const distribution = await client.query(
      `SELECT d.id, d.total_amount::text, d.status
       FROM fund_distributions d
       JOIN funds f ON f.id=d.master_fund_id AND f.is_demo=FALSE
       WHERE d.id=$1 AND d.is_demo=FALSE FOR UPDATE OF d`,
      [distributionId],
    )
    if (!distribution.rowCount) failure(404, 'Distribution not found.')
    if (distribution.rows[0].status !== 'previewed') failure(409, 'Preview the distribution before approving it.')
    const checks = await client.query(
      `SELECT COALESCE(SUM(a.amount),0)=$2::numeric AS exact_total,
         COUNT(a.id)::int AS allocation_count,
         COUNT(*) FILTER (WHERE app.id IS NULL OR app.status <> 'approved' OR app.is_demo=TRUE OR w.wallet_address IS NULL)::int AS invalid_recipients
       FROM fund_distribution_allocations a
       LEFT JOIN investor_applications app ON app.id=a.application_id AND app.is_demo=FALSE
       LEFT JOIN investor_demo_wallets w ON w.application_id=a.application_id AND w.is_demo=TRUE
       WHERE a.distribution_id=$1 AND a.is_demo=FALSE`,
      [distributionId, distribution.rows[0].total_amount],
    )
    const check = checks.rows[0]
    if (!check.allocation_count || !check.exact_total) {
      failure(409, 'The approved allocations must exactly equal the distribution total.')
    }
    if (check.invalid_recipients) {
      failure(409, 'Every distribution recipient must be approved and have a unique demo wallet assigned.')
    }
    const approved = await client.query(
      `UPDATE fund_distributions
       SET status='approved', approved_by_clerk_user_id=$2, approved_at=NOW()
       WHERE id=$1 AND status='previewed' AND is_demo=FALSE
       RETURNING id, status, approved_by_clerk_user_id, approved_at`,
      [distributionId, actor],
    )
    await audit(client, actor, 'distribution', distributionId, 'approved_for_local_demo', null, {
      allocationCount: check.allocation_count,
    })
    return approved.rows[0]
  })
}

export async function prepareUnitMirrorOperation({ ledgerEntryId, actor }) {
  return transaction(async (client) => {
    const ledger = await client.query(
      `SELECT l.id, l.application_id, l.master_fund_id, l.units_delta::text,
         a.status AS application_status, f.token_symbol, f.token_units_per_fund_unit::text,
         w.wallet_address,
         ROUND(l.units_delta*f.token_units_per_fund_unit,10)::text AS token_amount
       FROM investor_unit_ledger l
       JOIN investor_applications a ON a.id=l.application_id
       JOIN funds f ON f.id=l.master_fund_id
       LEFT JOIN investor_demo_wallets w ON w.application_id=l.application_id AND w.is_demo=TRUE
       WHERE l.id=$1 AND l.status='approved' AND l.is_demo=FALSE
         AND a.is_demo=FALSE AND f.is_demo=FALSE AND f.fund_type='master'
       FOR UPDATE OF l`,
      [ledgerEntryId],
    )
    if (!ledger.rowCount || ledger.rows[0].application_status !== 'approved') {
      failure(404, 'An approved investor unit-ledger entry is required.')
    }
    const existing = await client.query(
      `SELECT * FROM fund_demo_chain_operations WHERE unit_ledger_entry_id=$1`,
      [ledgerEntryId],
    )
    if (existing.rowCount) return existing.rows[0]
    const row = ledger.rows[0]
    if (!row.wallet_address) failure(409, 'Assign a local demo wallet to this investor before mirroring units.')
    if (!row.token_symbol || !row.token_units_per_fund_unit) {
      failure(409, 'Configure the fund token symbol and conversion ratio before mirroring units.')
    }
    if (!row.token_amount || Number(row.token_amount) === 0) {
      failure(409, 'The approved unit change rounds to zero demo tokens at the configured ratio.')
    }
    const tokenAmount = row.token_amount.startsWith('-') ? row.token_amount.slice(1) : row.token_amount
    const action = row.token_amount.startsWith('-') ? 'burn_units' : 'mint_units'
    const operationId = randomUUID()
    const payload = {
      mode: 'local_demo',
      fundId: String(row.master_fund_id),
      walletAddress: row.wallet_address,
      tokenSymbol: row.token_symbol,
      tokenAmount,
      fundUnitsDelta: row.units_delta,
      conversionRatio: row.token_units_per_fund_unit,
    }
    const created = await client.query(
      `INSERT INTO fund_demo_chain_operations
        (operation_id, master_fund_id, application_id, unit_ledger_entry_id, action, operation_payload, initiated_by_clerk_user_id)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)
       RETURNING *`,
      [operationId, row.master_fund_id, row.application_id, ledgerEntryId, action, JSON.stringify(payload), actor],
    )
    await audit(client, actor, 'demo_chain_operation', ledgerEntryId, action, null, {
      operationId, amount: tokenAmount, network: 'hardhat-local',
    })
    return created.rows[0]
  })
}

export async function prepareDistributionChainOperation({ distributionId, actor }) {
  return transaction(async (client) => {
    const distribution = await client.query(
      `SELECT d.id, d.master_fund_id, d.status, d.currency_code,
         d.total_amount::text, d.approved_by_clerk_user_id, d.approved_at
       FROM fund_distributions d
       JOIN funds f ON f.id=d.master_fund_id AND f.is_demo=FALSE
       WHERE d.id=$1 AND d.is_demo=FALSE FOR UPDATE OF d`,
      [distributionId],
    )
    if (!distribution.rowCount) failure(404, 'Distribution not found.')
    const row = distribution.rows[0]
    if (!['approved', 'recorded'].includes(row.status) || !row.approved_by_clerk_user_id || !row.approved_at) {
      failure(409, 'Only an authorized, approved distribution can be recorded on the local demo chain.')
    }
    const existing = await client.query(
      `SELECT * FROM fund_demo_chain_operations WHERE distribution_id=$1`,
      [distributionId],
    )
    if (existing.rowCount) return existing.rows[0]
    const allocations = await client.query(
      `SELECT a.amount::text, app.status AS application_status, w.wallet_address
       FROM fund_distribution_allocations a
       LEFT JOIN investor_applications app ON app.id=a.application_id AND app.is_demo=FALSE
       LEFT JOIN investor_demo_wallets w ON w.application_id=a.application_id AND w.is_demo=TRUE
       WHERE a.distribution_id=$1 AND a.is_demo=FALSE
       ORDER BY a.application_id`,
      [distributionId],
    )
    const exactTotal = await client.query(
      `SELECT COALESCE(SUM(amount),0)=$2::numeric AS exact_total
       FROM fund_distribution_allocations WHERE distribution_id=$1 AND is_demo=FALSE`,
      [distributionId, row.total_amount],
    )
    if (!allocations.rowCount || !exactTotal.rows[0].exact_total) {
      failure(409, 'Distribution allocations must exactly equal the approved total.')
    }
    if (allocations.rows.some((allocation) => allocation.application_status !== 'approved' || !allocation.wallet_address)) {
      failure(409, 'Every recipient must remain approved and have an assigned local demo wallet.')
    }
    const payload = {
      mode: 'local_demo',
      fundId: String(row.master_fund_id),
      currencyCode: row.currency_code,
      totalAmount: row.total_amount,
      recipients: allocations.rows.map((allocation) => ({
        walletAddress: allocation.wallet_address,
        amount: allocation.amount,
      })),
    }
    const operationId = randomUUID()
    const created = await client.query(
      `INSERT INTO fund_demo_chain_operations
        (operation_id, master_fund_id, distribution_id, action, operation_payload, initiated_by_clerk_user_id)
       VALUES ($1,$2,$3,'record_distribution',$4::jsonb,$5)
       RETURNING *`,
      [operationId, row.master_fund_id, distributionId, JSON.stringify(payload), actor],
    )
    await audit(client, actor, 'demo_chain_operation', distributionId, 'record_distribution', null, {
      operationId, allocationCount: allocations.rowCount, network: 'hardhat-local',
    })
    return created.rows[0]
  })
}

export async function claimDemoChainOperation(operationId) {
  return transaction(async (client) => {
    await client.query(
      `UPDATE fund_demo_chain_operations
       SET status='failed', error_code='interrupted_local_attempt', updated_at=NOW()
       WHERE operation_id=$1 AND status='submitting' AND updated_at < NOW()-INTERVAL '2 minutes'`,
      [operationId],
    )
    const claimed = await client.query(
      `UPDATE fund_demo_chain_operations
       SET status='submitting', error_code=NULL, updated_at=NOW()
       WHERE operation_id=$1 AND status IN ('prepared','failed')
       RETURNING *`,
      [operationId],
    )
    if (claimed.rowCount) return { claimed: true, operation: claimed.rows[0] }
    const current = await client.query(
      `SELECT * FROM fund_demo_chain_operations WHERE operation_id=$1`,
      [operationId],
    )
    if (!current.rowCount) failure(404, 'Demo-chain operation not found.')
    return { claimed: false, operation: current.rows[0] }
  })
}

export async function markDemoChainOperationSubmitted({ operationId, transactionHash, contractAddress }) {
  const result = await database().query(
    `UPDATE fund_demo_chain_operations
     SET status='submitted', transaction_hash=$2, contract_address=$3, submitted_at=NOW(),
       confirmed_at=NULL, updated_at=NOW(), error_code=NULL
     WHERE operation_id=$1 AND status='submitting'
     RETURNING *`,
    [operationId, transactionHash, contractAddress],
  )
  if (!result.rowCount) failure(409, 'The demo-chain operation could not be marked as submitted.')
  return result.rows[0]
}

export async function markDemoChainOperationConfirmed({ operationId, transactionHash, contractAddress }) {
  return transaction(async (client) => {
    const result = await client.query(
      `UPDATE fund_demo_chain_operations
       SET status='confirmed', transaction_hash=COALESCE($2,transaction_hash),
         contract_address=$3, confirmed_at=NOW(),
         updated_at=NOW(), error_code=NULL
       WHERE operation_id=$1 AND status<>'confirmed'
       RETURNING *`,
      [operationId, transactionHash, contractAddress],
    )
    if (!result.rowCount) {
      const current = await client.query(
        `SELECT * FROM fund_demo_chain_operations WHERE operation_id=$1`,
        [operationId],
      )
      if (!current.rowCount) failure(404, 'Demo-chain operation not found.')
      return current.rows[0]
    }
    if (result.rows[0].distribution_id) {
      await client.query(
        `UPDATE fund_distributions SET status='recorded'
         WHERE id=$1 AND status='approved'`,
        [result.rows[0].distribution_id],
      )
    }
    await audit(client, result.rows[0].initiated_by_clerk_user_id, 'demo_chain_operation',
      result.rows[0].unit_ledger_entry_id ?? result.rows[0].distribution_id,
      'confirmed_local_demo', null, { operationId, transactionHash, network: 'hardhat-local' })
    return result.rows[0]
  })
}

export async function markDemoChainOperationFailed({ operationId, errorCode }) {
  return transaction(async (client) => {
    const result = await client.query(
     `UPDATE fund_demo_chain_operations
      SET status='failed', error_code=$2,
        confirmed_at=CASE WHEN $2='missing_on_current_chain' THEN NULL ELSE confirmed_at END,
        updated_at=NOW()
      WHERE operation_id=$1 AND (status<>'confirmed' OR $2='missing_on_current_chain')
      RETURNING *`,
     [operationId, errorCode],
    )
    if (!result.rowCount) return null
    const operation = result.rows[0]
    if (errorCode === 'missing_on_current_chain') {
     await audit(
       client,
       operation.initiated_by_clerk_user_id,
       'demo_chain_operation',
       operation.unit_ledger_entry_id ?? operation.distribution_id,
       'missing_on_current_chain',
       null,
       {
         operationId,
         previousTransactionHash: operation.transaction_hash,
         previousContractAddress: operation.contract_address,
         network: 'hardhat-local',
       },
     )
    }
    return operation
  })
}
