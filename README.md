# Global Impact Fund Investor Portal

This React/TypeScript, Express, and PostgreSQL application models a tokenized private-equity/private-credit fund-of-funds investor portal. Fund managers control the underlying funds. Investors create a Clerk account, complete a separately configurable application, and can view only their own approved fund-unit, NAV, report, and capital records.

This is a sandbox/demo workflow, not an operating fund or regulated financial service. It does **not** establish jurisdictional approval, actual investments, payments, settlements, KYC/AML decisions, or legal blockchain ownership. No live fund, wallet, network, distribution policy, or investment performance is assumed. Optional token and distribution transactions run only against a local Hardhat development chain and are test data.

## What this application is

The active product models a master fund, manager-selected underlying funds, commitments, source-linked valuation inputs, expenses/liabilities, NAV snapshots and reports, investor capital/unit ledgers, and preview-only tokenization/distribution workflows. An optional local Hardhat demonstration mirrors approved unit-ledger entries to non-transferable test balances and records approved distribution allocations as test claims; it never sends funds. Persona and DocuSign provide server-controlled identity and subscription-document workflows.

Company listings, seller workflows, and expressions of interest have been retired. Their legacy tables and records are retained for historical reference and are not migrated into holdings, commitments, allocations, units, or evidence of received capital. This application is not a fund administrator, investment adviser, broker-dealer, transfer agent, payment system, or production compliance determination service.

### Main user journeys

```text
Investor:
Create a minimal Clerk account -> verify email -> save/resume a draft application
  -> complete only the configured fund/jurisdiction fields and acknowledge versioned disclosures
  -> submit for separate staff review -> start configured Persona verification
  -> after approval, create a subscription request for the configured master fund
  -> DocuSign event confirms signature -> approver reviews the request
  -> operations records evidenced capital and reconciled fund units
  -> view own units, approved NAV, reports, and workflow records

Fund manager:
Create master and underlying fund records -> select underlying holdings
  -> submit source-linked valuation inputs -> calculate pending NAV

Fund operations / approver:
Record commitments, capital, units, expenses, and reports -> separate approver
  reviews source records, applications, NAV snapshots, and distributions
  -> optionally record approved demo claims on the local test chain
  -> optionally mirror approved unit-ledger entries as non-transferable local test tokens
```

Investors do not select portfolio companies or underlying funds. A subscription request is not an accepted investment, allocation, or evidence that capital has been received. No application rules or disclosures are preconfigured; without an approved server-side workflow, accounts can save a draft but cannot submit, start provider verification, or create subscription requests.

## Key features

### Investor experience

- Clerk sign-up and sign-in.
- Clerk manages password verification, password hashing, email verification, and sessions; application tables never store passwords.
- Sign-in failures use a generic message, and API requests obtain Clerk session tokens without storing or logging them.
- Server-authoritative investor-applicant, investor, and administrator role detection for the active product.
- Investor application form with contact, investment profile, accreditation, experience, risk, and privacy-notice fields.
- Application lifecycle: draft → submitted → under review → more information required → resubmitted, approved, or rejected. Status transitions and applicant responses are recorded.
- Re-application after a rejected application.
- Provider onboarding status and audit history.
- Persona verification launch and continuation links; provider evidence supports authorized review and is not an independent legal KYC, AML, sanctions, accreditation, or investment-eligibility determination.
- DocuSign subscription-document email workflow after provider evidence is reviewed by an assigned compliance reviewer; this is not embedded signing inside the portal.
- Own master-fund units, latest approved NAV per unit, calculated market value, approved reports, recorded capital events, and manual distribution previews.
- Active-fund subscription request flow. A request does not mean accepted subscription, allocation, or capital received.
- Investors can view the fund-of-funds interest but cannot select underlying funds or portfolio companies.

### Staff workspaces

- Fund managers maintain underlying-fund records, holdings, source valuations, and NAV preparation.
- Fund operations maintain commitments, expenses/liabilities, subscriptions, capital/unit records, and reports. Local chain demonstrations are disabled by default and isolated from real transactions.
- New underlying commitment events, investor capital events, and unit-ledger entries remain pending until separate approval. The approval queue shows their source reference, effective date, entry timestamp, and entering staff account; investor capital views, NAV unit totals, and test-token mirrors use approved records only.
- Assigned compliance reviewers see only their assigned provider cases, without applicant email/profile details.
- Approvers handle applications and separately review NAV, source records, reports, subscriptions, and distributions.
- Read-only auditors see approved and historical records with minimized audit history; they cannot edit.
- Platform administrators manage staff roles and compliance assignments, but cannot approve investments or edit financial records.
- Role changes and assignment history are persisted. Test-only records are excluded from investor, staff, and public operational views.

## Roles and dashboards

Authentication answers **who is signed in**; authorization answers **which server actions that account may perform**. Clerk authenticates accounts. The backend reads the account's allowlisted role from Clerk **private metadata** and checks database status and record ownership for each protected operation. The browser's signup intent is not a trusted role.

