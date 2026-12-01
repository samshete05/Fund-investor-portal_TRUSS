const FIELD_TYPES = new Set(['text', 'textarea', 'select', 'date', 'checkbox'])
const INVESTOR_TYPES = new Set(['individual', 'organization'])

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function requiredText(value, label, maxLength = 200) {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > maxLength) {
    throw new Error(`Investor application workflow has an invalid ${label}.`)
  }
  return value.trim()
}

function parseField(field, workflowKey) {
  if (!isRecord(field)) throw new Error(`Workflow ${workflowKey} contains an invalid field.`)
  const id = requiredText(field.id, 'field id', 80)
  if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(id)) throw new Error(`Workflow ${workflowKey} contains an invalid field id.`)
  const type = requiredText(field.type, 'field type', 20)
  if (!FIELD_TYPES.has(type)) throw new Error(`Workflow ${workflowKey} uses an unsupported field type.`)
  const parsed = {
    id,
    label: requiredText(field.label, 'field label', 160),
    type,
    required: field.required === true,
    helpText: typeof field.helpText === 'string' ? field.helpText.slice(0, 500) : '',
    reason: typeof field.reason === 'string' ? field.reason.slice(0, 500) : '',
    sensitive: field.sensitive === true,
    maxLength: Number.isSafeInteger(field.maxLength) && field.maxLength > 0 && field.maxLength <= 5000
      ? field.maxLength
      : 1000,
  }
  if (parsed.sensitive && !parsed.reason.trim()) {
    throw new Error(`Sensitive field ${id} in workflow ${workflowKey} requires a reason.`)
  }
  if (type === 'select') {
    if (!Array.isArray(field.options) || field.options.length === 0) {
      throw new Error(`Select field ${id} in workflow ${workflowKey} requires options.`)
    }
    parsed.options = field.options.map((option) => ({
      value: requiredText(option?.value, 'option value', 100),
      label: requiredText(option?.label, 'option label', 160),
    }))
    if (new Set(parsed.options.map(({ value }) => value)).size !== parsed.options.length) {
      throw new Error(`Select field ${id} in workflow ${workflowKey} has duplicate option values.`)
    }
  }
  return parsed
}

function parseSection(section, workflowKey, knownIds) {
  if (!Array.isArray(section)) throw new Error(`Workflow ${workflowKey} sections must be arrays.`)
  return section.map((item) => {
    if (!isRecord(item) || !Array.isArray(item.fields)) {
      throw new Error(`Workflow ${workflowKey} contains an invalid section.`)
    }
    const id = requiredText(item.id, 'section id', 80)
    const fields = item.fields.map((field) => parseField(field, workflowKey))
    for (const field of fields) {
      if (knownIds.has(field.id)) throw new Error(`Workflow ${workflowKey} contains duplicate field ids.`)
      knownIds.add(field.id)
    }
    return {
      id,
      title: requiredText(item.title, 'section title', 160),
      fields,
    }
  })
}

