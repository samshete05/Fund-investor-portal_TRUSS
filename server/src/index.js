import 'dotenv/config'
import cors from 'cors'
import express from 'express'

import { clerkClient, clerkMiddleware, getAuth, requireAuth } from '@clerk/express'
import {
  addWorkflowAdminNote, assignFundPosition, createKycCase, ensureInvestorApplicationDraft, ensureInvestorWorkflow, getApplicationForWorkflow, getInvestorApplication, getInvestorProfileSnapshot,
  getAdminDashboard, getInvestorNav, getInvestorWorkflow, getWorkflowForApplication, listAdminApplications,
  pool, processProviderWebhook, requireDatabase, reviewInvestorApplication, saveAgreementEnvelope,
  reviewFundNav, submitFundNav, saveInvestorApplicationDraft, withApplicationLock,
  getPublicStats, respondToInvestorApplication, submitInvestorDraft, reviewKycEvidence,
  assignComplianceReviewer, beginPortalRoleChange, finishPortalRoleChange,
  listAssignedComplianceWorkflows, listComplianceAssignmentCandidates, listComplianceAssignments,
} from './db.js'
import { assertSupportedProviders, integrationEnvironment, kycProvider, esignProvider } from './integrations/config.js'
import { createPersonaContinuationLink, createPersonaInquiry, parsePersonaWebhook, verifyPersonaWebhook } from './integrations/persona.js'
import { createDocusignEnvelope, parseDocusignWebhook, verifyDocusignWebhook } from './integrations/docusign.js'
import {
  canDecideCompanyRequests, hasPermission, hasRequiredRole, isStaffRole,
  isPlatformAdmin, resolvePortalRole, STAFF_ROLES,
} from './integrations/security.js'
import { parsePositiveDecimal } from './validation.js'
import { databaseConstraintResponse } from './database-errors.js'
import {
  addDistributionAllocation, approveFundDistribution, assignInvestorDemoWallet,
  calculateFundNav, claimDemoChainOperation, createDistribution, createDistributionPreview,
  createExpenseLiability, createFund, createFundCommitment, createFundCommitmentEvent, getManagerFundOverview,
  createFundHolding, createFundReport, createInvestorCommitment, createTokenizationPreview,
  createValuationInput, getAdminFundOverview, getInvestorFundPortfolio, listApprovedInvestors,
  listApprovedUnitLedgerEntriesForMirror, listExistingDistributionOperationsForMirror,
  getPendingInvestorCommitment, linkInvestorCommitmentAgreement, markDemoChainOperationConfirmed,
  markDemoChainOperationFailed, markDemoChainOperationSubmitted, prepareDistributionChainOperation,
  prepareUnitMirrorOperation, recordInvestorCapitalEvent, recordInvestorUnits, reviewFundSource,
  reviewInvestorCommitment, reviewNavSnapshot,
  updateFundHoldingStatus, updateFundStatus,
} from './fund-of-funds.js'
import {
  assertDemoChainAvailable, executeDemoChainOperation, inspectDemoChainState,
  inspectDemoChainOperation, isDemoChainEnabled,
} from './demo-chain.js'
import {
  applicationSectionsFor, findInvestorApplicationWorkflow, getApplicantEntryWorkflow,
  getInvestorWorkflowReadiness,
  validateInvestorApplicationData,
} from './investor-application-config.js'

const app = express()
const port = Number(process.env.PORT ?? 3000)

async function getActiveWorkflowFund(workflow) {
  if (!workflow) return null
  const result = await pool.query(
    `SELECT id, name FROM funds
     WHERE id=$1 AND fund_type='master' AND status='active' AND is_demo=FALSE`,
    [workflow.masterFundId],
  )
  return result.rows[0] ?? null
}

async function getWorkflowForApplicationRecord(application) {
  if (!application) return null
  const workflow = findInvestorApplicationWorkflow(application?.workflow_key)
  if (!workflow || workflow.version !== application.workflow_version) return null
  const fund = await getActiveWorkflowFund(workflow)
  return fund ? { workflow, fund } : null
}

app.use(cors({ origin: process.env.CLIENT_URL ?? 'http://localhost:5173' }))
app.use(express.json({ verify: (req, _res, buffer) => { req.rawBody = Buffer.from(buffer) } }))
app.use(
  ['/api/seller', '/api/company-reviewer', '/api/admin/companies', '/api/admin/offerings', '/api/investor/offerings', '/api/investor/interests'],
  (_req, res) => res.status(410).json({ message: 'Company marketplace and individual-offering workflows are retired.' }),
)

const clerkConfigured = Boolean(process.env.CLERK_SECRET_KEY?.trim())

async function runDemoChainOperation(operation) {
  let claim = await claimDemoChainOperation(operation.operation_id)
  if (!claim.claimed && ['confirmed', 'submitted'].includes(claim.operation.status)) {
    const chainOperation = await inspectDemoChainOperation(claim.operation)
    if (chainOperation.present) {
      if (claim.operation.status === 'confirmed') {
        return { status: 200, operation: claim.operation }
      }
      const current = await executeDemoChainOperation(claim.operation, async () => {})
      const confirmed = await markDemoChainOperationConfirmed({
        operationId: claim.operation.operation_id,
        transactionHash: current.transactionHash,
        contractAddress: current.contractAddress,
      })
      return { status: 200, operation: confirmed }
    }
    if (chainOperation.pending) {
      return { status: 202, operation: claim.operation }
    }
    await markDemoChainOperationFailed({
      operationId: claim.operation.operation_id,
      errorCode: 'missing_on_current_chain',
    })
    claim = await claimDemoChainOperation(operation.operation_id)
  }
  if (!claim.claimed && claim.operation.status !== 'submitted') {
    return { status: 202, operation: claim.operation }
  }
  try {
    const result = await executeDemoChainOperation(claim.operation, async ({ transactionHash, contractAddress }) => {
      await markDemoChainOperationSubmitted({
        operationId: claim.operation.operation_id,
        transactionHash,
        contractAddress,
      })
    })
    if (result.status !== 'confirmed') return { status: 202, operation: { ...claim.operation, ...result } }
    const confirmed = await markDemoChainOperationConfirmed({
      operationId: claim.operation.operation_id,
      transactionHash: result.transactionHash,
      contractAddress: result.contractAddress,
    })
    return { status: 200, operation: confirmed }
  } catch (error) {
    await markDemoChainOperationFailed({
      operationId: claim.operation.operation_id,
      errorCode: error?.status === 503 ? 'local_chain_unavailable' : 'local_chain_operation_failed',
    })
    throw error
  }
}

async function getAdminFundOverviewWithChainStatus() {
  const overview = await getAdminFundOverview()
  const chainState = await inspectDemoChainState({ operations: overview.chainOperations })
  const operationStatuses = new Map(chainState.operations.map((operation) => [operation.operationId, operation.status]))
  return {
    ...overview,
    chainOperations: overview.chainOperations.map((operation) => ({
      ...operation,
      status: operationStatuses.get(operation.operation_id) ?? operation.status,
    })),
  }
}

app.get('/', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'fund-investor-portal-api',
    authentication: clerkConfigured ? 'configured' : 'needs_configuration',
    message: clerkConfigured ? 'API is ready.' : 'Add CLERK_SECRET_KEY to server/.env to enable authenticated endpoints.',
  })
})

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'fund-investor-portal-api', authentication: clerkConfigured ? 'configured' : 'needs_configuration' })
})

app.get('/api/public/stats', requireDatabase, async (_req, res) => {
  res.json(await getPublicStats())
})

app.use([
  '/api/seller',
  '/api/company-reviewer',
  '/api/investor/offerings',
  '/api/investor/interests',
  '/api/investor/dashboard',
  '/api/investor/nav',
  '/api/admin/marketplace',
  '/api/admin/companies',
  '/api/admin/offerings',
  '/api/admin/dashboard',
  '/api/admin/nav',
], (_req, res) => res.status(410).json({ message: 'This legacy marketplace or free-text position workflow is retired from the fund-of-funds portal.' }))

if (clerkConfigured) {
  app.use(clerkMiddleware())
} else {
  console.warn('CLERK_SECRET_KEY is missing. Public health routes are available; authenticated routes will return 503.')
}

function requireClerkConfiguration(_req, res, next) {
  if (!clerkConfigured) {
    return res.status(503).json({ message: 'Clerk is not configured on the server. Add CLERK_SECRET_KEY to server/.env and restart the API.' })
  }
  next()
}

async function loadClerkUser(req, res, next) {
  try {
    const { userId } = getAuth(req)
    if (!userId) return res.status(401).json({ message: 'Authentication required.' })
    req.clerkUser = await clerkClient.users.getUser(userId)
    const privateRole = req.clerkUser.privateMetadata?.role
    req.portalRole = resolvePortalRole(privateRole)
    next()
  } catch (error) {
    next(error)
  }
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!hasRequiredRole(req.portalRole, ...roles)) {
      return res.status(403).json({ message: `This action is not available to your account.` })
    }
    next()
  }
}

function requirePermission(permission) {
  return (req, res, next) => {
    if (!hasPermission(req.portalRole, permission)) {
      return res.status(403).json({ message: 'This action is not available to your account.' })
    }
    next()
  }
}

async function requireApprovedInvestor(req, res, next) {
  try {
    const result = await pool.query(
      `SELECT id FROM investor_applications
       WHERE clerk_user_id=$1 AND status='approved' AND is_demo=FALSE`,
      [req.clerkUser.id],
    )
    if (!result.rowCount) {
      return res.status(403).json({ message: 'This action is available to approved investors only.' })
    }
    next()
  } catch (error) {
    next(error)
  }
}

function requireCompanyDecisionRole(req, res, next) {
  if (!canDecideCompanyRequests(req.portalRole)) {
    return res.status(403).json({ message: 'Only a company manager or assigned company reviewer can decide investor requests.' })
  }
  next()
}

function text(value, maxLength = 500) {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= maxLength ? value.trim() : null
}

