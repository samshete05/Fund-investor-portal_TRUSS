import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import {
  agreementTransitionAllowed, canDecideCompanyRequests, claimEventOnce, hasRequiredRole,
  hasPermission, isAdminRole, kycTransitionAllowed, resolvePortalRole,
  verifyDocusignSignature, verifyPersonaSignature,
} from '../src/integrations/security.js'

const rawBody = Buffer.from('{"event":"test"}')

test('platform administration is separate from fund and approval permissions', () => {
  assert.equal(isAdminRole('platform_admin'), true)
  for (const role of ['investor', 'approver', 'admin', undefined, null, 'platform_admin ']) assert.equal(isAdminRole(role), false)
  assert.equal(hasPermission('platform_admin', 'staff:manage'), true)
  assert.equal(hasPermission('platform_admin', 'nav:approve'), false)
  assert.equal(hasPermission('fund_manager', 'nav:prepare'), true)
  assert.equal(hasPermission('fund_manager', 'nav:approve'), false)
  assert.equal(hasPermission('fund_operations', 'units:record'), true)
  assert.equal(hasPermission('fund_operations', 'distribution:approve'), false)
  assert.equal(hasPermission('fund_operations', 'token:demo'), true)
  assert.equal(hasPermission('investor', 'token:demo'), false)
  assert.equal(hasPermission('approver', 'token:demo'), false)
  assert.equal(hasPermission('approver', 'distribution:approve'), true)
  assert.equal(hasPermission('compliance_reviewer', 'compliance:review_assigned'), true)
  assert.equal(hasPermission('approver', 'application:review'), true)
  assert.equal(hasPermission('auditor_readonly', 'audit:read'), true)
  assert.equal(hasPermission('auditor_readonly', 'fund:manage'), false)
})

test('role resolution trusts only explicitly assigned private metadata roles', () => {
  assert.equal(resolvePortalRole('admin'), null)
  assert.equal(resolvePortalRole('platform_admin'), 'platform_admin')
  assert.equal(resolvePortalRole('fund_manager'), 'fund_manager')
  assert.equal(resolvePortalRole('compliance_reviewer'), 'compliance_reviewer')
  assert.equal(resolvePortalRole('investor'), 'investor')
  assert.equal(resolvePortalRole('investor_applicant'), 'investor_applicant')
  assert.equal(resolvePortalRole('seller_applicant'), null)
  assert.equal(resolvePortalRole('company_reviewer'), null)
  assert.equal(resolvePortalRole(null), null)
  assert.equal(resolvePortalRole(undefined), null)
  assert.equal(resolvePortalRole('unsupported'), null)
  assert.equal(resolvePortalRole('admin '), null)
  assert.equal(resolvePortalRole(undefined, 'invest'), null)
  assert.equal(resolvePortalRole(undefined, 'sell'), null)
})

test('authorization denies mismatched and retired roles', () => {
  assert.equal(hasRequiredRole('platform_admin', 'platform_admin'), true)
  assert.equal(hasRequiredRole('investor', 'platform_admin'), false)
  assert.equal(hasRequiredRole(undefined, 'investor'), false)
  assert.equal(hasRequiredRole('investor_applicant', 'investor', 'investor_applicant'), true)
  assert.equal(hasRequiredRole('investor_applicant', 'admin'), false)
  assert.equal(canDecideCompanyRequests('seller'), false)
  assert.equal(canDecideCompanyRequests('seller_applicant'), false)
  assert.equal(canDecideCompanyRequests('company_reviewer'), true)
  assert.equal(canDecideCompanyRequests('investor'), false)
  assert.equal(canDecideCompanyRequests('admin'), false)
  assert.equal(canDecideCompanyRequests(undefined), false)
})

test('Persona webhook signature validates raw body, timestamp, and rotated signatures', () => {
  const secret = 'persona-test-secret'
  const now = 1_800_000_000
  const old = createHmac('sha256', 'old-secret').update(`${now}.`).update(rawBody).digest('hex')
  const current = createHmac('sha256', secret).update(`${now}.`).update(rawBody).digest('hex')
  const header = `t=${now},v1=${old} t=${now},v1=${current}`
  assert.equal(verifyPersonaSignature(rawBody, header, secret, now), true)
  assert.equal(verifyPersonaSignature(Buffer.from('tampered'), header, secret, now), false)
  assert.equal(verifyPersonaSignature(rawBody, header, secret, now + 301), false)
  assert.equal(verifyPersonaSignature(rawBody, header, undefined, now), false)
})

test('DocuSign Connect signature validates base64 HMAC and supports signature rotation headers', () => {
  const secret = 'docusign-test-secret'
  const signature = createHmac('sha256', secret).update(rawBody).digest('base64')
  assert.equal(verifyDocusignSignature(rawBody, { 'x-docusign-signature-1': signature }, secret), true)
  assert.equal(verifyDocusignSignature(rawBody, { 'X-DocuSign-Signature-2': signature }, secret), true)
  assert.equal(verifyDocusignSignature(Buffer.from('tampered'), { 'x-docusign-signature-1': signature }, secret), false)
  assert.equal(verifyDocusignSignature(rawBody, {}, secret), false)
})

test('webhook retry claim reports duplicate events without claiming them twice', async () => {
  const received = new Set()
  const claim = () => {
    if (received.has('persona:event-1')) return false
    received.add('persona:event-1')
    return true
  }
  assert.equal(await claimEventOnce(claim), true)
  assert.equal(await claimEventOnce(claim), false)
  assert.equal(received.size, 1)
})

test('provider state transitions allow expected progress and reject frontend-like jumps', () => {
  assert.equal(kycTransitionAllowed('not_started', 'pending'), true)
  assert.equal(kycTransitionAllowed('not_started', 'approved'), false)
  assert.equal(kycTransitionAllowed('pending', 'needs_information'), true)
  assert.equal(kycTransitionAllowed('approved', 'rejected'), false)
  assert.equal(agreementTransitionAllowed('not_sent', 'sent'), true)
  assert.equal(agreementTransitionAllowed('not_sent', 'signed'), false)
  assert.equal(agreementTransitionAllowed('viewed', 'signed'), true)
  assert.equal(agreementTransitionAllowed('signed', 'declined'), false)
})