export function parseInvestorApplicationWorkflows(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return []
  let definitions
  try {
    definitions = JSON.parse(raw)
  } catch {
    throw new Error('INVESTOR_APPLICATION_WORKFLOWS_JSON must contain valid JSON.')
  }
  if (!Array.isArray(definitions)) {
    throw new Error('INVESTOR_APPLICATION_WORKFLOWS_JSON must be a JSON array.')
  }

  const keys = new Set()
  return definitions.map((definition) => {
    if (!isRecord(definition)) throw new Error('Investor application workflows must be objects.')
    const key = requiredText(definition.key, 'workflow key', 80)
    if (!/^[a-zA-Z0-9_-]+$/.test(key) || keys.has(key)) {
      throw new Error('Investor application workflow keys must be unique identifiers.')
    }
    keys.add(key)
    if (!Number.isSafeInteger(definition.masterFundId) || definition.masterFundId < 1) {
      throw new Error(`Workflow ${key} requires a valid configured master fund id.`)
    }
    if (!Array.isArray(definition.investorTypes) || definition.investorTypes.length === 0
      || definition.investorTypes.some((type) => !INVESTOR_TYPES.has(type))) {
      throw new Error(`Workflow ${key} must configure individual and/or organization applications.`)
    }
    const knownIds = new Set()
    if (!isRecord(definition.sections)) throw new Error(`Workflow ${key} requires configured sections.`)
    const individualSections = parseSection(definition.sections.individual ?? [], key, knownIds)
    const organizationSections = parseSection(definition.sections.organization ?? [], key, knownIds)
    const eligibilitySections = parseSection(definition.sections.eligibility ?? [], key, knownIds)
    if (definition.investorTypes.includes('individual') && !Array.isArray(definition.sections.individual)) {
      throw new Error(`Workflow ${key} requires individual sections.`)
    }
    if (definition.investorTypes.includes('organization') && !Array.isArray(definition.sections.organization)) {
      throw new Error(`Workflow ${key} requires organization sections.`)
    }
    if (!Array.isArray(definition.sections.eligibility)) {
      throw new Error(`Workflow ${key} requires eligibility sections, which may be empty.`)
    }
    if (!Array.isArray(definition.disclosures)) {
      throw new Error(`Workflow ${key} requires a disclosures array, which may be empty while draft-only.`)
    }
    const disclosures = definition.disclosures.map((document) => {
      if (!isRecord(document)) throw new Error(`Workflow ${key} contains an invalid disclosure.`)
      const href = requiredText(document.href, 'disclosure URL', 2000)
      let url
      try {
        url = new URL(href)
      } catch {
        throw new Error(`Workflow ${key} contains an invalid disclosure URL.`)
      }
      if (url.protocol !== 'https:') throw new Error(`Workflow ${key} disclosure URLs must use HTTPS.`)
      return {
        id: requiredText(document.id, 'disclosure id', 80),
        title: requiredText(document.title, 'disclosure title', 200),
        version: requiredText(document.version, 'disclosure version', 100),
        href: url.toString(),
        required: document.required !== false,
      }
    })
    if (new Set(disclosures.map(({ id }) => id)).size !== disclosures.length) {
      throw new Error(`Workflow ${key} contains duplicate disclosure ids.`)
    }
    const persona = isRecord(definition.persona) ? definition.persona : {}
    const subscription = isRecord(definition.subscription) ? definition.subscription : {}
    if (persona.enabled === true && !requiredText(persona.templateId, 'Persona template id', 200)) {
      throw new Error(`Workflow ${key} requires an approved Persona template id.`)
    }
    if (subscription.enabled === true) {
      requiredText(subscription.templateId, 'DocuSign template id', 200)
      requiredText(subscription.templateRoleName, 'DocuSign template role name', 100)
      requiredText(subscription.agreementVersion, 'subscription agreement version', 100)
    }
    return {
      key,
      version: requiredText(definition.version, 'workflow version', 100),
      title: requiredText(definition.title, 'workflow title', 200),
      applicationEntry: definition.applicationEntry === true,
      jurisdictionCode: requiredText(definition.jurisdictionCode, 'jurisdiction code', 40),
      jurisdictionLabel: requiredText(definition.jurisdictionLabel, 'jurisdiction label', 120),
      masterFundId: definition.masterFundId,
      approvalReference: typeof definition.approvalReference === 'string' ? definition.approvalReference.trim() : '',
      submissionEnabled: definition.submissionEnabled === true,
      investorTypes: [...new Set(definition.investorTypes)],
      sections: { individual: individualSections, organization: organizationSections, eligibility: eligibilitySections },
      disclosures,
      persona: { enabled: persona.enabled === true, templateId: persona.templateId ?? null },
      subscription: {
        enabled: subscription.enabled === true,
        templateId: subscription.templateId ?? null,
        templateRoleName: subscription.templateRoleName ?? null,
        agreementVersion: subscription.agreementVersion ?? null,
      },
    }
  })
}