| Trusted role | Dashboard/workspace | Main access |
|---|---|---|
| `investor_applicant` | Investor onboarding | Own application and onboarding progress. Fund records and subscription actions require database approval and applicable provider state. |
| `investor` | Investor portal | Own approved fund records; server verifies the investor application and record ownership. |
| `fund_manager` | Portfolio and valuation preparation | Manage fund/holding records, valuation inputs, and pending NAV calculations. |
| `fund_operations` | Fund operations | Manage source records, subscriptions, capital/unit ledgers, and reports. |
| `compliance_reviewer` | Assigned compliance cases | Review only actively assigned Persona evidence and record minimal workflow notes. |
| `approver` | Approval queue | Decide applications and approve source records, NAV, reports, subscriptions, and distributions. |
| `auditor_readonly` | Audit workspace | Read approved/historical records and audit history without mutation permissions. |
| `platform_admin` | Staff administration | Assign staff roles and compliance cases; no financial or investment-approval permissions. |

After a new account verifies its primary email, registration assigns only `investor_applicant`. Staff roles are allowlisted in Clerk private metadata and server permissions. `platform_admin` must be bootstrapped directly by an authorized operator in Clerk; the administration UI cannot grant that role. The retired broad `admin` role is not honored. Existing legacy staff must be explicitly assigned a least-privilege role; no automatic privilege carry-over occurs. Roles and application status are separate: an investor role alone does not bypass application approval or record-ownership checks.

### What each dashboard shows

- **Investor:** own application and Persona/DocuSign status, fund units, latest approved NAV, reports, capital events, and distribution preview records.
- **Fund manager / operations / compliance / approver / auditor / platform admin:** each sees a separate projection and only role-authorized actions.

### Reliability and security controls

- Clerk private metadata is the source of truth for authorization.
- Protected API routes authenticate requests and check an explicit least-privilege permission, application status, assignment, and record ownership on every request.
- Server-side validation for application, review, NAV, and position inputs.
- Persona and DocuSign webhook signature validation. Browser return/navigation is not treated as proof of provider completion.
- Webhook retry deduplication by provider event ID.
- Provider state-transition validation to prevent invalid or frontend-forged workflow jumps.
- PostgreSQL transactions and locks for review, onboarding, and NAV operations.
- Entered source data remains pending review until an authorized reviewer acts; provider evidence and manual data entry are not presented as independent verification.
- Capital receipts are checked against approved subscription amounts when reviewed, capital returns against approved receipts, and unit-ledger approvals against the resulting non-negative balance. Financial values are compared as PostgreSQL `NUMERIC`, not JavaScript floating-point values.
- Investor identifiers are resolved server-side from authenticated Clerk accounts; clients cannot choose another user's identity.
- NAV snapshot source links and admin-entered capital/unit ledgers support traceability.
- Sandbox/production integration separation.
- Provider credentials remain server-side and are never exposed to the client.

## Technology stack

### Frontend

- React 19
- TypeScript 6
- Vite 6
- Tailwind CSS 3
- React Icons
- Clerk React SDK
- ESLint

### Backend

- Node.js 20.9+
- Express 5
- JavaScript using native ES modules
- Clerk Express middleware
- `pg` PostgreSQL client
- CORS
- Dotenv
- Nodemon for development

### Data and integrations

- PostgreSQL
- SQL migrations and PostgreSQL functions
- Persona for KYC/identity workflow integration
- DocuSign for electronic signing workflow integration
- Server-side provider HTTP requests use native Node.js `fetch`; no Persona or DocuSign client SDK is currently installed.
- HMAC/signature verification for provider webhooks

## Architecture

```text
                           +----------------------+
                           |       Clerk          |
                           | Authentication       |
                           +----------+-----------+
                                      |
                                      v
+------------------+       +---------+----------+       +------------------+
| React + Vite     | HTTPS | Express API        | SQL   | PostgreSQL       |
| TypeScript UI    +------>+ Auth, validation,   +------>+ Applications     |
| Role workspaces  |       | permissions,        |       | Funds, NAV,      |
|                  |       | funds, NAV          |       | Ledgers, Audit   |
+------------------+       +----+-----------+----+       | Audit records    |
                               |           |             +------------------+
                               |           |
                         +-----v----+ +----v-----+
                         | Persona  | | DocuSign |
                         | KYC      | | email signing |
                         +----------+ +----------+
```

The browser calls the Express API with a Clerk bearer token. The API resolves the Clerk user, reads the trusted private metadata role, validates the request, and performs database operations. Provider webhooks enter through public webhook routes, are signature-checked, deduplicated, and applied only when the provider event represents a valid state transition.

The single Vite application renders public, investor, fund-manager, fund-operations, assigned-compliance, approver, read-only auditor, and platform-administration workspaces. Clerk private metadata remains the role source; PostgreSQL stores workflow status, compliance assignment history, and role-change audit records. Frontend checks only improve usability; the Express API enforces every permission and record boundary.

## Project structure

