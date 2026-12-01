import { useAuth } from '@clerk/react'
import { useCallback, useEffect, useState } from 'react'
import { FiAlertCircle, FiArrowRight, FiHome, FiRefreshCw, FiShield } from 'react-icons/fi'
import '../dashboard.css'
import AdminApplicationReview from './AdminApplicationReview'
import AdminProviderWorkflows from './AdminProviderWorkflows'
import ApprovalWorkspace from './ApprovalWorkspace'
import AuditorWorkspace from './AuditorWorkspace'
import FundWorkspace from './FundWorkspace'
import InvestorApplicationForm from './InvestorApplicationForm'
import InvestorApplicationStatus from './InvestorApplicationStatus'
import InvestorProviderWorkflow from './InvestorProviderWorkflow'
import StaffAdministration from './StaffAdministration'

type PortalRole = 'investor_applicant' | 'investor' | 'fund_manager' | 'fund_operations' | 'compliance_reviewer' | 'approver' | 'auditor_readonly' | 'platform_admin'
const portalRoles: PortalRole[] = ['investor_applicant', 'investor', 'fund_manager', 'fund_operations', 'compliance_reviewer', 'approver', 'auditor_readonly', 'platform_admin']
const apiUrl = import.meta.env.VITE_API_URL ?? 'http://localhost:3000'

export default function PortalDashboard() {
  const { getToken } = useAuth()
  const [role, setRole] = useState<PortalRole | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [reloadKey, setReloadKey] = useState(0)

  const loadDashboard = useCallback(async () => {
    try {
      const token = await getToken()
      const headers = { Authorization: `Bearer ${token}` }
      const profileResponse = await fetch(`${apiUrl}/api/me`, { headers })
      const profile: { role?: PortalRole | null; roleMigrationRequired?: boolean; message?: string } = await profileResponse.json()
      if (!profileResponse.ok || !profile.role || !portalRoles.includes(profile.role)) {
        throw new Error(profile.roleMigrationRequired
          ? 'Your previous staff role has been retired. Ask a platform administrator to assign a least-privilege workspace role.'
          : profile.message ?? 'We could not confirm your account role.')
      }
      setRole(profile.role)
      setError('')
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to connect to the portal API.')
    } finally {
      setLoading(false)
    }
  }, [getToken])

  useEffect(() => {
    void Promise.resolve().then(loadDashboard)
  }, [loadDashboard, reloadKey])

  useEffect(() => {
    const timer = window.setInterval(() => setReloadKey((key) => key + 1), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  function refreshDashboard() {
    setError('')
    setLoading(true)
    setReloadKey((key) => key + 1)
  }

  if (loading) return <div className="dashboard-layout" role="status" aria-label="Loading dashboard">
    <aside className="dashboard-sidebar"><div className="sidebar-label">WORKSPACE</div><div className="sidebar-link is-active"><FiHome /> Overview</div><div className="sidebar-security"><FiShield /><span><strong>Secure portal</strong><small>Your account is protected</small></span></div></aside>
    <main className="dashboard-main"><div className="dashboard-toolbar"><span className="toolbar-kicker">ACCOUNT OVERVIEW</span><span className="loading-pill">Loading…</span></div><div className="dashboard-title-block"><div className="skeleton skeleton-kicker"/><div className="skeleton skeleton-title"/><div className="skeleton skeleton-description"/></div><div className="skeleton skeleton-table"/></main>
  </div>

  if (error || !role) return <div className="dashboard-layout">
    <aside className="dashboard-sidebar"><div className="sidebar-label">WORKSPACE</div><div className="sidebar-link is-active"><FiHome /> Overview</div><div className="sidebar-security"><FiShield /><span><strong>Secure portal</strong><small>Your account is protected</small></span></div></aside>
    <main className="dashboard-main"><div className="dashboard-toolbar"><span className="toolbar-kicker">ACCOUNT OVERVIEW</span></div><section className="state-card error-state" role="alert"><span className="state-icon error-icon"><FiAlertCircle /></span><p className="state-eyebrow">SOMETHING WENT WRONG</p><h1>We couldn’t load your dashboard</h1><p className="state-description">{error || 'Your dashboard is not available right now.'}</p><button className="action-button" onClick={refreshDashboard}><FiRefreshCw /> Try again</button><p className="state-help">If the issue continues, check that the API is running and your Clerk keys are configured.</p></section></main>
  </div>

  const workspaceLabels: Record<PortalRole, string> = {
    investor_applicant: 'Investor applicant',
    investor: 'Investor',
    fund_manager: 'Fund manager',
    fund_operations: 'Fund operations',
    compliance_reviewer: 'Compliance reviewer',
    approver: 'Approver',
    auditor_readonly: 'Read-only auditor',
    platform_admin: 'Platform administrator',
  }
  return <div className="dashboard-layout">
    <aside className="dashboard-sidebar">
      <div className="sidebar-label">WORKSPACE</div>
      <div className="sidebar-link is-active"><FiHome /> Overview</div>
      <div className="sidebar-role"><span className="role-avatar"><FiShield /></span><span><small>Signed in as</small><strong>{workspaceLabels[role]}</strong></span></div>
      <div className="sidebar-security"><FiShield /><span><strong>Secure portal</strong><small>Your access is checked by the server</small></span></div>
    </aside>
    <main className="dashboard-main">
      <div className="dashboard-toolbar"><div className="breadcrumb"><span>Workspace</span><FiArrowRight /><strong>Fund operations</strong></div><button className="action-button secondary-action" onClick={refreshDashboard}><FiRefreshCw /> Refresh</button></div>
      <div className="dashboard-title-block"><div><span className="dashboard-eyebrow">GLOBAL IMPACT FUND PORTAL</span><span className="role-chip">{workspaceLabels[role]}</span></div><h1>{workspaceLabels[role]} workspace</h1><p>{role === 'investor' || role === 'investor_applicant' ? 'Manage your onboarding steps and view your own approved fund information.' : 'Access is limited to the responsibilities assigned to your account.'}</p></div>
      {(role === 'investor' || role === 'investor_applicant') ? <>
        <InvestorApplicationForm />
        <InvestorApplicationStatus />
        <InvestorProviderWorkflow />
        <FundWorkspace role="investor" />
      </> : null}
      {role === 'fund_manager' && <FundWorkspace role="fund_manager" />}
      {role === 'fund_operations' && <FundWorkspace role="fund_operations" />}
      {role === 'compliance_reviewer' && <AdminProviderWorkflows />}
      {role === 'approver' && <><AdminApplicationReview /><ApprovalWorkspace /></>}
      {role === 'auditor_readonly' && <AuditorWorkspace />}
      {role === 'platform_admin' && <StaffAdministration />}
    </main>
  </div>
}