export const investorApplicationWorkflows = parseInvestorApplicationWorkflows(
  process.env.INVESTOR_APPLICATION_WORKFLOWS_JSON,
)

export function findInvestorApplicationWorkflow(key) {
  return investorApplicationWorkflows.find((workflow) => workflow.key === key) ?? null
}

export function getApplicantEntryWorkflow() {
  return resolveApplicantEntryWorkflow(investorApplicationWorkflows)
}

export function resolveApplicantEntryWorkflow(workflows) {
  const entryWorkflows = workflows.filter((workflow) => workflow.applicationEntry)
  return entryWorkflows.length === 1 ? entryWorkflows[0] : null
}

export function applicationSectionsFor(workflow, investorType) {
  if (!workflow || !INVESTOR_TYPES.has(investorType) || !workflow.investorTypes.includes(investorType)) return []
  return [...workflow.sections[investorType], ...workflow.sections.eligibility]
}

function validFieldValue(field, value) {
  if (field.type === 'checkbox') return typeof value === 'boolean'
  if (typeof value !== 'string' || value.length > field.maxLength) return false
  if (field.type === 'select') return field.options.some((option) => option.value === value)
  if (field.type === 'date' && value !== '') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
    const date = new Date(`${value}T00:00:00.000Z`)
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  }
  return true
}

export function validateInvestorApplicationData(workflow, investorType, answers, acknowledgedDocumentIds, requireComplete = false) {
  const errors = []
  if (!workflow) return ['An approved investor application workflow is not configured.']
  if (!workflow.investorTypes.includes(investorType)) errors.push('Select an investor type supported by this workflow.')
  if (!isRecord(answers)) return ['Application answers must be an object.']
  const sections = applicationSectionsFor(workflow, investorType)
  const fields = sections.flatMap((section) => section.fields)
  const allowedIds = new Set(fields.map(({ id }) => id))
  for (const key of Object.keys(answers)) {
    if (!allowedIds.has(key)) errors.push('The application contains fields that are not part of the selected workflow.')
  }
  for (const field of fields) {
    const value = answers[field.id]
    const empty = value === undefined || value === null || (typeof value === 'string' && value.trim() === '')
    if (empty || (field.type === 'checkbox' && value === false && field.required && requireComplete)) {
      if (requireComplete && field.required) errors.push(`${field.label} is required.`)
      continue
    }
    if (!validFieldValue(field, value)) errors.push(`${field.label} has an invalid value.`)
  }
  if (!Array.isArray(acknowledgedDocumentIds)
    || acknowledgedDocumentIds.some((id) => typeof id !== 'string' || !workflow.disclosures.some((document) => document.id === id))) {
    errors.push('The application contains an invalid disclosure acknowledgement.')
  } else if (requireComplete) {
    for (const document of workflow.disclosures) {
      if (document.required && !acknowledgedDocumentIds.includes(document.id)) {
        errors.push(`Review and acknowledge ${document.title} (${document.version}) before submitting.`)
      }
    }
  }
  if (requireComplete) {
    if (!workflow.submissionEnabled) errors.push('Submission is disabled for this workflow until it is approved and configured.')
    if (!workflow.approvalReference) errors.push('An approved policy reference is required before applications can be submitted.')
    if (workflow.disclosures.length === 0) errors.push('Approved disclosure documents must be configured before submission.')
  }
  return [...new Set(errors)]
}

export function getInvestorWorkflowReadiness(workflow) {
  const reasons = []
  if (!workflow.submissionEnabled) reasons.push('Application submission is not enabled.')
  if (!workflow.approvalReference) reasons.push('Approved workflow reference is missing.')
  if (workflow.disclosures.length === 0) reasons.push('Disclosure documents are not configured.')
  if (workflow.disclosures.some((document) => !document.href)) reasons.push('A disclosure document is unavailable.')
  return { ready: reasons.length === 0, reasons }
}