```text
fund-investor-portal/
├── README.md
├── client/
│   ├── package.json
│   ├── vite.config.ts
│   ├── tsconfig*.json
│   ├── public/
│   └── src/
│       ├── App.tsx
│       ├── main.tsx
│       ├── App.css
│       ├── index.css
│       ├── dashboard.css
│       ├── authentication.ts
│       ├── assets/
│       └── components/
│           ├── AuthModal.tsx
│           ├── Dashboard.tsx
│           ├── FundWorkspace.tsx
│           ├── ApprovalWorkspace.tsx
│           ├── AuditorWorkspace.tsx
│           ├── StaffAdministration.tsx
│           ├── InvestorApplicationStatus.tsx
│           ├── InvestorProviderWorkflow.tsx
│           ├── AdminApplicationReview.tsx
│           ├── AdminProviderWorkflows.tsx
│           ├── HomeGuide.tsx
│           ├── PlatformStats.tsx
│           ├── SiteHeader.tsx
│           └── SiteFooter.tsx
├── server/
│   ├── package.json
│   ├── .env.example
│   ├── migrations/
│   │   ├── 001_investor_applications.sql
│   │   ├── 002_investor_workflow_functions.sql
│   │   ├── 003_provider_workflows.sql
│   │   ├── 004_nav_valuation.sql
│   │   ├── ...
│   │   └── 016_roles_and_demo_data.sql
│   ├── scripts/
│   │   ├── migrate.js
│   ├── sql/
│   │   └── pgadmin_setup.sql
│   ├── src/
│   │   ├── db.js
│   │   ├── index.js
│   │   ├── validation.js
│   │   ├── fund-of-funds.js
│   │   └── integrations/
│   │       ├── config.js
│   │       ├── docusign.js
│   │       ├── persona.js
│   │       └── security.js
│   └── test/
│       ├── integrations.test.js
│       └── database-constraints.test.js
└── .gitignore
```

Migrations extend through `016_roles_and_demo_data.sql`. The additive migrations introduce the fund-of-funds model, versioned NAV history, role-change and compliance-assignment audit, and explicit demo flags without converting legacy marketplace or free-text fund-position records into commitments or ownership.

## Requirements

- Node.js 20.9 or newer.
- npm.
- PostgreSQL 14+ recommended.
- A Clerk application with a publishable key and server secret key.
- Persona and DocuSign sandbox credentials for provider workflow testing.

## Local setup

### 1. Configure Clerk

Create a Clerk application and add:

- `VITE_CLERK_PUBLISHABLE_KEY` to `client/.env`.
- `CLERK_SECRET_KEY` to `server/.env`.

The client environment file should also point at the API:

```dotenv
VITE_CLERK_PUBLISHABLE_KEY=pk_test_your_key
VITE_API_URL=http://localhost:3000
```

Provision roles through Clerk **Private metadata**, not public metadata or signup form data:

```json
{ "role": "investor" }
```

Supported staff role values are `fund_manager`, `fund_operations`, `compliance_reviewer`, `approver`, `auditor_readonly`, and `platform_admin`. Bootstrap the first `platform_admin` manually in Clerk after verifying the operator; the UI cannot grant platform-admin access. The old broad `admin` value is denied and must be explicitly replaced with the correct least-privilege role. Applicant signup grants only `investor_applicant`.

### 2. Install dependencies

```powershell
cd client
npm install

cd ..\server
npm install
```

### 3. Configure the server

Copy `server/.env.example` to `server/.env` and set at least:

```dotenv
PORT=3000
CLIENT_URL=http://localhost:5173
CLERK_SECRET_KEY=sk_test_your_key
DATABASE_URL=postgresql://postgres:your_local_password@localhost:5432/fund_portal_dev
DATABASE_SSL=false
INTEGRATION_MODE=sandbox
```

For provider workflows, also configure the Persona and DocuSign sandbox values in `server/.env`. Use the exact provider webhook secrets and approved sandbox templates supplied by those providers.

Investor application requirements are deliberately unconfigured by default. Leave `INVESTOR_APPLICATION_WORKFLOWS_JSON` empty until the authorized fund legal/compliance team supplies the approved field list, jurisdiction mapping, disclosure versions, and provider templates. It is a server-only JSON array; each workflow maps a unique key/version and active non-demo master fund to a jurisdiction, applicant types, `individual`, `organization`, and `eligibility` section arrays, versioned HTTPS disclosures, an `approvalReference`, and explicit `submissionEnabled`, `persona`, and `subscription` settings. Exactly one workflow must have `applicationEntry: true` for new applicants; applicants cannot choose a jurisdiction or workflow. Multiple jurisdiction workflows require a trusted server-side assignment process before they can be used. Each section contains an `id`, `title`, and `fields`; field types are `text`, `textarea`, `select`, `date`, and `checkbox`. Every sensitive field must include a plain-language `reason`. File upload fields are not supported because this repository has no private document storage. A workflow cannot submit without `submissionEnabled: true`, an approval reference, at least one disclosure, and required acknowledgements. Persona and DocuSign actions additionally require their workflow-specific template and server credentials. Do not copy real values into source control or fixtures.

### 4. Create and migrate the database

Create a new, empty local PostgreSQL database named `fund_portal_dev`, then run:

```powershell
cd server
npm run db:migrate
```

The migration runner applies, in order:

