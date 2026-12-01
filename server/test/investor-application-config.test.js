import assert from 'node:assert/strict'
import test from 'node:test'
import {
  getInvestorWorkflowReadiness,
  parseInvestorApplicationWorkflows,
  resolveApplicantEntryWorkflow,
  validateInvestorApplicationData,
} from '../src/investor-application-config.js'

const testOnlyWorkflow = {
  key: 'automated-test-workflow',
  version: 'test-version-1',
  title: 'Automated test workflow',
  applicationEntry: true,
  jurisdictionCode: 'TEST',
  jurisdictionLabel: 'Test only',
  masterFundId: 1,
  approvalReference: 'test-only-reference',
  submissionEnabled: true,
  investorTypes: ['individual'],
  sections: {
    individual: [{
      id: 'identity-section',
      title: 'Test-only section',
      fields: [{
        id: 'test-answer',
        label: 'Test-only answer',
        type: 'text',
        required: true,
        sensitive: true,
        reason: 'Automated validation test only.',
      }],
    }],
    organization: [],
    eligibility: [],
  },
  disclosures: [{
    id: 'test-document',
    title: 'Automated test disclosure',
    version: 'test-version-1',
    href: 'https://example.test/disclosure',
    required: true,
  }],
  persona: { enabled: false },
  subscription: { enabled: false },
}

test('no workflow is configured unless the server supplies approved configuration', () => {
  assert.deepEqual(parseInvestorApplicationWorkflows(''), [])
})

test('only one server-designated entry workflow can be resolved for applicants', () => {
  const [workflow] = parseInvestorApplicationWorkflows(JSON.stringify([testOnlyWorkflow]))
  assert.equal(resolveApplicantEntryWorkflow([workflow]), workflow)
  assert.equal(resolveApplicantEntryWorkflow([workflow, workflow]), null)
  assert.equal(resolveApplicantEntryWorkflow([]), null)
})

test('configured workflows validate required answers and exact disclosure acknowledgements', () => {
  const [workflow] = parseInvestorApplicationWorkflows(JSON.stringify([testOnlyWorkflow]))
  assert.deepEqual(getInvestorWorkflowReadiness(workflow), { ready: true, reasons: [] })
  assert.ok(validateInvestorApplicationData(workflow, 'individual', {}, [], true).length > 0)
  assert.deepEqual(
    validateInvestorApplicationData(workflow, 'individual', { 'test-answer': 'test value' }, ['test-document'], true),
    [],
  )
  assert.ok(validateInvestorApplicationData(
    workflow,
    'individual',
    { 'test-answer': 'test value', unexpected: 'not configured' },
    ['test-document'],
  ).length > 0)
})

test('workflow configuration rejects unsupported file fields and sensitive fields without a reason', () => {
  const fileWorkflow = structuredClone(testOnlyWorkflow)
  fileWorkflow.sections.individual[0].fields[0].type = 'file'
  assert.throws(() => parseInvestorApplicationWorkflows(JSON.stringify([fileWorkflow])), /unsupported field type/)

  const unexplainedSensitiveField = structuredClone(testOnlyWorkflow)
  delete unexplainedSensitiveField.sections.individual[0].fields[0].reason
  assert.throws(() => parseInvestorApplicationWorkflows(JSON.stringify([unexplainedSensitiveField])), /requires a reason/)
})

test('workflow submission readiness requires an approved reference, submission flag, and documents', () => {
  const incomplete = structuredClone(testOnlyWorkflow)
  incomplete.approvalReference = ''
  incomplete.submissionEnabled = false
  incomplete.disclosures = []
  const [workflow] = parseInvestorApplicationWorkflows(JSON.stringify([incomplete]))
  const readiness = getInvestorWorkflowReadiness(workflow)
  assert.equal(readiness.ready, false)
  assert.equal(readiness.reasons.length, 3)
})
