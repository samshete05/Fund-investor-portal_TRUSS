import { createHmac, timingSafeEqual } from 'node:crypto'

export const STAFF_ROLES = Object.freeze([
  'fund_manager',
  'fund_operations',
  'compliance_reviewer',
  'approver',
  'auditor_readonly',
])

const portalRoles = new Set([
  'investor_applicant',
  'investor',
  ...STAFF_ROLES,
  'platform_admin',
])

const rolePermissions = Object.freeze({
  investor_applicant: ['application:manage_own', 'provider:view_own'],
  investor: ['application:manage_own', 'provider:view_own', 'fund:view_own'],
  fund_manager: ['fund:manage', 'valuation:prepare', 'nav:prepare'],
  fund_operations: ['fund:read_operations', 'subscription:manage', 'capital:record', 'units:record', 'distribution:prepare', 'report:prepare', 'token:demo'],
  compliance_reviewer: ['compliance:view_assigned', 'compliance:review_assigned'],
  approver: ['application:review', 'source:approve', 'nav:approve', 'report:approve', 'subscription:approve', 'distribution:approve', 'approval:view'],
  auditor_readonly: ['audit:read'],
  platform_admin: ['staff:manage', 'compliance:assign'],
})

function equalSignature(expected, provided, encoding = 'hex') {
  try {
    const a = Buffer.from(expected, encoding)
    const b = Buffer.from(provided, encoding)
    return a.length === b.length && timingSafeEqual(a, b)
  } catch {
    return false
  }
}

export function verifyPersonaSignature(rawBody, header, secret, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!rawBody || !header || !secret) return false
  return header.split(/\s+/).filter(Boolean).some((set) => {
    const values = Object.fromEntries(set.split(',').map((item) => {
      const separator = item.indexOf('=')
      return separator > 0 ? [item.slice(0, separator), item.slice(separator + 1)] : ['', '']
    }).filter(([key, value]) => key && value))
    const timestamp = Number(values.t)
    if (!Number.isSafeInteger(timestamp) || Math.abs(nowSeconds - timestamp) > 300 || !values.v1) return false
    const expected = createHmac('sha256', secret).update(String(timestamp)).update('.').update(rawBody).digest('hex')
    return equalSignature(expected, values.v1)
  })
}

export function verifyDocusignSignature(rawBody, headers, secret) {
  if (!rawBody || !secret) return false
  const signatures = Object.entries(headers ?? {})
    .filter(([name, value]) => /^x-docusign-signature-\d+$/i.test(name) && typeof value === 'string')
    .map(([, value]) => value)
  if (!signatures.length) return false
  const expected = createHmac('sha256', secret).update(rawBody).digest('base64')
  return signatures.some((signature) => equalSignature(expected, signature, 'base64'))
}

export function kycTransitionAllowed(current, next) {
  const transitions = {
    not_started: ['pending'],
    pending: ['pending', 'needs_information', 'approved', 'rejected'],
    needs_information: ['pending', 'needs_information', 'approved', 'rejected'],
    approved: ['approved'],
    rejected: ['rejected'],
  }
  return transitions[current]?.includes(next) ?? false
}

export function agreementTransitionAllowed(current, next) {
  const transitions = {
    not_sent: ['sent'],
    sent: ['sent', 'viewed', 'signed', 'declined'],
    viewed: ['viewed', 'signed', 'declined'],
    signed: ['signed'],
    declined: ['declined'],
  }
  return transitions[current]?.includes(next) ?? false
}

export function isAdminRole(role) {
  return role === 'platform_admin'
}

export function hasRequiredRole(actualRole, ...requiredRoles) {
  return requiredRoles.includes(actualRole)
}

export function canDecideCompanyRequests(role) {
  return role === 'company_reviewer'
}

export function resolvePortalRole(privateRole) {
  return portalRoles.has(privateRole) ? privateRole : null
}

export function hasPermission(role, permission) {
  return rolePermissions[role]?.includes(permission) ?? false
}

export function isStaffRole(role) {
  return STAFF_ROLES.includes(role)
}

export function isPlatformAdmin(role) {
  return role === 'platform_admin'
}

export async function claimEventOnce(claim) {
  return Boolean(await claim())
}