1. `001`: investor application and review-history tables.
2. `002`: PostgreSQL application, review, and workflow functions.
3. `003`: Persona/DocuSign workflow, provider-event, and audit tables.
4. `004`: fund positions, NAV valuations, and their audit tables.
5. `005`–`009`: companies, memberships, offerings, documents, interests, marketplace audit, lifecycle states, and indexes.
6. `010`: investor form fields.
7. `011`: cross-record provider, application, and webhook integrity constraints.
8. `012`: atomic investor application submission and workflow creation.
9. `013`–`014`: fund-of-funds accounting, onboarding states, and NAV revisions.
10. `015`: off-chain demo-wallet mappings, distribution approvals, and idempotent local-chain operation tracking.
11. `016`: least-privilege staff role audit, assigned compliance cases, and test-data markers. It creates schema only; it inserts no sample records.
12. `017`: review controls for capital and unit events.
13. `018`: nullable legacy application-only fields, configured workflow/version and answers, disclosure acknowledgements, and decision audit snapshots.

The migration runner refuses databases identified as production unless `ALLOW_PRODUCTION_MIGRATIONS=true` is explicitly set. Do not set this flag unless a production migration has separately been reviewed and authorized. The database user must be able to create/use the required tables, indexes, functions, and schema objects.

### 5. Start the application

Run the API in one terminal:

```powershell
cd server
npm run dev
```

Run the client in another terminal:

```powershell
cd client
npm run dev
```

Open <http://localhost:5173>. The API listens on <http://localhost:3000>.

### Optional: local token/distribution demonstration

This feature is disabled by default and supports only a local Hardhat node. It is not a testnet/mainnet integration:

1. In `server/.env`, set `DEMO_CHAIN_ENABLED=true`, `DEMO_CHAIN_ID=31337`, and `DEMO_CHAIN_RPC_URL=http://127.0.0.1:8545`.
2. Set `DEMO_CHAIN_MNEMONIC` to a newly generated, test-only mnemonic. Use the same test mnemonic for the local node and server. Never reuse a wallet, phrase, or key that holds real assets.
3. In a server terminal, run `npm run chain:node`. This starts a local ephemeral chain on `127.0.0.1:8545`.
4. In a second server terminal, run `npm run chain:deploy`. Copy the printed contract address into `DEMO_CHAIN_CONTRACT_ADDRESS`.
5. Restart the API. It verifies the RPC loopback host and live chain ID before any blockchain operation.
6. As `fund_operations`, assign a local test address and mirror only approved unit-ledger entries. Enter distribution allocations only from an approved fund policy/source; this repository has no automatic allocation formula. A separate `approver` must approve the record before operations can record it locally.

The local node keeps chain state in memory; restarting it resets the contract and chain history, while PostgreSQL retains the approved unit ledger, allocations, and operation history. After redeploying the contract and updating `DEMO_CHAIN_CONTRACT_ADDRESS`, use the fund operations workspace's **Reconcile** action to replay approved unit changes in effective-date order and previously approved local allocation operations. The action checks operation IDs against the current contract and replays only records missing from that chain. Do not treat old database confirmation rows as proof of state on a reset chain.

The custom contract is not an ERC-20 and has no transfer or approval methods; it stores non-transferable unit mirrors at 10 decimal places and distribution allocations as integer currency minor units, with the currency code recorded on-chain. The current PostgreSQL distribution schema supports exactly two fractional currency digits; currencies with a different ISO minor-unit precision require a schema/business decision before use. Recipient identity and email remain off-chain. Distribution records are not payments. The investor view displays approved allocations only and reports whether the current local-chain mirror matches the approved PostgreSQL units. A local token mirror is not proof of legal ownership or custody.

For a production-style local start:

```powershell
cd client
npm run build

cd ..\server
npm start
```

Set `VITE_API_URL` in `client/.env` when the API is not running at `http://localhost:3000`.

## Database setup and real-data entry

### Main tables

