import 'dotenv/config'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { pool } from '../src/db.js'

function targetsProduction(connectionString) {
  if (process.env.NODE_ENV === 'production') return true
  try {
    const url = new URL(connectionString)
    const databaseName = decodeURIComponent(url.pathname.replace(/^\/+/, ''))
    return /(^|[./_-])prod(uction)?([./_-]|$)/i.test(`${url.hostname}/${databaseName}`)
  } catch {
    return false
  }
}

if (!pool) {
  console.error('DATABASE_URL is missing. Add it to server/.env before applying migrations.')
  process.exitCode = 1
} else if (targetsProduction(process.env.DATABASE_URL ?? '') && process.env.ALLOW_PRODUCTION_MIGRATIONS !== 'true') {
  console.error('Refusing to apply migrations to a production target without ALLOW_PRODUCTION_MIGRATIONS=true.')
  process.exitCode = 1
  await pool.end()
} else {
  try {
    const migrations = [
      ['001_investor_applications.sql', 'Investor application tables are ready.'],
      ['002_investor_workflow_functions.sql', 'Investor workflow functions are ready.'],
      ['003_provider_workflows.sql', 'Provider onboarding workflows are ready.'],
      ['004_nav_valuation.sql', 'NAV valuation and audit tables are ready.'],
      ['005_marketplace.sql', 'Marketplace companies, offerings, interests, and audit tables are ready.'],
      ['006_marketplace_demo_contacts.sql', 'Marketplace company contact emails are ready.'],
      ['007_interest_lifecycle.sql', 'Investor interest lifecycle constraints are ready.'],
      ['008_marketplace_requirements.sql', 'Marketplace requirement fields and interest states are ready.'],
      ['009_marketplace_lifecycle.sql', 'Marketplace response lifecycle and company decision indexes are ready.'],
      ['010_investor_form_fields.sql', 'Investor form fields are ready.'],
      ['011_workflow_data_integrity.sql', 'Provider workflow integrity constraints are ready.'],
      ['012_atomic_investor_application_submission.sql', 'Investor application submissions are atomic.'],
      ['013_fund_of_funds_core.sql', 'Fund-of-funds accounting and reporting tables are ready.'],
      ['014_onboarding_states_nav_revisions.sql', 'Investor application states and NAV revisions are ready.'],
      ['015_local_chain_demo.sql', 'Local chain demo approvals and operation tracking are ready.'],
      ['016_roles_and_demo_data.sql', 'Least-privilege roles and data-environment markers are ready.'],
      ['017_material_event_review.sql', 'Capital and unit events require separate review.'],
      ['018_configured_investor_applications.sql', 'Configurable investor applications are ready.'],
    ]
    for (const [filename, message] of migrations) {
      const migrationUrl = new URL(`../migrations/${filename}`, import.meta.url)
      const sql = await readFile(fileURLToPath(migrationUrl), 'utf8')
      await pool.query(sql)
      console.log(message)
    }
  } catch (error) {
    console.error('Could not apply investor workflow migrations:', error instanceof Error ? error.message : error)
    process.exitCode = 1
  } finally {
    await pool.end()
  }
}
