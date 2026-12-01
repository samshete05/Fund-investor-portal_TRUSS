import { Show } from '@clerk/react'
import PortalDashboard from './components/Dashboard'
import HomeGuide from './components/HomeGuide'
import PlatformStats from './components/PlatformStats'
import SiteFooter from './components/SiteFooter'
import SiteHeader from './components/SiteHeader'
import { useState } from 'react'
import { FiShield } from 'react-icons/fi'
import './dashboard.css'
import AuthModal, { type AuthMode } from './components/AuthModal'

function App() {
  const [authMode, setAuthMode] = useState<AuthMode | null>('sign-up')

  return <main className="page-shell">
    <SiteHeader onSignIn={() => setAuthMode('sign-in')} onSignUp={() => setAuthMode('sign-up')} />
    <Show when="signed-out"><section className="hero-card mt-8 md:mt-10"><div className="hero-copy"><span className="eyebrow">GLOBAL IMPACT FUND · INVESTOR PORTAL</span><h1>A clearer view<br /><span>of your fund interest.</span></h1><p>Secure investor onboarding, manager-controlled fund-of-funds information, approved NAV reporting, and subscription workflow tracking.</p><button className="primary-button" onClick={() => setAuthMode('sign-up')}>Start investor onboarding <span aria-hidden="true">→</span></button><div className="trust-note"><span className="lock-icon"><FiShield /></span> Private access for authorized investors</div></div>
      <div className="visual-panel"><div className="visual-topline"><span>INVESTOR PORTAL PREVIEW</span><span className="live-dot">● SECURE</span></div><div className="visual-balance-label">Approved NAV</div><div className="visual-balance">Shown after review</div><div className="visual-growth"><span>↗</span> Source-linked <small>fund reporting</small></div><div className="chart-area"><div className="chart-grid"><i /><i /><i /><i /></div><div className="grid h-full place-items-center text-center"><div><FiShield className="mx-auto text-3xl text-[#a5c7ba]" /><p className="mt-3 text-xs font-medium text-[#d3e2d9]">Manager-selected underlying funds</p><p className="mt-1 text-[10px] text-[#99b2a5]">No sample performance or holdings shown</p></div></div></div><div className="fund-row"><div className="fund-icon">F</div><div><strong>Fund interest &amp; units</strong><small>Visible to the authorized investor</small></div><span className="fund-return">Private</span></div><div className="floating-note"><span className="note-icon"><FiShield /></span><span><strong>Audit-friendly records</strong><small>Source and date tracked</small></span><span className="note-dot"/></div></div>
    </section><HomeGuide/><PlatformStats/></Show>
    <Show when="signed-in"><PortalDashboard /></Show>
    <SiteFooter />
    <Show when="signed-out">{authMode && <AuthModal initialMode={authMode} onClose={() => setAuthMode(null)} />}</Show>
  </main>
}

export default App