- **Current fund-of-funds model (migrations 013–016):** `funds`, `fund_holdings`, `fund_commitments`, `fund_commitment_events`, `fund_valuation_inputs`, `fund_expenses_liabilities`, `fund_nav_snapshots`, `fund_nav_snapshot_sources`, `fund_reports`, `investor_commitments`, `investor_capital_events`, `investor_unit_ledger`, `fund_distributions`, `fund_distribution_allocations`, `fund_tokenization_previews`, `fund_distribution_previews`, `investor_demo_wallets`, `fund_demo_chain_operations`, and `fund_audit_events`.
- `funds` distinguishes the manager-controlled master fund from underlying private-equity/private-credit funds. `fund_holdings` records which underlying funds the manager selected; it is not an investor choice or a company-level holding.
- NAV is calculated as selected approved assets less selected approved liabilities, divided by approved units outstanding as of the valuation timestamp. Expense records are tracked separately and are not deducted a second time; any unpaid amount included in NAV must be represented as a liability. `fund_nav_snapshot_sources` links each snapshot to its source inputs. Snapshots retain the calculation version, revision number, predecessor, reporting and valuation dates, preparer, reviewer, and approval state. Revisions append a new snapshot; approved history is never overwritten.
- Investor capital events and unit entries are separate records. Signing a DocuSign agreement does not mark capital as received or issue units.
- `fund_tokenization_previews` and `fund_distribution_previews` remain preview-only. Optional local-chain operations reference their source unit-ledger row or approved distribution by a durable unique operation ID; statuses and transaction hashes are kept in PostgreSQL for safe retries.
- `investor_demo_wallets` maps an approved investor application to a test address off-chain. Personal identity data is not included in contract calls or events. `fund_demo_chain_operations` records mint/burn/claim attempts and their local transaction state.
- **Legacy, retained data:** `fund_positions`, `fund_nav_valuations`, `companies`, `offerings`, `expressions_of_interest`, and marketplace audit tables are not migrated into the current model. Marketplace API routes return HTTP 410.
- There is no local account or role table: Clerk is authoritative for account identity and authorization roles. Investor profile records reference the Clerk ID.
- `investor_applications`: investor profile, lifecycle state (`draft`, `submitted`, `under_review`, `more_information_required`, `approved`, `rejected`), applicant response, and review information.
- `investor_application_reviews`: immutable application review history.
- `investor_application_status_events`: append-only applicant/admin state transitions.
- `investor_provider_workflows`: Persona and DocuSign identifiers, statuses, environments, timestamps, and next actions; each workflow must match both the application ID and its Clerk user ID.
- `provider_webhook_events`: provider event IDs used for webhook deduplication.
- `investor_workflow_audit`: provider and administrator workflow audit events; callback audit rows reference the corresponding stored provider event.
- `investor_compliance_assignments`: active/revoked reviewer assignments; compliance list/review queries require a matching active assignment.
- `portal_role_audit`: pending/completed/failed audit records for privileged staff-role changes.
- `is_demo` flags isolate automated test artifacts; all operational API projections exclude rows marked as test/demo data.
- `fund_positions`: fund/unit balances assigned to Clerk users.
- `fund_position_audit`: position change history.
- `fund_nav_valuations`: submitted, approved, or rejected NAV valuations.
- `fund_nav_audit`: NAV submission and review history.
- `companies`: seller submissions, administrator status, and review notes.
- `offerings`: company funding terms, policies, publication status, and review notes.
- `expressions_of_interest`: investor responses, intended amounts, company decisions, and immutable investor profile snapshots.
- `marketplace_audit_events`: company, offering, and investor-request lifecycle audit history.

Fund positions and investor interests must reference an existing investor application. Investor application email is a verified contact/profile value; it is not the local account key or a unique constraint. Authorization roles remain in Clerk private metadata, while company-specific memberships use their own constrained role values.

Investor application saving and submission are authenticated and scoped to the signed-in Clerk user. Drafts are not sent for review; submission, approver review, requests for information, applicant responses, approval, and rejection are represented as separate states/events. Rejected applicants may resubmit updated details. Persona remains provider evidence and does not determine legal or regulatory eligibility.

### Entering records

The database and migrations start without investor, fund, holding, valuation, NAV, unit, approval, provider, or distribution records. The application has no automatic seed step and no bulk-import command. Do not copy data from another environment. Staff should use the authenticated fund manager and operations workspaces to enter records against documents or other verified sources supplied by the organization; investor profiles are submitted by the authenticated applicant.

Financial entry forms capture a source/document reference and applicable effective or valuation dates. New valuation, expense/liability, and commitment records remain pending or draft until an authorized reviewer acts. The application records the entering user, entry timestamps, review status, source reference, and audit events where the workflow supports them. A submitted value is entered information, not independent verification; use provider state and review history to distinguish entered, provider-confirmed, reviewed, and approved states.

No CSV import format is currently supported. If a verified dataset is provided and an import is explicitly requested, define and review a versioned import schema and dry-run validation before loading it. Keep development, test, staging, and production databases and provider credentials separate. Automated PostgreSQL tests create generated fixtures inside a temporary schema and roll the transaction back; `TEST_DATABASE_URL` must be a local database with `test` as a delimited part of its name. Remote test databases require an explicitly configured test-only host and `ALLOW_REMOTE_TEST_DATABASE=true`.

The example `.env` points to a new local development database. Creating it leaves the database empty until an authenticated applicant or authorized staff member enters records. The migration runner changes schema only; it does not populate business records. Existing databases are not cleared by this setup. Do not alter production schemas or records without the required explicit authorization.

### How the database fits together

PostgreSQL is the source of truth for application review, provider workflow state, current fund records, NAV approvals, reports, investor capital/unit ledgers, and audit history. Clerk remains the source of truth for sign-in and the trusted portal role; the application does not keep a second password or user-authentication table. Marketplace tables and their historical records remain isolated legacy data.

```text
Clerk user ID
  └── investor_applications (one application per Clerk user)
       ├── investor_application_reviews
       ├── investor_provider_workflows
       │    ├── provider_webhook_events (unique provider/event ID)
       │    └── investor_workflow_audit
       ├── investor_provider_workflows
       │    ├── provider_webhook_events
       │    └── investor_workflow_audit
       ├── investor_commitments -> funds (master)
       ├── investor_capital_events -> funds (master)
       └── investor_unit_ledger -> funds (master)

funds (master)
  ├── fund_holdings -> funds (underlying)
  │    ├── fund_commitments -> fund_commitment_events
  │    └── fund_valuation_inputs
  ├── fund_expenses_liabilities
  ├── fund_nav_snapshots -> fund_nav_snapshot_sources
  ├── fund_reports
  └── fund_distributions -> manual allocations -> preview -> authorized approval
       -> durable local-chain operation -> test distribution claims

approved investor_unit_ledger -> durable local-chain operation -> non-transferable test token mirror
investor_applications -> investor_demo_wallets (off-chain address mapping)

Legacy: fund_positions / fund_nav_valuations / marketplace tables
```