function dateOnly(value) {
  const date = text(value, 10)
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  const parsed = new Date(`${date}T00:00:00.000Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : null
}

function timestamp(value) {
  const dateTime = text(value, 40)
  if (!dateTime || !/(Z|[+-]\d{2}:\d{2})$/i.test(dateTime) || !Number.isFinite(Date.parse(dateTime))) return null
  return dateTime
}

function formatUsd(amount) {
  const [whole, fraction = ''] = amount.split('.')
  const cents = BigInt((fraction + '00').slice(0, 2)) + (fraction[2] >= '5' ? 1n : 0n)
  const rounded = BigInt(whole) * 100n + cents
  return `$${(rounded / 100n).toLocaleString('en-US')}.${(rounded % 100n).toString().padStart(2, '0')}`
}

function primaryEmail(clerkUser) {
  return clerkUser.emailAddresses?.find(({ id }) => id === clerkUser.primaryEmailAddressId)
}

app.get('/api/me', requireClerkConfiguration, requireAuth(), loadClerkUser, (req, res) => {
  const legacyRole = ['admin', 'seller', 'seller_applicant', 'company_reviewer'].includes(req.clerkUser.privateMetadata?.role)
  res.json({ userId: req.clerkUser.id, role: req.portalRole, roleMigrationRequired: legacyRole })
})

app.get('/api/platform/staff', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('staff:manage'), async (_req, res) => {
  const result = await clerkClient.users.getUserList({ limit: 100 })
  const users = (result.data ?? []).flatMap((user) => {
    const role = resolvePortalRole(user.privateMetadata?.role)
    if (!isStaffRole(role) && !isPlatformAdmin(role)) return []
    const email = user.emailAddresses?.find(({ id }) => id === user.primaryEmailAddressId)?.emailAddress ?? null
    return [{
      userId: user.id,
      role,
      name: [user.firstName, user.lastName].filter(Boolean).join(' ') || 'Staff account',
      email,
    }]
  })
  return res.json({ staff: users })
})

app.patch('/api/platform/staff/:userId/role', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('staff:manage'), requireDatabase, async (req, res) => {
  const targetId = text(req.params.userId, 160)
  const newRole = req.body?.role
  if (!targetId || targetId === req.clerkUser.id || !STAFF_ROLES.includes(newRole)) {
    return res.status(400).json({ message: 'Choose a different staff account and one of the permitted staff roles.' })
  }
  const target = await clerkClient.users.getUser(targetId)
  const previousRole = target.privateMetadata?.role
  if (previousRole && !isStaffRole(previousRole) && previousRole !== 'admin') {
    return res.status(409).json({ message: 'Investor and applicant roles cannot be changed through staff administration.' })
  }
  const auditId = await beginPortalRoleChange({
    actorId: req.clerkUser.id,
    targetId,
    previousRole: typeof previousRole === 'string' ? previousRole : null,
    newRole,
  })
  try {
    await clerkClient.users.updateUserMetadata(targetId, {
      privateMetadata: { ...target.privateMetadata, role: newRole },
    })
    await finishPortalRoleChange(auditId, 'completed')
  } catch (error) {
    await finishPortalRoleChange(auditId, 'failed', 'clerk_role_update_failed')
    throw error
  }
  return res.json({ userId: targetId, role: newRole })
})

app.get('/api/platform/compliance-assignments', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('compliance:assign'), requireDatabase, async (_req, res) => {
  const [assignments, candidates] = await Promise.all([
    listComplianceAssignments(),
    listComplianceAssignmentCandidates(),
  ])
  return res.json({ assignments, candidates })
})

app.post('/api/platform/compliance-assignments', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('compliance:assign'), requireDatabase, async (req, res) => {
  const applicationId = Number(req.body?.applicationId)
  const reviewerId = text(req.body?.reviewerUserId, 160)
  if (!Number.isSafeInteger(applicationId) || applicationId < 1 || !reviewerId) {
    return res.status(400).json({ message: 'Choose an application and a compliance reviewer.' })
  }
  const reviewer = await clerkClient.users.getUser(reviewerId)
  if (resolvePortalRole(reviewer.privateMetadata?.role) !== 'compliance_reviewer') {
    return res.status(400).json({ message: 'The selected account does not have the compliance reviewer role.' })
  }
  const assignment = await assignComplianceReviewer({ applicationId, reviewerId, actorId: req.clerkUser.id })
  if (!assignment) return res.status(404).json({ message: 'Application is not available for compliance assignment.' })
  return res.status(201).json({ assignment })
})

app.post('/api/portal/registration/complete', requireClerkConfiguration, requireAuth(), loadClerkUser, requireDatabase, async (req, res) => {
  const clerkEmail = primaryEmail(req.clerkUser)
  if (clerkEmail?.verification?.status !== 'verified') {
    return res.status(403).json({ message: 'Verify your primary email before completing portal registration.' })
  }

  let role = req.portalRole
  if (!req.clerkUser.privateMetadata?.role) {
    role = 'investor_applicant'
    await clerkClient.users.updateUserMetadata(req.clerkUser.id, {
      privateMetadata: { ...req.clerkUser.privateMetadata, role },
    })
  } else if (!role) {
    return res.status(403).json({ message: 'This account has an unsupported portal role.' })
  }

  if (role === 'investor_applicant' || role === 'investor') {
    const firstName = text(req.clerkUser.firstName, 100)
    const lastName = text(req.clerkUser.lastName, 100)
    const email = text(clerkEmail.emailAddress, 320)
    if (!firstName || !lastName || !email) {
      return res.status(400).json({ message: 'Add your name to your verified Clerk account before continuing.' })
    }
    await ensureInvestorApplicationDraft({ clerkUserId: req.clerkUser.id, firstName, lastName, email })
  }
  return res.status(201).json({ role })
})

app.get('/api/investor/application/config', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('investor_applicant', 'investor'), requireDatabase, async (req, res) => {
  const application = await getInvestorApplication(req.clerkUser.id)
  const assigned = await getWorkflowForApplicationRecord(application)
  const entryWorkflow = getApplicantEntryWorkflow()
  const workflow = assigned?.workflow
    ?? (application?.workflow_key && application.workflow_key !== entryWorkflow?.key ? null : entryWorkflow)
  const fund = assigned?.fund ?? await getActiveWorkflowFund(workflow)
  const publicWorkflow = workflow && fund
    ? (() => {
      const { approvalReference: _approvalReference, persona, subscription, ...configuration } = workflow
      return {
        ...configuration,
        fundName: fund.name,
        persona: { enabled: persona.enabled },
        subscription: { enabled: subscription.enabled, agreementVersion: subscription.agreementVersion },
        readiness: getInvestorWorkflowReadiness(workflow),
      }
    })()
    : null
  const workflows = publicWorkflow ? [publicWorkflow] : []
  return res.json({
    workflows,
    investorTypes: workflow?.investorTypes ?? [],
    configurationRequired: workflows.length === 0,
    message: workflows.length === 0
      ? 'No unique server-resolved applicant workflow is configured. You may save a draft, but submission and provider actions remain unavailable.'
      : null,
  })
})

app.post('/api/investor/application', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('investor_applicant', 'investor'), requireDatabase, async (req, res) => {
  const clerkEmail = primaryEmail(req.clerkUser)
  if (clerkEmail?.verification?.status !== 'verified') {
    return res.status(403).json({ message: 'Verify your primary email address before saving an investor application.' })
  }
  const firstName = text(req.clerkUser.firstName, 100)
  const lastName = text(req.clerkUser.lastName, 100)
  const email = text(clerkEmail.emailAddress, 320)
  if (!firstName || !lastName || !email) return res.status(400).json({ message: 'Your verified Clerk account must include your name and email address.' })

  const investorKind = text(req.body?.investorKind, 40)
  if (!['individual', 'organization'].includes(investorKind)) {
    return res.status(400).json({ message: 'Select an individual or organization application.' })
  }
  const existingApplication = await getInvestorApplication(req.clerkUser.id)
  const assigned = await getWorkflowForApplicationRecord(existingApplication)
  const entryWorkflow = getApplicantEntryWorkflow()
  const workflow = assigned?.workflow
    ?? (existingApplication?.workflow_key && existingApplication.workflow_key !== entryWorkflow?.key ? null : entryWorkflow)
  if (existingApplication?.workflow_key && !workflow) {
    return res.status(409).json({ message: 'The application workflow is no longer active. Contact the portal team before editing this application.' })
  }
  const requestWorkflowKey = req.body?.workflowKey
  if (requestWorkflowKey !== undefined && requestWorkflowKey !== null
    && text(requestWorkflowKey, 80) !== (workflow?.key ?? null)) {
    return res.status(403).json({ message: 'Application workflow is assigned by the server and cannot be selected by the applicant.' })
  }
  const answers = req.body?.answers ?? {}
  const acknowledgedDocumentIds = req.body?.acknowledgedDocumentIds ?? []
  if (workflow) {
    const fund = await getActiveWorkflowFund(workflow)
    if (!fund) return res.status(409).json({ message: 'The selected fund is not available for applications.' })
    const errors = validateInvestorApplicationData(workflow, investorKind, answers, acknowledgedDocumentIds)
    if (errors.length) return res.status(400).json({ message: 'Correct the application draft fields and try again.', errors })
  } else if (!workflow) {
    if (!answers || typeof answers !== 'object' || Array.isArray(answers) || Object.keys(answers).length > 0
      || !Array.isArray(acknowledgedDocumentIds) || acknowledgedDocumentIds.length > 0) {
      return res.status(409).json({ message: 'No workflow is configured for application answers or disclosures. Save only your investor type until configuration is available.' })
    }
  }

  await ensureInvestorApplicationDraft({ clerkUserId: req.clerkUser.id, firstName, lastName, email })
  const result = await saveInvestorApplicationDraft({
    clerkUserId: req.clerkUser.id,
    firstName,
    lastName,
    email,
    investorKind,
    workflow,
    answers,
    fieldSnapshot: workflow
      ? applicationSectionsFor(workflow, investorKind).flatMap(({ fields }) => fields.map(({ id, label, type, sensitive, reason }) => ({
        id, label, type, sensitive, reason,
      })))
      : [],
    acknowledgedDocuments: workflow
      ? workflow.disclosures
        .filter((document) => acknowledgedDocumentIds.includes(document.id))
        .map(({ id, version }) => ({ id, version }))
      : [],
  })
  if (result.outcome === 'not_editable') {
    return res.status(409).json({ message: 'This application cannot be edited in its current state.' })
  }
  return res.json({ application: await getInvestorApplication(req.clerkUser.id) })
})

app.get('/api/investor/application', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('investor_applicant', 'investor'), requireDatabase, async (req, res) => {
  const clerkEmail = primaryEmail(req.clerkUser)
  if (clerkEmail?.verification?.status !== 'verified') return res.status(403).json({ message: 'Verify your primary email before opening an application.' })
  const firstName = text(req.clerkUser.firstName, 100)
  const lastName = text(req.clerkUser.lastName, 100)
  const email = text(clerkEmail.emailAddress, 320)
  if (!firstName || !lastName || !email) return res.status(400).json({ message: 'Your verified Clerk account must include your name and email address.' })
  await ensureInvestorApplicationDraft({ clerkUserId: req.clerkUser.id, firstName, lastName, email })
  const application = await getInvestorApplication(req.clerkUser.id)
  return res.json({ application })
})

app.post('/api/investor/application/submit', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('investor_applicant', 'investor'), requireDatabase, async (req, res) => {
  const application = await getInvestorApplication(req.clerkUser.id)
  const configured = await getWorkflowForApplicationRecord(application)
  if (!configured) {
    return res.status(409).json({ message: 'A current approved jurisdiction and fund workflow is required before submission.' })
  }
  const readiness = getInvestorWorkflowReadiness(configured.workflow)
  if (!readiness.ready) {
    return res.status(409).json({ message: 'This workflow is not ready to accept applications.', errors: readiness.reasons })
  }
  const acknowledgements = Array.isArray(application.acknowledged_documents)
    ? application.acknowledged_documents.map(({ id }) => id)
    : []
  const errors = validateInvestorApplicationData(
    configured.workflow,
    application.investor_kind,
    application.application_answers,
    acknowledgements,
    true,
  )
  if (errors.length) return res.status(400).json({ message: 'Complete the configured application requirements before submission.', errors })
  const result = await submitInvestorDraft(req.clerkUser.id)
  if (result.outcome === 'not_draft') return res.status(409).json({ message: 'There is no saved application draft to submit.' })
  return res.json({ application: result.application })
})

app.post('/api/investor/application/respond', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('investor_applicant', 'investor'), requireDatabase, async (req, res) => {
  const response = text(req.body?.response, 1000)
  if (!response) return res.status(400).json({ message: 'Provide the additional information requested by the administrator.' })
  const application = await getInvestorApplication(req.clerkUser.id)
  const configured = await getWorkflowForApplicationRecord(application)
  if (!configured || !getInvestorWorkflowReadiness(configured.workflow).ready) {
    return res.status(409).json({ message: 'A current approved application workflow is required before responding.' })
  }
  const acknowledgements = Array.isArray(application.acknowledged_documents)
    ? application.acknowledged_documents.map(({ id }) => id)
    : []
  const errors = validateInvestorApplicationData(
    configured.workflow,
    application.investor_kind,
    application.application_answers,
    acknowledgements,
    true,
  )
  if (errors.length) return res.status(400).json({ message: 'Complete the configured application requirements before resubmitting.', errors })
  const result = await respondToInvestorApplication(req.clerkUser.id, response)
  if (result.outcome !== 'submitted') return res.status(409).json({ message: 'Your application is not waiting for additional information.' })
  return res.json({ application: result.application })
})

app.get('/api/investor/fund', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('investor_applicant', 'investor'), requireDatabase, requireApprovedInvestor, async (req, res) => {
  const portfolio = await getInvestorFundPortfolio(req.clerkUser.id)
  const chainState = await inspectDemoChainState({
    mirrors: portfolio.funds.map((fund) => ({
      fundId: String(fund.id),
      tokenSymbol: fund.token_symbol,
      walletAddress: fund.demo_wallet_address,
      expectedTokenUnits: fund.expected_token_units,
    })),
    operations: portfolio.chainOperations,
  })
  const mirrors = new Map(chainState.mirrors.map((mirror) => [String(mirror.fundId), mirror]))
  const operationStatuses = new Map(chainState.operations.map((operation) => [operation.operationId, operation.status]))
  return res.json({
    ...portfolio,
    chainStatus: {
      enabled: chainState.enabled,
      available: chainState.available,
      contractAddress: chainState.contractAddress,
      message: chainState.message ?? null,
    },
    funds: portfolio.funds.map((fund) => ({
      ...fund,
      tokenMirror: mirrors.get(String(fund.id)) ?? null,
    })),
    chainOperations: portfolio.chainOperations.map((operation) => ({
      ...operation,
      current_status: operationStatuses.get(operation.operation_id) ?? operation.status,
    })),
    distributionPreviews: portfolio.distributionPreviews.map((distribution) => ({
      ...distribution,
      current_chain_status: distribution.operation_id
        ? operationStatuses.get(distribution.operation_id) ?? distribution.chain_status
        : null,
    })),
  })
})

app.post('/api/investor/commitments', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('investor_applicant', 'investor'), requireDatabase, requireApprovedInvestor, async (req, res) => {
  const masterFundId = Number(req.body?.masterFundId)
  const requestedAmount = parsePositiveDecimal(req.body?.requestedAmount)
  if (!Number.isSafeInteger(masterFundId) || masterFundId < 1 || !requestedAmount || (requestedAmount.split('.')[1]?.length ?? 0) > 2) {
    return res.status(400).json({ message: 'Provide an active fund and a positive requested amount with at most two decimal places.' })
  }
  const application = await getInvestorApplication(req.clerkUser.id)
  const configured = await getWorkflowForApplicationRecord(application)
  if (!configured || !configured.workflow.subscription.enabled
    || !getInvestorWorkflowReadiness(configured.workflow).ready
    || configured.workflow.masterFundId !== masterFundId) {
    return res.status(409).json({ message: 'A configured subscription workflow for this fund is required before creating a commitment request.' })
  }
  const commitment = await createInvestorCommitment({
    clerkUserId: req.clerkUser.id,
    masterFundId,
    requestedAmount,
    sourceReference: 'investor_portal_request',
  })
  return res.status(201).json({ commitment })
})

app.get('/api/admin/applications', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('approval:view'), requireDatabase, async (_req, res) => {
  const applications = await listAdminApplications()
  return res.json({ applications })
})

app.get('/api/admin/investors', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('fund:read_operations'), requireDatabase, async (_req, res) => {
  return res.json({ investors: await listApprovedInvestors() })
})

app.get('/api/admin/funds', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('fund:read_operations'), requireDatabase, async (_req, res) => {
  return res.json(await getAdminFundOverviewWithChainStatus())
})

app.get('/api/manager/funds', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('fund:manage'), requireDatabase, async (_req, res) => {
  return res.json(await getManagerFundOverview())
})

app.get('/api/operations/funds', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('fund:read_operations'), requireDatabase, async (_req, res) => {
  return res.json(await getAdminFundOverviewWithChainStatus())
})

app.get('/api/approver/workspace', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('approval:view'), requireDatabase, async (_req, res) => {
  const [sources, navSnapshots, reports, commitments, distributions] = await Promise.all([
    pool.query(
      `SELECT 'valuation' AS record_type, v.id, f.name AS fund_name, v.line_item_key AS record_name,
        v.value_amount::text AS amount, v.currency_code::text, v.status, v.valuation_as_of::text AS effective_date,
        v.source_reference, v.submitted_by_clerk_user_id AS entered_by, v.created_at::text AS entered_at
       FROM fund_valuation_inputs v JOIN funds f ON f.id=v.master_fund_id
       WHERE v.status='pending' AND v.is_demo=FALSE AND f.is_demo=FALSE
       UNION ALL
       SELECT 'expense_liability', e.id, f.name, e.description, e.amount::text,
        e.currency_code::text, e.status, e.effective_as_of::text, e.source_reference,
        e.submitted_by_clerk_user_id, e.created_at::text
       FROM fund_expenses_liabilities e JOIN funds f ON f.id=e.master_fund_id
       WHERE e.status='pending' AND e.is_demo=FALSE AND f.is_demo=FALSE
       UNION ALL
       SELECT 'underlying_commitment', c.id, m.name, u.name,
        c.commitment_amount::text, c.currency_code::text, c.status, c.commitment_date::text,
        c.source_reference, c.created_by_clerk_user_id, c.created_at::text
       FROM fund_commitments c JOIN fund_holdings h ON h.id=c.holding_id
       JOIN funds m ON m.id=h.master_fund_id JOIN funds u ON u.id=h.underlying_fund_id
       WHERE c.status='draft' AND c.is_demo=FALSE AND h.is_demo=FALSE AND m.is_demo=FALSE AND u.is_demo=FALSE
       UNION ALL
       SELECT 'commitment_event', e.id, m.name, e.event_type, e.amount::text,
        e.currency_code::text, e.status, e.effective_at::text, e.source_reference,
        e.recorded_by_clerk_user_id, e.created_at::text
       FROM fund_commitment_events e JOIN fund_commitments c ON c.id=e.commitment_id
       JOIN fund_holdings h ON h.id=c.holding_id JOIN funds m ON m.id=h.master_fund_id
       JOIN funds u ON u.id=h.underlying_fund_id
       WHERE e.status='pending' AND e.is_demo=FALSE AND c.is_demo=FALSE AND h.is_demo=FALSE
         AND m.is_demo=FALSE AND u.is_demo=FALSE
       UNION ALL
       SELECT 'capital_event', e.id, f.name, e.event_type || ' · application ' || e.application_id::text, e.amount::text,
        e.currency_code::text, e.status, e.effective_at::text, e.source_reference,
        e.recorded_by_clerk_user_id, e.created_at::text
       FROM investor_capital_events e JOIN funds f ON f.id=e.master_fund_id
       JOIN investor_applications a ON a.id=e.application_id
       WHERE e.status='pending' AND e.is_demo=FALSE AND f.is_demo=FALSE AND a.is_demo=FALSE
       UNION ALL
       SELECT 'unit_entry', e.id, f.name, e.entry_type || ' · application ' || e.application_id::text, e.units_delta::text,
        'units', e.status, e.effective_at::text, e.source_reference,
        e.created_by_clerk_user_id, e.created_at::text
       FROM investor_unit_ledger e JOIN funds f ON f.id=e.master_fund_id
       JOIN investor_applications a ON a.id=e.application_id
       WHERE e.status='pending' AND e.is_demo=FALSE AND f.is_demo=FALSE AND a.is_demo=FALSE
       ORDER BY fund_name, id`,
    ),
    pool.query(
      `SELECT n.id, n.master_fund_id, f.name AS fund_name, n.reporting_date,
        n.net_assets::text, n.nav_per_unit::text, n.currency_code, n.status,
        n.is_demo, n.revision_number, n.calculation_version
       FROM fund_nav_snapshots n JOIN funds f ON f.id=n.master_fund_id
       WHERE n.status='pending' AND n.is_demo=FALSE AND f.is_demo=FALSE ORDER BY n.reporting_date, n.id`,
    ),
    pool.query(
      `SELECT r.id, r.title, f.name AS fund_name, r.reporting_period_end,
        r.status, r.is_demo
       FROM fund_reports r JOIN funds f ON f.id=r.master_fund_id
       WHERE r.status='pending' AND r.is_demo=FALSE AND f.is_demo=FALSE ORDER BY r.created_at`,
    ),
    pool.query(
      `SELECT c.id, c.application_id, f.name AS fund_name, c.requested_amount::text,
        c.currency_code, c.status, c.is_demo
       FROM investor_commitments c JOIN funds f ON f.id=c.master_fund_id
       JOIN investor_applications a ON a.id=c.application_id
       WHERE c.status='signed' AND c.is_demo=FALSE AND f.is_demo=FALSE AND a.is_demo=FALSE ORDER BY c.created_at`,
    ),
    pool.query(
      `SELECT d.id, d.master_fund_id, f.name AS fund_name, d.total_amount::text,
        d.currency_code, d.status, d.distribution_date, d.is_demo
       FROM fund_distributions d JOIN funds f ON f.id=d.master_fund_id
       WHERE d.status='previewed' AND d.is_demo=FALSE AND f.is_demo=FALSE ORDER BY d.distribution_date`,
    ),
  ])
  return res.json({
    sources: sources.rows,
    navSnapshots: navSnapshots.rows,
    reports: reports.rows,
    commitments: commitments.rows,
    distributions: distributions.rows,
  })
})

app.get('/api/audit/workspace', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('audit:read'), requireDatabase, async (_req, res) => {
  const [funds, navSnapshots, reports, distributions, fundEvents, applicationEvents, providerEvents] = await Promise.all([
    pool.query(`SELECT id, name, fund_type, asset_class, currency_code, status, created_at FROM funds WHERE is_demo=FALSE ORDER BY created_at DESC`),
    pool.query(`SELECT n.id, f.name AS fund_name, n.reporting_date, n.valuation_as_of, n.net_assets::text,
      n.nav_per_unit::text, n.currency_code, n.status, n.revision_number, n.supersedes_snapshot_id,
      n.calculation_version, n.is_demo, n.created_at
      FROM fund_nav_snapshots n JOIN funds f ON f.id=n.master_fund_id
      WHERE n.is_demo=FALSE AND f.is_demo=FALSE
      ORDER BY n.reporting_date DESC, n.revision_number DESC, n.id DESC`),
    pool.query(`SELECT r.id, f.name AS fund_name, r.title, r.reporting_period_end, r.status, r.is_demo, r.created_at
      FROM fund_reports r JOIN funds f ON f.id=r.master_fund_id
      WHERE r.is_demo=FALSE AND f.is_demo=FALSE ORDER BY r.created_at DESC`),
    pool.query(`SELECT d.id, f.name AS fund_name, d.distribution_date, d.total_amount::text, d.currency_code,
      d.status, d.approved_at, d.created_at
      FROM fund_distributions d JOIN funds f ON f.id=d.master_fund_id
      WHERE d.is_demo=FALSE AND f.is_demo=FALSE ORDER BY d.created_at DESC`),
    pool.query(`SELECT id, created_at, actor_clerk_user_id, entity_type, entity_id, event_type, source_reference, details
      FROM fund_audit_events WHERE details->>'demo' IS DISTINCT FROM 'true'
      ORDER BY created_at DESC LIMIT 200`),
    pool.query(`SELECT r.id, r.application_id, r.reviewer_clerk_user_id, r.previous_status, r.new_status, r.created_at, a.is_demo
      FROM investor_application_reviews r JOIN investor_applications a ON a.id=r.application_id
      WHERE r.is_demo=FALSE AND a.is_demo=FALSE
      ORDER BY r.created_at DESC LIMIT 200`),
    pool.query(`SELECT e.id, e.application_id, e.provider, e.event_type, e.old_status, e.new_status, e.created_at, w.is_demo
      FROM investor_workflow_audit e JOIN investor_provider_workflows w ON w.application_id=e.application_id
      JOIN investor_applications a ON a.id=e.application_id
      WHERE e.is_demo=FALSE AND w.is_demo=FALSE AND a.is_demo=FALSE
      ORDER BY e.created_at DESC LIMIT 200`),
  ])
  return res.json({
    funds: funds.rows,
    navSnapshots: navSnapshots.rows,
    reports: reports.rows,
    distributions: distributions.rows,
    fundEvents: fundEvents.rows,
    applicationEvents: applicationEvents.rows,
    providerEvents: providerEvents.rows,
  })
})

app.put('/api/admin/investors/:id/demo-wallet', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('token:demo'), requireDatabase, async (req, res) => {
  if (!isDemoChainEnabled()) return res.status(503).json({ message: 'Local blockchain demo actions are disabled.' })
  const applicationId = Number(req.params.id)
  const walletAddress = typeof req.body?.walletAddress === 'string' ? req.body.walletAddress.trim() : ''
  if (!Number.isSafeInteger(applicationId) || applicationId < 1 || !/^0x[0-9a-fA-F]{40}$/.test(walletAddress)) {
    return res.status(400).json({ message: 'Provide an approved investor application and a valid local test-wallet address.' })
  }
  const wallet = await assignInvestorDemoWallet({ applicationId, walletAddress, actor: req.clerkUser.id })
  return res.json({ wallet, mode: 'local_demo' })
})

app.post('/api/admin/unit-ledger/:id/demo-chain', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('token:demo'), requireDatabase, async (req, res) => {
  const ledgerEntryId = Number(req.params.id)
  if (!Number.isSafeInteger(ledgerEntryId) || ledgerEntryId < 1) {
    return res.status(400).json({ message: 'Provide a valid approved unit-ledger entry.' })
  }
  await assertDemoChainAvailable()
  const operation = await prepareUnitMirrorOperation({ ledgerEntryId, actor: req.clerkUser.id })
  const result = await runDemoChainOperation(operation)
  return res.status(result.status).json({ operation: result.operation, mode: 'local_demo' })
})

app.post('/api/admin/funds/:id/demo-chain/reconcile', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('token:demo'), requireDatabase, async (req, res) => {
  const masterFundId = Number(req.params.id)
  if (!Number.isSafeInteger(masterFundId) || masterFundId < 1) {
    return res.status(400).json({ message: 'Provide a valid master fund.' })
  }
  await assertDemoChainAvailable()
  const results = []
  for (const ledgerEntryId of await listApprovedUnitLedgerEntriesForMirror(masterFundId)) {
    const operation = await prepareUnitMirrorOperation({ ledgerEntryId, actor: req.clerkUser.id })
    const result = await runDemoChainOperation(operation)
    results.push(result.operation)
    if (result.status !== 200) {
      return res.status(202).json({ operations: results, mode: 'local_demo', message: 'Mirror reconciliation is still pending.' })
    }
  }
  for (const operation of await listExistingDistributionOperationsForMirror(masterFundId)) {
    const result = await runDemoChainOperation(operation)
    results.push(result.operation)
    if (result.status !== 200) {
      return res.status(202).json({ operations: results, mode: 'local_demo', message: 'Mirror reconciliation is still pending.' })
    }
  }
  return res.json({
    operations: results,
    mode: 'local_demo',
    message: 'The current local chain was reconciled from approved unit entries and previously approved allocation operations. No payment was made.',
  })
})

app.post('/api/admin/funds', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('fund:manage'), requireDatabase, async (req, res) => {
  const name = text(req.body?.name, 160)
  const fundType = req.body?.fundType
  const assetClass = req.body?.assetClass ?? null
  const currencyCode = typeof req.body?.currencyCode === 'string' ? req.body.currencyCode.trim() : ''
  const sourceReference = text(req.body?.sourceReference, 300)
  const tokenSymbol = req.body?.tokenSymbol ? text(req.body.tokenSymbol, 20) : null
  const tokenUnitsPerFundUnit = req.body?.tokenUnitsPerFundUnit ? parsePositiveDecimal(req.body.tokenUnitsPerFundUnit) : null
  if (!name || !['master', 'underlying'].includes(fundType) || !/^[A-Z]{3}$/.test(currencyCode) || !sourceReference ||
      (fundType === 'master' && assetClass !== null) ||
      (fundType === 'underlying' && !['private_equity', 'private_credit'].includes(assetClass)) ||
      (Boolean(tokenSymbol) !== Boolean(tokenUnitsPerFundUnit))) {
    return res.status(400).json({ message: 'Provide a fund name, type, ISO currency, source reference, valid asset class for underlying funds, and both or neither token preview settings.' })
  }
  const fund = await createFund({
    name, fundType, assetClass, currencyCode,
    description: text(req.body?.description, 3000),
    sourceReference,
    tokenSymbol,
    tokenUnitsPerFundUnit,
    actor: req.clerkUser.id,
  })
  return res.status(201).json({ fund })
})

app.patch('/api/admin/funds/:id/status', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('fund:manage'), requireDatabase, async (req, res) => {
  const id = Number(req.params.id)
  const status = req.body?.status
  const sourceReference = text(req.body?.sourceReference, 300)
  if (!Number.isSafeInteger(id) || id < 1 || !['draft', 'active', 'closed'].includes(status) || !sourceReference) {
    return res.status(400).json({ message: 'Choose a valid fund and status, and provide a source reference.' })
  }
  const fund = await updateFundStatus(id, status, req.clerkUser.id, sourceReference)
  if (!fund) return res.status(409).json({ message: 'Fund not found or the requested status transition is not allowed.' })
  return res.json({ fund })
})

app.post('/api/admin/fund-holdings', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('fund:manage'), requireDatabase, async (req, res) => {
  const masterFundId = Number(req.body?.masterFundId)
  const underlyingFundId = Number(req.body?.underlyingFundId)
  const sourceReference = text(req.body?.sourceReference, 300)
  if (!Number.isSafeInteger(masterFundId) || masterFundId < 1 || !Number.isSafeInteger(underlyingFundId) || underlyingFundId < 1 || !sourceReference) {
    return res.status(400).json({ message: 'Choose a master fund, an underlying fund, and provide a source reference.' })
  }
  const holding = await createFundHolding({
    masterFundId, underlyingFundId, sourceReference, managerNote: text(req.body?.managerNote, 1000), actor: req.clerkUser.id,
  })
  return res.status(201).json({ holding })
})

app.patch('/api/admin/fund-holdings/:id/status', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('fund:manage'), requireDatabase, async (req, res) => {
  const id = Number(req.params.id)
  const status = req.body?.status
  const sourceReference = text(req.body?.sourceReference, 300)
  if (!Number.isSafeInteger(id) || id < 1 || !['active', 'exited'].includes(status) || !sourceReference) {
    return res.status(400).json({ message: 'Choose a valid holding status and provide a source reference.' })
  }
  const holding = await updateFundHoldingStatus(id, status, req.clerkUser.id, sourceReference)
  if (!holding) return res.status(409).json({ message: 'Holding is not available for this status transition.' })
  return res.json({ holding })
})

app.post('/api/admin/fund-commitments', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('subscription:manage'), requireDatabase, async (req, res) => {
  const holdingId = Number(req.body?.holdingId)
  const commitmentAmount = parsePositiveDecimal(req.body?.commitmentAmount)
  const currencyCode = typeof req.body?.currencyCode === 'string' ? req.body.currencyCode.trim() : ''
  const commitmentDate = dateOnly(req.body?.commitmentDate)
  const sourceReference = text(req.body?.sourceReference, 300)
  if (!Number.isSafeInteger(holdingId) || holdingId < 1 || !commitmentAmount ||
      (commitmentAmount.split('.')[1]?.length ?? 0) > 2 || !/^[A-Z]{3}$/.test(currencyCode) ||
      !commitmentDate || !sourceReference) {
    return res.status(400).json({ message: 'Provide a holding, positive commitment amount, currency, valid date, and source reference.' })
  }
  const commitment = await createFundCommitment({
    holdingId, commitmentAmount, currencyCode, commitmentDate, sourceReference,
    sourceNote: text(req.body?.sourceNote, 1000), actor: req.clerkUser.id,
  })
  return res.status(201).json({ commitment })
})

app.post('/api/admin/fund-commitments/:id/events', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('subscription:manage'), requireDatabase, async (req, res) => {
  const commitmentId = Number(req.params.id)
  const eventType = req.body?.eventType
  const amount = parsePositiveDecimal(req.body?.amount)
  const currencyCode = typeof req.body?.currencyCode === 'string' ? req.body.currencyCode.trim() : ''
  const effectiveAt = timestamp(req.body?.effectiveAt)
  const sourceReference = text(req.body?.sourceReference, 300)
  if (!Number.isSafeInteger(commitmentId) || commitmentId < 1 ||
      !['capital_call', 'capital_contributed', 'commitment_returned'].includes(eventType) ||
      !amount || (amount.split('.')[1]?.length ?? 0) > 2 || !/^[A-Z]{3}$/.test(currencyCode) ||
      !effectiveAt || Date.parse(effectiveAt) > Date.now() || !sourceReference) {
    return res.status(400).json({ message: 'Provide a valid commitment event, amount, currency, effective date, and source reference.' })
  }
  const event = await createFundCommitmentEvent({
    commitmentId, eventType, amount, currencyCode, effectiveAt,
    sourceReference, sourceNote: text(req.body?.sourceNote, 1000), actor: req.clerkUser.id,
  })
  return res.status(201).json({ event })
})

app.post('/api/admin/fund-valuation-inputs', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('valuation:prepare'), requireDatabase, async (req, res) => {
  const masterFundId = Number(req.body?.masterFundId)
  const inputType = req.body?.inputType
  const holdingId = req.body?.holdingId == null || req.body?.holdingId === '' ? null : Number(req.body.holdingId)
  const valueAmount = parsePositiveDecimal(String(req.body?.valueAmount ?? '0'))
  const currencyCode = typeof req.body?.currencyCode === 'string' ? req.body.currencyCode.trim() : ''
  const valuationAsOf = timestamp(req.body?.valuationAsOf)
  const sourceName = text(req.body?.sourceName, 160)
  const sourceReference = text(req.body?.sourceReference, 300)
  const sourceData = req.body?.sourceData ?? {}
  if (!Number.isSafeInteger(masterFundId) || masterFundId < 1 ||
      !['holding_value', 'cash_asset', 'other_asset'].includes(inputType) ||
      (inputType === 'holding_value' && (!Number.isSafeInteger(holdingId) || holdingId < 1)) ||
      (inputType !== 'holding_value' && holdingId !== null) ||
      !valueAmount || (valueAmount.split('.')[1]?.length ?? 0) > 2 || !/^[A-Z]{3}$/.test(currencyCode) ||
      !valuationAsOf || Date.parse(valuationAsOf) > Date.now() ||
      !sourceName || !sourceReference || typeof sourceData !== 'object' || Array.isArray(sourceData)) {
    return res.status(400).json({ message: 'Provide a valid asset input, amount, currency, past valuation date, source, and JSON source details.' })
  }
  const lineItemKey = inputType === 'holding_value' ? `holding:${holdingId}` : text(req.body?.lineItemKey, 120)
  if (!lineItemKey) return res.status(400).json({ message: 'Provide a stable line-item key for the cash or other asset input.' })
  const input = await createValuationInput({
    masterFundId, holdingId, inputType, lineItemKey, valueAmount, currencyCode, valuationAsOf,
    sourceName, sourceReference, sourceNote: text(req.body?.sourceNote, 1000), sourceData, actor: req.clerkUser.id,
  })
  return res.status(201).json({ input })
})

app.post('/api/admin/fund-expenses-liabilities', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('capital:record'), requireDatabase, async (req, res) => {
  const masterFundId = Number(req.body?.masterFundId)
  const entryType = req.body?.entryType
  const description = text(req.body?.description, 300)
  const amount = parsePositiveDecimal(req.body?.amount)
  const currencyCode = typeof req.body?.currencyCode === 'string' ? req.body.currencyCode.trim() : ''
  const effectiveAsOf = timestamp(req.body?.effectiveAsOf)
  const dueDate = req.body?.dueDate ? dateOnly(req.body.dueDate) : null
  const sourceReference = text(req.body?.sourceReference, 300)
  if (!Number.isSafeInteger(masterFundId) || masterFundId < 1 || !['expense', 'liability'].includes(entryType) ||
      !description || !amount || (amount.split('.')[1]?.length ?? 0) > 2 || !/^[A-Z]{3}$/.test(currencyCode) ||
      !effectiveAsOf || Date.parse(effectiveAsOf) > Date.now() || (req.body?.dueDate && !dueDate) || !sourceReference) {
    return res.status(400).json({ message: 'Provide a valid expense or liability, amount, currency, effective date, and source reference.' })
  }
  const record = await createExpenseLiability({
    masterFundId, entryType, description, amount, currencyCode, effectiveAsOf,
    dueDate, sourceReference, sourceNote: text(req.body?.sourceNote, 1000), actor: req.clerkUser.id,
  })
  return res.status(201).json({ record })
})

app.patch('/api/admin/fund-sources/:recordType/:id/review', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('source:approve'), requireDatabase, async (req, res) => {
  const recordType = req.params.recordType
  const id = Number(req.params.id)
  const status = req.body?.status
  const note = text(req.body?.note, 1000)
  const statuses = recordType === 'underlying_commitment' ? ['approved', 'cancelled'] : ['approved', 'rejected']
  if (!Number.isSafeInteger(id) || id < 1 || !statuses.includes(status) || (status === 'rejected' && !note)) {
    return res.status(400).json({ message: 'Choose a valid fund record and review status; rejected records require a note.' })
  }
  const record = await reviewFundSource({ recordType, id, status, actor: req.clerkUser.id, note })
  if (!record) return res.status(409).json({ message: 'This fund record is not waiting for review.' })
  return res.json({ record })
})

app.post('/api/admin/funds/:id/nav/calculate', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('nav:prepare'), requireDatabase, async (req, res) => {
  const masterFundId = Number(req.params.id)
  const reportingDate = dateOnly(req.body?.reportingDate)
  const valuationAsOf = timestamp(req.body?.valuationAsOf)
  const revisionOfSnapshotId = req.body?.revisionOfSnapshotId == null || req.body?.revisionOfSnapshotId === ''
    ? null
    : Number(req.body.revisionOfSnapshotId)
  const assetInputIds = Array.isArray(req.body?.assetInputIds) ? req.body.assetInputIds.map(Number) : []
  const adjustmentIds = Array.isArray(req.body?.adjustmentIds) ? req.body.adjustmentIds.map(Number) : []
  if (!Number.isSafeInteger(masterFundId) || masterFundId < 1 ||
      (revisionOfSnapshotId !== null && (!Number.isSafeInteger(revisionOfSnapshotId) || revisionOfSnapshotId < 1)) ||
      !reportingDate || Date.parse(`${reportingDate}T00:00:00.000Z`) > Date.now() ||
      !valuationAsOf || Date.parse(valuationAsOf) > Date.now() ||
      Date.parse(valuationAsOf) > Date.parse(`${reportingDate}T23:59:59.999Z`) ||
      !assetInputIds.length || assetInputIds.length > 200 || adjustmentIds.length > 200 ||
      [...assetInputIds, ...adjustmentIds].some((id) => !Number.isSafeInteger(id) || id < 1) ||
      new Set(assetInputIds).size !== assetInputIds.length || new Set(adjustmentIds).size !== adjustmentIds.length) {
    return res.status(400).json({ message: 'Provide a master fund, valid reporting/valuation dates, unique approved asset inputs, and optional unique approved expense/liability IDs.' })
  }
  const snapshot = await calculateFundNav({
    masterFundId, reportingDate, valuationAsOf, assetInputIds, adjustmentIds, revisionOfSnapshotId, actor: req.clerkUser.id,
  })
  return res.status(201).json({ snapshot })
})

app.patch('/api/admin/fund-nav/:id/review', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('nav:approve'), requireDatabase, async (req, res) => {
  const id = Number(req.params.id)
  const status = req.body?.status
  const note = text(req.body?.note, 1000)
  if (!Number.isSafeInteger(id) || id < 1 || !['approved', 'rejected'].includes(status) || (status === 'rejected' && !note)) {
    return res.status(400).json({ message: 'Approve the NAV snapshot or reject it with a review note.' })
  }
  const snapshot = await reviewNavSnapshot({ id, status, actor: req.clerkUser.id, note })
  if (!snapshot) return res.status(409).json({ message: 'NAV snapshot was already reviewed or does not exist.' })
  return res.json({ snapshot })
})

app.post('/api/admin/fund-reports', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('report:prepare'), requireDatabase, async (req, res) => {
  const masterFundId = Number(req.body?.masterFundId)
  const title = text(req.body?.title, 200)
  const periodStart = dateOnly(req.body?.periodStart)
  const periodEnd = dateOnly(req.body?.periodEnd)
  const documentReference = text(req.body?.documentReference, 500)
  if (!Number.isSafeInteger(masterFundId) || masterFundId < 1 || !title ||
      !periodStart || !periodEnd || Date.parse(periodStart) > Date.parse(periodEnd) || !documentReference) {
    return res.status(400).json({ message: 'Provide a master fund, report title, valid reporting period, and private document reference.' })
  }
  const report = await createFundReport({
    masterFundId, title, periodStart, periodEnd, documentReference,
    sourceNote: text(req.body?.sourceNote, 1000), actor: req.clerkUser.id,
  })
  return res.status(201).json({ report })
})

app.patch('/api/admin/fund-reports/:id/review', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('report:approve'), requireDatabase, async (req, res) => {
  const id = Number(req.params.id)
  const status = req.body?.status
  const note = text(req.body?.note, 1000)
  if (!Number.isSafeInteger(id) || id < 1 || !['approved', 'rejected'].includes(status) || (status === 'rejected' && !note)) {
    return res.status(400).json({ message: 'Approve the report or reject it with a review note.' })
  }
  const report = await reviewFundSource({ recordType: 'report', id, status, actor: req.clerkUser.id, note })
  if (!report) return res.status(409).json({ message: 'Report was already reviewed or does not exist.' })
  return res.json({ report })
})

app.patch('/api/admin/investor-commitments/:id/review', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('subscription:approve'), requireDatabase, async (req, res) => {
  const id = Number(req.params.id)
  const status = req.body?.status
  const note = text(req.body?.note, 1000)
  if (!Number.isSafeInteger(id) || id < 1 || !['approved', 'rejected'].includes(status) || (status === 'rejected' && !note)) {
    return res.status(400).json({ message: 'Approve a signed subscription request or reject it with a review note.' })
  }
  const commitment = await reviewInvestorCommitment({ id, status, actor: req.clerkUser.id, sourceReference: note, note })
  if (!commitment) return res.status(409).json({ message: 'Only signed subscription requests can be approved; pending, sent, or signed requests may be rejected.' })
  return res.json({ commitment })
})

app.post('/api/admin/investor-capital-events', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('capital:record'), requireDatabase, async (req, res) => {
  const applicationId = Number(req.body?.applicationId)
  const masterFundId = Number(req.body?.masterFundId)
  const eventType = req.body?.eventType
  const amount = parsePositiveDecimal(req.body?.amount)
  const currencyCode = typeof req.body?.currencyCode === 'string' ? req.body.currencyCode.trim() : ''
  const effectiveAt = timestamp(req.body?.effectiveAt)
  const sourceReference = text(req.body?.sourceReference, 300)
  if (!Number.isSafeInteger(applicationId) || applicationId < 1 || !Number.isSafeInteger(masterFundId) || masterFundId < 1 ||
      !['capital_received', 'capital_returned'].includes(eventType) || !amount ||
      (amount.split('.')[1]?.length ?? 0) > 2 || !/^[A-Z]{3}$/.test(currencyCode) ||
      !effectiveAt || Date.parse(effectiveAt) > Date.now() || !sourceReference) {
    return res.status(400).json({ message: 'Provide an approved investor, master fund, capital event, amount, currency, date, and source reference.' })
  }
  const event = await recordInvestorCapitalEvent({
    applicationId, masterFundId, eventType, amount, currencyCode, effectiveAt,
    sourceReference, sourceNote: text(req.body?.sourceNote, 1000), actor: req.clerkUser.id,
  })
  return res.status(201).json({ event })
})

app.post('/api/admin/investor-units', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('units:record'), requireDatabase, async (req, res) => {
  const applicationId = Number(req.body?.applicationId)
  const masterFundId = Number(req.body?.masterFundId)
  const entryType = req.body?.entryType
  const rawDelta = typeof req.body?.unitsDelta === 'string' ? req.body.unitsDelta.trim() : ''
  const positiveDelta = parsePositiveDecimal(rawDelta.startsWith('-') ? rawDelta.slice(1) : rawDelta)
  const effectiveAt = timestamp(req.body?.effectiveAt)
  const sourceReference = text(req.body?.sourceReference, 300)
  const signValid = entryType === 'issue' ? !rawDelta.startsWith('-') : entryType === 'redeem' ? rawDelta.startsWith('-') : entryType === 'correction'
  if (!Number.isSafeInteger(applicationId) || applicationId < 1 || !Number.isSafeInteger(masterFundId) || masterFundId < 1 ||
      !['issue', 'redeem', 'correction'].includes(entryType) || !positiveDelta || !signValid ||
      !effectiveAt || Date.parse(effectiveAt) > Date.now() || !sourceReference) {
    return res.status(400).json({ message: 'Provide an approved investor, fund, correctly signed unit entry, effective date, and reconciliation source reference.' })
  }
  const unitsDelta = rawDelta.startsWith('-') ? `-${positiveDelta}` : positiveDelta
  const entry = await recordInvestorUnits({
    applicationId, masterFundId, entryType, unitsDelta, effectiveAt, sourceReference,
    sourceNote: text(req.body?.sourceNote, 1000), actor: req.clerkUser.id,
  })
  return res.status(201).json({ entry })
})

app.post('/api/admin/funds/:id/tokenization-preview', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('token:demo'), requireDatabase, async (req, res) => {
  const masterFundId = Number(req.params.id)
  const applicationId = Number(req.body?.applicationId)
  if (!Number.isSafeInteger(masterFundId) || masterFundId < 1 || !Number.isSafeInteger(applicationId) || applicationId < 1) {
    return res.status(400).json({ message: 'Provide a valid master fund and approved investor application.' })
  }
  const preview = await createTokenizationPreview({ masterFundId, applicationId, actor: req.clerkUser.id })
  return res.status(201).json({ preview })
})

app.post('/api/admin/fund-distributions', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('distribution:prepare'), requireDatabase, async (req, res) => {
  const masterFundId = Number(req.body?.masterFundId)
  const distributionDate = dateOnly(req.body?.distributionDate)
  const currencyCode = typeof req.body?.currencyCode === 'string' ? req.body.currencyCode.trim() : ''
  const totalAmount = parsePositiveDecimal(req.body?.totalAmount)
  const sourceReference = text(req.body?.sourceReference, 300)
  if (!Number.isSafeInteger(masterFundId) || masterFundId < 1 || !distributionDate ||
      !/^[A-Z]{3}$/.test(currencyCode) ||
      !totalAmount || (totalAmount.split('.')[1]?.length ?? 0) > 2 || !sourceReference) {
    return res.status(400).json({ message: 'Provide an active master fund, date, currency, positive amount, and source reference.' })
  }
  const distribution = await createDistribution({
    masterFundId, distributionDate, currencyCode, totalAmount, sourceReference,
    sourceNote: text(req.body?.sourceNote, 1000), actor: req.clerkUser.id,
  })
  return res.status(201).json({ distribution })
})

app.post('/api/admin/fund-distributions/:id/allocations', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('distribution:prepare'), requireDatabase, async (req, res) => {
  const distributionId = Number(req.params.id)
  const applicationId = Number(req.body?.applicationId)
  const amount = parsePositiveDecimal(req.body?.amount)
  const sourceReference = text(req.body?.sourceReference, 300)
  if (!Number.isSafeInteger(distributionId) || distributionId < 1 || !Number.isSafeInteger(applicationId) || applicationId < 1 ||
      !amount || (amount.split('.')[1]?.length ?? 0) > 2 || !sourceReference) {
    return res.status(400).json({ message: 'Provide an approved investor, distribution, positive manual allocation, and source reference.' })
  }
  const allocation = await addDistributionAllocation({ distributionId, applicationId, amount, sourceReference, actor: req.clerkUser.id })
  return res.status(201).json({ allocation })
})

app.post('/api/admin/fund-distributions/:id/preview', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('distribution:prepare'), requireDatabase, async (req, res) => {
  const distributionId = Number(req.params.id)
  if (!Number.isSafeInteger(distributionId) || distributionId < 1) return res.status(400).json({ message: 'Provide a valid distribution.' })
  return res.json(await createDistributionPreview({ distributionId, actor: req.clerkUser.id }))
})

app.post('/api/admin/fund-distributions/:id/approve', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('distribution:approve'), requireDatabase, async (req, res) => {
  const distributionId = Number(req.params.id)
  if (!Number.isSafeInteger(distributionId) || distributionId < 1) return res.status(400).json({ message: 'Provide a valid distribution.' })
  const distribution = await approveFundDistribution({ distributionId, actor: req.clerkUser.id })
  return res.json({ distribution })
})

app.post('/api/admin/fund-distributions/:id/demo-chain', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('distribution:prepare'), requireDatabase, async (req, res) => {
  const distributionId = Number(req.params.id)
  if (!Number.isSafeInteger(distributionId) || distributionId < 1) return res.status(400).json({ message: 'Provide a valid distribution.' })
  await assertDemoChainAvailable()
  const operation = await prepareDistributionChainOperation({ distributionId, actor: req.clerkUser.id })
  const result = await runDemoChainOperation(operation)
  return res.status(result.status).json({ operation: result.operation, mode: 'local_demo' })
})

app.get('/api/investor/offerings', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('investor_applicant', 'investor'), requireDatabase, requireApprovedInvestor, async (req, res) => {
  const application = await getInvestorApplication(req.clerkUser.id)
  if (!application || application.status !== 'approved') return res.status(403).json({ message: 'Published offerings are available only to approved investors.' })
  return res.json({ offerings: await listPublishedOfferings(req.clerkUser.id) })
})

app.post('/api/investor/interests', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('investor_applicant', 'investor'), requireDatabase, requireApprovedInvestor, async (req, res) => {
  const offeringId = Number(req.body?.offeringId)
  const decision = req.body?.decision === 'not_interested' ? 'not_interested' : 'interested'
  const intendedAmount = decision === 'not_interested' ? 0 : Number(req.body?.intendedAmount)
  const note = text(req.body?.note, 1000)
  if (!Number.isSafeInteger(offeringId) || offeringId < 1 || !Number.isFinite(intendedAmount) || (decision === 'interested' && intendedAmount <= 0)) {
    return res.status(400).json({ message: 'Provide a published offering and a positive intended amount when interested.' })
  }
  const profile = await getInvestorProfileSnapshot(req.clerkUser.id)
  if (!profile) return res.status(403).json({ message: 'Your approved investor profile could not be loaded.' })
  const interest = await createExpressionOfInterest({ investorClerkUserId: req.clerkUser.id, offeringId, intendedAmount, note, investorProfileSnapshot: profile, decision })
  if (!interest) return res.status(409).json({ message: 'The offering is unavailable or your investor profile is not approved.' })
  return res.status(201).json({ interest })
})

app.get('/api/investor/interests', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('investor_applicant', 'investor'), requireDatabase, requireApprovedInvestor, async (req, res) => {
  return res.json({ interests: await listInvestorInterests(req.clerkUser.id) })
})

app.post('/api/seller/companies', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('seller_applicant', 'seller'), requireDatabase, async (req, res) => {
  const legalName = text(req.body?.legalName, 200)
  const jurisdiction = text(req.body?.jurisdiction, 100)
  const offeringType = text(req.body?.offeringType, 100)
  const description = text(req.body?.description, 2000)
  const authorityConfirmed = req.body?.authorityConfirmed === true
  if (!legalName || !jurisdiction || !offeringType || !authorityConfirmed) return res.status(400).json({ message: 'Legal name, jurisdiction, offering type, and authority confirmation are required.' })
  return res.status(201).json({ company: await createCompany({ clerkUserId: req.clerkUser.id, legalName, jurisdiction, offeringType, description, authorityConfirmed }) })
})

app.get('/api/seller/companies', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('seller_applicant', 'seller'), requireDatabase, async (req, res) => {
  return res.json({ companies: await listMemberCompanies(req.clerkUser.id) })
})

app.post('/api/seller/onboarding', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('seller_applicant', 'seller'), requireDatabase, async (req, res) => {
  const clerkEmail = primaryEmail(req.clerkUser)
  const legalName = text(req.body?.legalName, 200)
  const displayName = text(req.body?.displayName, 200)
  const jurisdiction = text(req.body?.jurisdiction, 100)
  const sector = text(req.body?.sector, 160)
  const website = text(req.body?.website, 300)
  const representativeName = text(req.body?.representativeName, 200)
  const representativePhone = text(req.body?.representativePhone, 50)
  const offeringType = text(req.body?.offeringType, 100)
  const description = text(req.body?.description, 3000)
  const offeringName = text(req.body?.offeringName, 200)
  const summary = text(req.body?.summary, 3000)
  const riskDisclosures = text(req.body?.riskDisclosures, 3000)
  const useOfProceeds = text(req.body?.useOfProceeds, 3000)
  const instrumentType = text(req.body?.instrumentType, 100)
  const targetAmount = Number(req.body?.targetAmount)
  const minimumInterestAmount = Number(req.body?.minimumInterestAmount)
  const maximumInterestAmount = Number(req.body?.maximumInterestAmount)
  const unitPrice = req.body?.unitPrice == null || req.body?.unitPrice === '' ? null : Number(req.body.unitPrice)
  const openingDate = text(req.body?.openingDate, 20)
  const closingDate = text(req.body?.closingDate, 20)
  const eligibilityCriteria = req.body?.eligibilityCriteria && typeof req.body.eligibilityCriteria === 'object' && !Array.isArray(req.body.eligibilityCriteria) ? req.body.eligibilityCriteria : {}
  const supportingDocuments = Array.isArray(req.body?.supportingDocuments) ? req.body.supportingDocuments.slice(0, 20).map((value) => text(value, 500)).filter(Boolean) : []
  const documentReferences = Array.isArray(req.body?.documentReferences) ? req.body.documentReferences.slice(0, 20).map((value) => text(value, 500)).filter(Boolean) : []
  const proposedTerms = req.body?.proposedTerms && typeof req.body.proposedTerms === 'object' && !Array.isArray(req.body.proposedTerms) ? req.body.proposedTerms : {}
  if (!clerkEmail?.emailAddress || !legalName || !displayName || !jurisdiction || !sector || !representativeName || !representativePhone || !offeringType || !description || !offeringName || !summary || !instrumentType || !riskDisclosures || !useOfProceeds || !Number.isFinite(targetAmount) || targetAmount <= 0 || !Number.isFinite(minimumInterestAmount) || minimumInterestAmount <= 0 || !Number.isFinite(maximumInterestAmount) || maximumInterestAmount < minimumInterestAmount || (unitPrice !== null && (!Number.isFinite(unitPrice) || unitPrice <= 0)) || !openingDate || !closingDate || !Number.isFinite(Date.parse(openingDate)) || !Number.isFinite(Date.parse(closingDate)) || Date.parse(openingDate) > Date.parse(closingDate)) {
    return res.status(400).json({ message: 'Complete the company and funding offering details before continuing.' })
  }
  return res.status(201).json({
    onboarding: await createSellerOnboarding({
      clerkUserId: req.clerkUser.id, contactEmail: clerkEmail.emailAddress, legalName, jurisdiction, offeringType,
      displayName, sector, website, representativeName, representativePhone, description, supportingDocuments,
      offeringName, summary, instrumentType, targetAmount, minimumInterestAmount, maximumInterestAmount, unitPrice,
      openingDate, closingDate, riskDisclosures, useOfProceeds, eligibilityCriteria, documentReferences, proposedTerms,
    }),
  })
})

app.get('/api/seller/offerings', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('seller_applicant', 'seller'), requireDatabase, async (req, res) => {
  return res.json({ offerings: await listMemberOfferings(req.clerkUser.id) })
})

app.patch('/api/seller/companies/:id/submit', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('seller_applicant', 'seller'), requireDatabase, async (req, res) => {
  const companyId = Number(req.params.id)
  const result = await pool.query(
    `WITH current AS (SELECT status FROM companies WHERE id=$1 AND created_by=$2)
     UPDATE companies c SET status='pending_review',updated_at=NOW()
     WHERE c.id=$1 AND c.created_by=$2 AND c.status IN ('draft','needs_changes')
     RETURNING c.*, (SELECT status FROM current) AS previous_status`,
    [companyId, req.clerkUser.id],
  )
  if (!result.rowCount) return res.status(409).json({ message: 'Company is not available for submission.' })
  await pool.query(`INSERT INTO marketplace_audit_events (actor_clerk_user_id,entity_type,entity_id,event_type,previous_status,new_status) VALUES ($1,'company',$2,'submitted',$3,'pending_review')`, [req.clerkUser.id, companyId, result.rows[0].status])
  return res.json({ company: result.rows[0] })
})

app.post('/api/seller/offerings', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('seller_applicant', 'seller'), requireDatabase, async (req, res) => {
  const companyId = Number(req.body?.companyId)
  const name = text(req.body?.name, 200)
  const summary = text(req.body?.summary, 2000)
  const riskDisclosures = text(req.body?.riskDisclosures, 3000)
  const useOfProceeds = text(req.body?.useOfProceeds, 2000)
  const proposedTerms = req.body?.proposedTerms && typeof req.body.proposedTerms === 'object' ? req.body.proposedTerms : {}
  const eligibilityCriteria = req.body?.eligibilityCriteria && typeof req.body.eligibilityCriteria === 'object' ? req.body.eligibilityCriteria : {}
  if (!Number.isSafeInteger(companyId) || companyId < 1 || !name || !summary || !riskDisclosures || !useOfProceeds) {
    return res.status(400).json({ message: 'Company, name, summary, risk disclosures, and use of proceeds are required.' })
  }
  const offering = await createOffering({ clerkUserId: req.clerkUser.id, companyId, name, summary, proposedTerms, eligibilityCriteria, riskDisclosures, useOfProceeds })
  if (!offering) return res.status(403).json({ message: 'You are not authorized to create offerings for this company.' })
  return res.status(201).json({ offering })
})

app.patch('/api/seller/offerings/:id/submit', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('seller_applicant', 'seller'), requireDatabase, async (req, res) => {
  const offeringId = Number(req.params.id)
  const result = await pool.query(
    `WITH current AS (SELECT status FROM offerings WHERE id=$1 AND created_by=$2)
     UPDATE offerings o SET status='pending_review',updated_at=NOW()
     WHERE o.id=$1 AND o.created_by=$2 AND o.status IN ('draft','needs_changes')
     RETURNING o.*, (SELECT status FROM current) AS previous_status`,
    [offeringId, req.clerkUser.id],
  )
  if (!result.rowCount) return res.status(409).json({ message: 'Offering is not available for submission.' })
  await pool.query(`INSERT INTO marketplace_audit_events (actor_clerk_user_id,entity_type,entity_id,event_type,previous_status,new_status) VALUES ($1,'offering',$2,'submitted',$3,'pending_review')`, [req.clerkUser.id, offeringId, result.rows[0].status])
  return res.json({ offering: result.rows[0] })
})

app.get('/api/company-reviewer/interests', requireClerkConfiguration, requireAuth(), loadClerkUser, requireCompanyDecisionRole, requireDatabase, async (req, res) => {
  return res.json({ interests: await listCompanyInterests(req.clerkUser.id) })
})

app.patch('/api/company-reviewer/interests/:id', requireClerkConfiguration, requireAuth(), loadClerkUser, requireCompanyDecisionRole, requireDatabase, async (req, res) => {
  const id = Number(req.params.id)
  const status = req.body?.status
  const note = text(req.body?.note, 1000)
  if (!Number.isSafeInteger(id) || !['accepted', 'rejected', 'under_review', 'needs_information'].includes(status)) return res.status(400).json({ message: 'Choose a valid request decision.' })
  if (['rejected', 'needs_information'].includes(status) && !note) return res.status(400).json({ message: 'Add a note for this request decision.' })
  const interest = await decideExpression({ clerkUserId: req.clerkUser.id, id, status, note })
  if (!interest) return res.status(403).json({ message: 'You are not authorized to decide this request.' })
  return res.json({ interest })
})

app.get('/api/admin/marketplace', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('admin'), requireDatabase, async (_req, res) => {
  const [companies, offerings, interests] = await Promise.all([
    pool.query('SELECT * FROM companies ORDER BY created_at DESC'),
    pool.query('SELECT o.*, c.legal_name FROM offerings o JOIN companies c ON c.id=o.company_id ORDER BY o.created_at DESC'),
    pool.query(`SELECT e.*,o.name AS offering_name,c.legal_name FROM expressions_of_interest e JOIN offerings o ON o.id=e.offering_id JOIN companies c ON c.id=o.company_id ORDER BY e.created_at DESC`),
  ])
  return res.json({ companies: companies.rows, offerings: offerings.rows, interests: interests.rows })
})

app.patch('/api/admin/companies/:id/review', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('admin'), requireDatabase, async (req, res) => {
  const id = Number(req.params.id)
  const status = req.body?.status
  const note = text(req.body?.note, 1000)
  if (!Number.isSafeInteger(id) || !['approved', 'needs_changes', 'rejected', 'suspended'].includes(status)) return res.status(400).json({ message: 'Choose a valid company review status.' })
  if ((status === 'needs_changes' || status === 'rejected') && !note) return res.status(400).json({ message: 'Add a message explaining the company review decision.' })
  const result = await reviewCompany({ id, status, note, reviewer: req.clerkUser.id })
  if (!result) return res.status(409).json({ message: 'Company is not available for review.' })
  return res.json({ company: result })
})

app.post('/api/admin/companies/:id/reviewers', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('admin'), requireDatabase, async (req, res) => {
  const companyId = Number(req.params.id)
  const reviewerClerkUserId = text(req.body?.clerkUserId, 120)
  if (!Number.isSafeInteger(companyId) || companyId < 1 || !reviewerClerkUserId) return res.status(400).json({ message: 'Provide a valid company and Clerk user ID.' })
  const result = await pool.query(
    `INSERT INTO company_memberships (company_id,clerk_user_id,role) VALUES ($1,$2,'reviewer')
     ON CONFLICT (company_id,clerk_user_id) DO UPDATE SET role='reviewer' RETURNING *`,
    [companyId, reviewerClerkUserId],
  )
  return res.status(201).json({ membership: result.rows[0] })
})

app.patch('/api/admin/offerings/:id/review', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('admin'), requireDatabase, async (req, res) => {
  const id = Number(req.params.id)
  const status = req.body?.status
  const note = text(req.body?.note, 1000)
  if (!Number.isSafeInteger(id) || !['approved', 'needs_changes', 'published', 'paused', 'rejected'].includes(status)) return res.status(400).json({ message: 'Choose a valid offering review status.' })
  if ((status === 'needs_changes' || status === 'rejected') && !note) return res.status(400).json({ message: 'Add a message explaining the offering review decision.' })
  const result = await reviewOffering({ id, status, note, reviewer: req.clerkUser.id })
  if (!result) return res.status(409).json({ message: 'Offering is not available for review.' })
  return res.json({ offering: result })
})

app.patch('/api/admin/applications/:id/review', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('application:review'), requireDatabase, async (req, res) => {
  const id = Number(req.params.id)
  const status = req.body?.status
  const note = typeof req.body?.note === 'string' ? req.body.note.trim() : ''
  if (!Number.isSafeInteger(id) || id < 1 || !['under_review', 'more_information_required', 'approved', 'rejected'].includes(status)) {
    return res.status(400).json({ message: 'Choose a valid application review status.' })
  }
  if (['more_information_required', 'rejected'].includes(status) && !note) {
    return res.status(400).json({ message: 'Add a note when requesting information or rejecting an application.' })
  }
  if (note.length > 1000) return res.status(400).json({ message: 'Review notes must be 1,000 characters or fewer.' })

  const review = await reviewInvestorApplication(id, status, note || null, req.clerkUser.id)
  if (review.outcome === 'not_found') return res.status(404).json({ message: 'Investor application not found.' })
  if (review.outcome === 'not_reviewable') return res.status(409).json({ message: 'This application is not in a state that can receive that review action.' })
  return res.json({ application: review.application })
})

app.get('/api/investor/workflow', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('investor_applicant', 'investor'), requireDatabase, async (req, res) => {
  const application = await getInvestorApplication(req.clerkUser.id)
  if (!application) return res.status(404).json({ message: 'Save an investor application draft to view onboarding progress.' })
  await ensureInvestorWorkflow(application.id, req.clerkUser.id)
  const workflow = await getInvestorWorkflow(req.clerkUser.id)
  if (!workflow) return res.status(404).json({ message: 'Investor onboarding progress is not available.' })
  return res.json({ workflow, sandboxMode: integrationEnvironment() === 'sandbox' })
})

app.post('/api/investor/workflow/kyc/start', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('investor_applicant', 'investor'), requireDatabase, async (req, res) => {
  const application = await getInvestorApplication(req.clerkUser.id)
  const configured = await getWorkflowForApplicationRecord(application)
  if (!configured || !configured.workflow.persona.enabled
    || !getInvestorWorkflowReadiness(configured.workflow).ready) {
    return res.status(409).json({ message: 'A current approved workflow with an enabled identity-provider template is required before starting verification.' })
  }
  assertSupportedProviders()
  if (!application) return res.status(404).json({ message: 'Investor application not found.' })
  const applicationId = application.id
  await ensureInvestorWorkflow(applicationId, req.clerkUser.id)
  const started = await withApplicationLock(applicationId, async (client) => {
    const current = await getApplicationForWorkflow(client, req.clerkUser.id)
    if (!current) return { error: 404, message: 'Investor application not found.' }
    if (!['submitted', 'under_review', 'more_information_required', 'approved'].includes(current.status)) {
      return { error: 409, message: 'Submit your investor application before starting identity verification.' }
    }
    const workflow = await getWorkflowForApplication(client, current.id)
    if (workflow.kyc_status === 'rejected') return { error: 409, message: 'Contact the portal administrator for help with your verification case.' }
    if (workflow.kyc_status === 'approved') return { workflow }
    let caseId = workflow.kyc_case_id
    let actionUrl = null
    if (!caseId) {
      const created = await createPersonaInquiry(current.id, configured.workflow.persona.templateId)
      caseId = created.caseId
      actionUrl = created.actionUrl
      await createKycCase(client, {
        applicationId: current.id, clerkUserId: req.clerkUser.id, provider: kycProvider,
        caseId, environment: integrationEnvironment(), nextAction: 'Complete verification with the provider.',
      })
    } else {
      actionUrl = await createPersonaContinuationLink(caseId, configured.workflow.persona.templateId)
    }
    return { workflow: { ...workflow, kyc_status: 'pending', kyc_case_id: caseId, kyc_next_action: 'Complete verification with the provider.' }, actionUrl }
  })
  if (started.error) return res.status(started.error).json({ message: started.message })
  return res.json({ workflow: started.workflow, actionUrl: started.actionUrl ?? null, sandboxMode: integrationEnvironment() === 'sandbox' })
})

app.post('/api/investor/workflow/agreement/send', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('investor_applicant', 'investor'), requireDatabase, async (req, res) => {
  const applicationResult = await pool.query(
    `SELECT a.id, a.status, a.first_name, a.last_name, a.email, a.workflow_key,
       a.workflow_version, a.workflow_fund_id
     FROM investor_applications a
     WHERE a.clerk_user_id=$1 AND a.is_demo=FALSE`,
    [req.clerkUser.id],
  )
  if (!applicationResult.rowCount) return res.status(404).json({ message: 'Investor application not found.' })
  const current = applicationResult.rows[0]
  if (current.status !== 'approved') return res.status(409).json({ message: 'Your investor application must be approved before signing is available.' })
  const configured = await getWorkflowForApplicationRecord(current)
  if (!configured || !configured.workflow.subscription.enabled
    || configured.workflow.masterFundId !== Number(current.workflow_fund_id)
    || !getInvestorWorkflowReadiness(configured.workflow).ready) {
    return res.status(409).json({ message: 'A current approved subscription workflow is required before signing.' })
  }
  assertSupportedProviders()
  const userEmail = primaryEmail(req.clerkUser)
  if (!userEmail || userEmail.verification?.status !== 'verified') return res.status(403).json({ message: 'A verified primary email is required for electronic signing.' })
  const fullName = [current.first_name, current.last_name].filter(Boolean).join(' ')
  await ensureInvestorWorkflow(current.id, req.clerkUser.id)
  const result = await withApplicationLock(current.id, async (client) => {
    const workflow = await getWorkflowForApplication(client, current.id)
    if (workflow.kyc_status !== 'approved') return { error: 409, message: 'The agreement is available only after provider verification is approved.' }
    if (workflow.kyc_review_status !== 'proceed') return { error: 409, message: 'An administrator must review the provider evidence before subscription documents can be sent.' }
    if (workflow.esign_envelope_id) return { error: 409, message: 'A signing workflow has already been created for this investor account.' }
    const commitment = await getPendingInvestorCommitment(client, current.id)
    if (!commitment) return { error: 409, message: 'Submit an active-fund subscription request before sending its agreement.' }
    if (Number(commitment.master_fund_id) !== configured.workflow.masterFundId) {
      return { error: 409, message: 'The pending commitment does not match the approved application workflow fund.' }
    }
    const envelope = await createDocusignEnvelope({
      applicationId: current.id,
      email: userEmail.emailAddress,
      name: fullName,
      templateId: configured.workflow.subscription.templateId,
      templateRole: configured.workflow.subscription.templateRoleName,
      agreementVersion: configured.workflow.subscription.agreementVersion,
    })
    const updated = await saveAgreementEnvelope(client, {
      applicationId: current.id, provider: esignProvider, envelopeId: envelope.envelopeId,
      environment: integrationEnvironment(), agreementVersion: envelope.agreementVersion,
      nextAction: 'Check your email for the secure agreement from the signing provider.',
    })
    await linkInvestorCommitmentAgreement(client, {
      commitmentId: commitment.id,
      envelopeId: envelope.envelopeId,
      agreementVersion: envelope.agreementVersion,
      actor: req.clerkUser.id,
    })
    return { workflow: updated }
  })
  if (result.error) return res.status(result.error).json({ message: result.message })
  return res.status(201).json({ workflow: result.workflow, sandboxMode: integrationEnvironment() === 'sandbox' })
})

app.get('/api/compliance/workflows', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('compliance:view_assigned'), requireDatabase, async (req, res) => {
  return res.json({ workflows: await listAssignedComplianceWorkflows(req.clerkUser.id), sandboxMode: integrationEnvironment() === 'sandbox' })
})

app.post('/api/compliance/workflows/:applicationId/notes', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('compliance:review_assigned'), requireDatabase, async (req, res) => {
  const applicationId = Number(req.params.applicationId)
  const note = text(req.body?.note, 1000)
  if (!Number.isSafeInteger(applicationId) || applicationId < 1 || !note) return res.status(400).json({ message: 'Enter a note of 1,000 characters or fewer.' })
  const saved = await addWorkflowAdminNote(applicationId, req.clerkUser.id, note)
  if (!saved) return res.status(403).json({ message: 'This application is not assigned to your reviewer account.' })
  return res.status(201).json({ note: saved })
})

app.patch('/api/compliance/workflows/:applicationId/kyc-review', requireClerkConfiguration, requireAuth(), loadClerkUser, requirePermission('compliance:review_assigned'), requireDatabase, async (req, res) => {
  const applicationId = Number(req.params.applicationId)
  const decision = req.body?.decision
  const note = text(req.body?.note, 1000)
  if (!Number.isSafeInteger(applicationId) || applicationId < 1 || !['proceed', 'hold'].includes(decision) || (decision === 'hold' && !note)) {
    return res.status(400).json({ message: 'Choose proceed or hold; a hold decision requires a note.' })
  }
  const result = await reviewKycEvidence({ applicationId, decision, reviewer: req.clerkUser.id, note })
  if (result.outcome === 'not_assigned') return res.status(403).json({ message: 'This application is not assigned to your reviewer account.' })
  if (result.outcome === 'not_found') return res.status(404).json({ message: 'Investor provider workflow not found.' })
  if (result.outcome === 'case_not_ready') return res.status(409).json({ message: 'Submit the investor application and start a provider case before reviewing evidence.' })
  if (result.outcome === 'agreement_started') return res.status(409).json({ message: 'Provider evidence review is locked after subscription documents have been sent.' })
  if (result.outcome === 'provider_evidence_not_approved') return res.status(409).json({ message: 'The provider has not marked the inquiry approved; it cannot be cleared to proceed.' })
  if (result.outcome === 'unchanged') return res.status(409).json({ message: 'That provider-evidence review decision is already recorded.' })
  return res.json({ decision: result.decision })
})

app.post('/api/webhooks/persona', requireDatabase, async (req, res) => {
  if (!verifyPersonaWebhook(req.rawBody, req.get('persona-signature'))) return res.status(401).json({ message: 'Invalid Persona webhook signature.' })
  const event = parsePersonaWebhook(req.body)
  if (!event) return res.status(400).json({ message: 'Unsupported or incomplete Persona webhook event.' })
  const outcome = await processProviderWebhook('persona', event, 'kyc')
  return res.status(200).json({ received: true, duplicate: outcome.duplicate })
})

app.post('/api/webhooks/docusign', requireDatabase, async (req, res) => {
  if (!verifyDocusignWebhook(req.rawBody, req.headers)) return res.status(401).json({ message: 'Invalid DocuSign webhook signature.' })
  const event = parseDocusignWebhook(req.body)
  if (!event) return res.status(400).json({ message: 'Unsupported or incomplete DocuSign webhook event.' })
  const outcome = await processProviderWebhook('docusign', event, 'esign')
  return res.status(200).json({ received: true, duplicate: outcome.duplicate })
})

app.get('/api/investor/dashboard', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('investor_applicant', 'investor'), requireDatabase, requireApprovedInvestor, async (req, res) => {
  const nav = await getInvestorNav(req.clerkUser.id)
  const acceptedInterests = await listAcceptedInvestorInterests(req.clerkUser.id)
  const valuedFunds = nav.positions.filter((position) => position.market_value !== null).length
  const updates = nav.positions.map((position) => ({
    title: position.fund_name,
    detail: position.market_value == null ? 'Awaiting first approved NAV' : `NAV ${Number(position.nav_per_unit).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })} · value ${new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Number(position.market_value))}`,
    date: position.valuation_as_of ? new Date(position.valuation_as_of).toLocaleDateString('en-US') : 'No approved valuation',
  }))
  res.json({
    portfolioValue: nav.positions.length === 0 ? formatUsd('0') : valuedFunds === 0 ? null : formatUsd(nav.portfolioValue),
    activeFunds: nav.positions.length,
    unpricedFunds: nav.positions.length - valuedFunds,
    updates,
    valuations: nav.history,
    acceptedInterests,
    valuationAsOf: nav.positions.reduce((latest, p) => !p.valuation_as_of || (latest && new Date(latest) > new Date(p.valuation_as_of)) ? latest : p.valuation_as_of, null),
  })
})

app.get('/api/investor/nav', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('investor_applicant', 'investor'), requireDatabase, requireApprovedInvestor, async (req, res) => {
  res.json(await getInvestorNav(req.clerkUser.id))
})

app.get('/api/admin/nav/valuations', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('admin'), requireDatabase, async (_req, res) => {
  const result = await pool.query(`SELECT id, fund_name, nav_per_unit::text, valuation_as_of, source, source_data, submitted_by, status, reviewed_by, review_note, reviewed_at, created_at FROM fund_nav_valuations ORDER BY CASE WHEN status='pending' THEN 0 ELSE 1 END, valuation_as_of DESC LIMIT 100`)
  res.json({ valuations: result.rows })
})

app.post('/api/admin/nav/valuations', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('admin'), requireDatabase, async (req, res) => {
  const fundName = text(req.body?.fundName, 160)
  const source = text(req.body?.source, 160)
  const navPerUnit = parsePositiveDecimal(req.body?.navPerUnit)
  const valuationAsOf = req.body?.valuationAsOf
  if (!fundName || !source || !navPerUnit || !valuationAsOf || !Number.isFinite(Date.parse(valuationAsOf)) || Date.parse(valuationAsOf) > Date.now()) {
    return res.status(400).json({ message: 'Provide a fund, a positive NAV with at most 14 integer and 10 decimal places, a valid past valuation time, and a price source.' })
  }
  const sourceData = req.body?.sourceData ?? {}
  if (typeof sourceData !== 'object' || Array.isArray(sourceData)) {
    return res.status(400).json({ message: 'Source data must be a JSON object.' })
  }
  const valuation = await submitFundNav({ fundName, navPerUnit, valuationAsOf, source, sourceData, actor: req.clerkUser.id })
  return res.status(201).json({ valuation })
})

app.patch('/api/admin/nav/valuations/:id/review', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('admin'), requireDatabase, async (req, res) => {
  const id = Number(req.params.id)
  const status = req.body?.status
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 1000) : ''
  if (!Number.isSafeInteger(id) || id < 1 || !['approved', 'rejected'].includes(status) || (status === 'rejected' && !note)) return res.status(400).json({ message: 'Choose an existing valuation and approve it or reject it with a note.' })
  const valuation = await reviewFundNav(id, status, req.clerkUser.id, note)
  if (!valuation) return res.status(409).json({ message: 'Valuation was already reviewed or does not exist.' })
  return res.json({ valuation })
})

app.put('/api/admin/nav/positions', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('admin'), requireDatabase, async (req, res) => {
  const clerkUserId = text(req.body?.clerkUserId, 160)
  const fundName = text(req.body?.fundName, 160)
  const units = parsePositiveDecimal(req.body?.units)
  if (!clerkUserId || !fundName || !units) return res.status(400).json({ message: 'Provide the investor Clerk user ID, fund name, and a positive unit balance with at most 14 integer and 10 decimal places.' })
  const assigned = await assignFundPosition({ clerkUserId, fundName, units, actor: req.clerkUser.id })
  if (!assigned) return res.status(409).json({ message: 'Fund units can only be assigned to an approved investor.' })
  return res.json({ assigned: true })
})

app.get('/api/admin/dashboard', requireClerkConfiguration, requireAuth(), loadClerkUser, requireRole('admin'), requireDatabase, async (_req, res) => {
  const dashboard = await getAdminDashboard()
  res.json({
    totalInvestors: dashboard.total_investors,
    pendingInvestors: dashboard.pending_investors,
    approvedInvestors: dashboard.approved_investors,
    rejectedInvestors: dashboard.rejected_investors,
    totalCompanies: dashboard.total_companies,
    pendingCompanies: dashboard.pending_companies,
    approvedCompanies: dashboard.approved_companies,
    rejectedCompanies: dashboard.rejected_companies,
    publishedOfferings: dashboard.published_offerings,
    activeInterestRequests: dashboard.active_interest_requests,
    activeFunds: dashboard.active_funds,
    pendingReviews: dashboard.pending_reviews,
    recentActivity: dashboard.recent_activity,
  })
})

app.use((err, _req, res, _next) => {
  const constraintResponse = databaseConstraintResponse(err)
  if (constraintResponse) {
    console.error(`Database constraint rejected a request (${err.code}, ${err.constraint ?? 'unknown constraint'}).`)
    return res.status(constraintResponse.status).json({ message: constraintResponse.message })
  }
  const status = Number.isInteger(err?.status) ? err.status : 500
  console.error('Unhandled API error', {
    name: typeof err?.name === 'string' ? err.name : 'Error',
    code: typeof err?.code === 'string' ? err.code : undefined,
    status,
  })
  const message = status >= 400 && status < 500 ? err.message : status === 502 ? err.message : 'An unexpected server error occurred.'
  res.status(status).json({ message })
})

app.listen(port, () => {
  console.log(`API listening at http://localhost:${port}`)
})