- IDs and foreign keys connect records; unique constraints prevent duplicate applications, provider objects, webhook events, and repeated investor/offering interest records.
- `CHECK` constraints enforce supported workflow statuses and positive NAV/unit values. Lifecycle functions and database transactions protect review and submission state changes.
- `NUMERIC(24,10)` stores unit balances and NAV per unit without using binary floating-point for database values. Investor market value is calculated from approved units × latest approved NAV per unit. A position without an approved NAV is shown as unpriced.
- NAV is calculated from explicitly selected approved source records. There is no automated market-pricing feed, FX conversion, or accounting policy engine; source selection and review remain administrator-controlled.
- `JSONB` stores structured provider/source metadata, offering terms and eligibility, and audit details where the shape is not a fixed set of columns.
- Audit tables record who submitted/reviewed a record and lifecycle changes. They provide application-level audit history; they are not a substitute for an organization's formal books-and-records or regulatory retention system.

## Backend API endpoints

Protected routes require a Clerk bearer token:

```http
Authorization: Bearer <clerk-session-token>
```

### Public endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/` | API status and Clerk configuration status |
| `GET` | `/api/health` | Health check |
| `GET` | `/api/public/stats` | Public aggregate portal statistics |

Webhook routes do not use Clerk authentication. They require valid provider signatures and configured database access.

### Shared authenticated endpoints

| Method | Endpoint | Role | Purpose |
|---|---|---|---|
| `GET` | `/api/me` | Any signed-in account | Return authenticated user ID and server-resolved role |
| `POST` | `/api/portal/registration/complete` | Verified signed-in account | Assign the least-privilege applicant role server-side and create a minimal draft; request data cannot choose a role |

### Investor endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/investor/application/config` | Read active server-configured workflow choices and requiredness |
| `POST` | `/api/investor/application` | Save/resume the authenticated investor's configured application draft |
| `GET` | `/api/investor/application` | Get the authenticated investor's own application, answers, and review state |
| `POST` | `/api/investor/application/submit` | Submit a complete draft only when its approved workflow and disclosures are configured |
| `POST` | `/api/investor/application/respond` | Respond to an information request after configured requirements are complete |
| `GET` | `/api/investor/workflow` | Get provider onboarding status and audit history |
| `POST` | `/api/investor/workflow/kyc/start` | Create or continue a Persona verification case |
| `GET` | `/api/investor/fund` | Get the signed-in approved investor's own fund, unit, NAV, report, and capital records |
| `GET` | `/api/investor/dashboard`, `/api/investor/nav` | Get approved, ownership-scoped investor dashboard and NAV projections |
| `POST` | `/api/investor/commitments` | Create a non-binding request only for the master fund and subscription workflow on the approved application |
| `POST` | `/api/investor/workflow/agreement/send` | Link a pending request to the current DocuSign workflow after KYC approval |
| Retired | `/api/investor/offerings`, `/api/investor/interests` | Return HTTP 410; individual-company marketplace workflows are unavailable |

### Retired marketplace endpoints

Legacy `/api/seller/*`, `/api/company-reviewer/*`, `/api/investor/offerings`, `/api/investor/interests`, and marketplace-admin routes return HTTP 410. Legacy records remain in PostgreSQL for historical reference only.

### Fund-manager endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/manager/funds` | PII-minimized fund, holding, valuation, and NAV preparation projection |
| `POST`, `PATCH` | `/api/admin/funds`, `/api/admin/funds/:id/status` | Create and maintain master/underlying fund records |
| `POST`, `PATCH` | `/api/admin/fund-holdings` and `/api/admin/fund-holdings/:id/status` | Select, activate, or exit manager-controlled underlying holdings |
| `POST` | `/api/admin/fund-valuation-inputs` | Submit source-linked valuation input |
| `POST` | `/api/admin/funds/:id/nav/calculate` | Calculate a pending NAV snapshot from explicit approved sources |

### Fund-operations endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/operations/funds`, `/api/admin/investors` | Load operational records and approved investor references |
| `POST` | `/api/admin/fund-commitments`, `/api/admin/fund-commitments/:id/events` | Record underlying commitments and capital events |
| `POST` | `/api/admin/fund-expenses-liabilities` | Submit an expense or liability for separate approval |
| `POST`, `PATCH` | `/api/admin/fund-reports`, `/api/admin/funds/:id/tokenization-preview` | Submit reports or create test-only token previews |
| `POST` | `/api/admin/investor-capital-events`, `/api/admin/investor-units` | Record evidenced capital and reconciled unit-ledger entries |
| `POST` | `/api/admin/fund-distributions`, `/api/admin/fund-distributions/:id/allocations`, `/api/admin/fund-distributions/:id/preview` | Prepare manual, simulation-only distribution records |
| `PUT`, `POST` | `/api/admin/investors/:id/demo-wallet`, `/api/admin/unit-ledger/:id/demo-chain`, `/api/admin/fund-distributions/:id/demo-chain` | Configure off-chain demo wallets and execute local-chain-only mirrors/claims |

### Compliance, approval, audit, and platform endpoints

| Method | Endpoint | Authorized role | Purpose |
|---|---|---|---|
| `GET` | `/api/compliance/workflows` | `compliance_reviewer` | List assigned provider cases only |
| `POST`, `PATCH` | `/api/compliance/workflows/:applicationId/notes`, `/api/compliance/workflows/:applicationId/kyc-review` | Assigned `compliance_reviewer` | Record evidence review or operational note for an assigned case |
| `GET` | `/api/admin/applications`, `/api/approver/workspace` | `approver` | Application queue and pending source/NAV/report/subscription/distribution approvals |
| `PATCH` | `/api/admin/applications/:id/review`, `/api/admin/fund-sources/:recordType/:id/review`, `/api/admin/fund-nav/:id/review`, `/api/admin/fund-reports/:id/review`, `/api/admin/investor-commitments/:id/review` | `approver` | Approve or reject records independently from preparation |
| `POST` | `/api/admin/fund-distributions/:id/approve` | `approver` | Approve a preview whose allocations exactly match its total |
| `GET` | `/api/audit/workspace` | `auditor_readonly` | Read approved/history and minimized audit records without mutation access |
| `GET`, `PATCH` | `/api/platform/staff`, `/api/platform/staff/:userId/role` | `platform_admin` | List staff and change allowlisted staff roles; changes are audited |
| `GET`, `POST` | `/api/platform/compliance-assignments` | `platform_admin` | View assignment history/candidates and assign a compliance reviewer |

Retired `/api/admin/dashboard`, marketplace, company, offering, and legacy NAV routes return HTTP 410. The older `admin` role is not a supported role and grants no active API access.

### Provider callback endpoints

| Method | Endpoint | Access |
|---|---|---|
| `POST` | `/api/webhooks/persona` | Provider signature required; event deduplicated and state-checked |
| `POST` | `/api/webhooks/docusign` | DocuSign Connect signature required; event deduplicated and state-checked |

Except for the routes explicitly listed as public, the routes above require a Clerk-authenticated request and applicable role/status checks. The webhook endpoints intentionally do not use a browser session; their trust boundary is provider signature validation.

### Important request rules

- Applications require a verified primary Clerk email, required contact fields, accepted privacy notice, and valid enumerated investor answers.
- Applications can be saved as drafts and progress through submitted, under review, more information required, approved, or rejected states. Approver decisions and applicant responses are recorded.
- Rejections and requests for more information require a non-empty approver note.
- An applicant can start Persona after submitting an application; an approved application is still required before subscription documents can be sent.
- Persona results are provider evidence only. A compliance reviewer must have an active assignment to review a case. Application approval and compliance evidence review are separate decisions; neither is a legal KYC, AML, sanctions, accreditation, or investment-eligibility determination.
- A DocuSign envelope can be sent only after the investor application is approved, Persona has returned an approved provider result, an assigned compliance reviewer has recorded a proceed decision, the investor has a verified primary email, and a pending subscription request exists. The current provider workflow supports one subscription envelope per investor account.
- Investor capital can be recorded only against an approved signed request and cannot exceed its requested amount. Units are not issued automatically; unit issuance requires recorded capital receipt and an operations source reference.
- NAV inputs, expenses, liabilities, capital events, and units require source references and valid dates. Valuation and effective timestamps cannot be future-dated.
- NAV snapshots use only explicitly selected approved asset inputs and liabilities dated on or before the snapshot. NAV per unit uses approved units outstanding at the valuation timestamp. A correction must name the latest non-pending snapshot for that reporting date and creates a linked revision; pending snapshots must be reviewed before another version is prepared.
- NAV is `total assets - total liabilities`; separately recorded expenses are not subtracted again. The snapshot records the version, source links, preparer, reviewer, timestamps, revision, and approval status. Investors see approved snapshots only.
- Investors can view only approved NAV history for funds where they have positive approved units; source-selection details and reviewer audit records are limited to authorized staff.
- Local token/distribution actions are disabled by default and unavailable when `NODE_ENV=production`. The server accepts only a loopback RPC with chain ID 31337; contract deployment also checks chain ID. Never configure a public/testnet/mainnet RPC or production key in this demo integration.
- The `FundUnitMirror` contract is deliberately not ERC-20 compatible and exposes no transfer or withdrawal function. Only its operator can mirror unit issues/redemptions and record distribution claims. The server links each token operation to one approved unit-ledger row, applies the fund conversion ratio, and persists the operation ID/state before sending.
- Distribution operations require an approver-approved distribution and exact allocation total; every recipient must still be an approved investor with a unique, assigned local demo wallet. The contract stores claim amounts only. It does not pay, transfer, redeem, or custody funds.
- Database uniqueness constraints prevent duplicate chain operations per unit-ledger entry or distribution. Retries reuse the saved operation ID; the contract rejects an already completed operation, and submitted transaction hashes are tracked for recovery.
- Fund distributions remain manual allocation records. Tokenization previews remain available without a chain. Enable and use the local blockchain procedure below only for isolated development/demo data.
- Provider webhook events must pass signature verification and valid state-transition checks.

## Testing and quality checks

### Current test setup

The server uses the built-in Node.js test runner and currently covers authorization-role resolution, configured application rules, provider integration, and database constraints:

- Allowlisted role recognition, trusted private-role resolution, and minimal-draft database constraints; legacy `admin` is denied.
- Configured workflow field validation, required disclosure acknowledgement, fail-closed submission readiness, and rejection of unsupported document-upload fields.
- Persona HMAC signature validation, timestamps, and rotated signatures.
- `npm run chain:test` in `server/` compiles and tests the demo contract's operator restriction, non-transferability, replay protection, unit burn bounds, and distribution allocation totals.
- DocuSign base64 HMAC signature validation and rotated signature headers.
- Webhook event deduplication.
- KYC and agreement state-transition rules.
- Database constraint and atomic application-submission behavior, including minimal drafts (requires `TEST_DATABASE_URL`).

Run the existing tests with:

```powershell
cd server
npm test
```

Run the client checks with:

```powershell
cd client
npm run lint
npm run build
```

### Recommended testing strategy

The best fit for this application is a layered test strategy:

1. **Unit tests** with Node's `node:test` for server validation, authorization, signature verification, state transitions, and database helper behavior.
2. **API integration tests** using a disposable PostgreSQL database to verify migrations, SQL functions, role enforcement, application review, NAV review, workflow locking, and webhook processing.
3. **React component tests** using Vitest and React Testing Library for loading/error states, role-specific dashboards, forms, validation messages, and refresh behavior.
4. **End-to-end tests** using Playwright for the critical investor and admin journeys:
   - Sign in and resolve a role.
   - Submit an investor application.
   - Review the application as an `approver`.
   - Assign a compliance case as a `platform_admin`, then review it as its assigned `compliance_reviewer`.
   - Start provider onboarding.
   - Prepare a NAV as `fund_manager`, approve it as `approver`, and display it to an eligible investor.
   - Display an investor's portfolio value.
5. **Contract tests** for Persona and DocuSign webhook payload parsing and signature headers using recorded, non-sensitive fixtures.
6. **Static checks** on every change with TypeScript build, ESLint, and the server test suite.

Provider calls should be mocked in automated tests. Real Persona, DocuSign, and Clerk sandbox smoke tests should run separately because they require external credentials and provider state.
The PostgreSQL constraint integration test uses `TEST_DATABASE_URL`, applies migrations inside a temporary schema, and rolls back its changes. It rejects production-like targets, requires a clearly named local test database, or an explicitly allowed remote test host and database.

## Provider integration and production notes

The default `INTEGRATION_MODE=sandbox` setting uses Persona sandbox credentials and a DocuSign demo account. Configure webhook destinations as:

```text
POST /api/webhooks/persona
POST /api/webhooks/docusign
```

Before production use, the organization must approve provider choice, templates, agreement language, consent, data retention, webhook configuration, account permissions, and compliance responsibilities. Use separate production credentials and the production DocuSign OAuth host. Never expose `CLERK_SECRET_KEY`, provider API keys, private signing keys, or webhook secrets in the client or source control.

The current deployment shape is a React static client, one Node/Express API service, and PostgreSQL. There is no queue/worker system, cache, load balancer, or separate object-storage service in this repository. For a hosted deployment, these can be separate services (for example, a static frontend host, a Node application host, and managed PostgreSQL); configure the production environment variables in the hosting providers, run migrations against the intended database before enabling traffic, use HTTPS, and allow only the deployed frontend origin in `CLIENT_URL`. This describes a deployment option, not a claim that those services are already configured.

## Available scripts

### Client

| Command | Description |
|---|---|
| `npm run dev` | Start the Vite development server |
| `npm run build` | Type-check and create a production client build |
| `npm run lint` | Run ESLint |
| `npm run preview` | Preview the production client build |

### Server

| Command | Description |
|---|---|
| `npm run dev` | Start the API with Nodemon |
| `npm start` | Start the API with Node |
| `npm run db:migrate` | Apply all PostgreSQL migrations |
| `npm run chain:node` | Start local Hardhat JSON-RPC on `127.0.0.1:8545` (chain ID 31337) |
| `npm run chain:compile` | Compile the local demonstration contract |
| `npm run chain:deploy` | Deploy the contract to the configured local node only |
| `npm run chain:test` | Test unit mirroring, operator authorization, replay protection, and distribution totals |
| `npm test` | Run Node server tests |

## Retired marketplace data

Marketplace tables and historical records remain in the database for traceability, but their routes are retired and they are not part of the fund-of-funds product. They are never converted into underlying fund holdings, investor commitments, units, or evidence of received capital. Marketplace seed and bulk-cleanup commands have been removed.

The portal does not execute investments, payments, or real blockchain transactions and does not independently determine identity, sanctions, accreditation, legal compliance, or investment eligibility. User-entered information remains unverified until the applicable provider evidence or authorized review is recorded.
