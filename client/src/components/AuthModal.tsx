import { useAuth, useSignIn, useSignUp } from '@clerk/react'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { FiArrowLeft, FiLock, FiMail, FiShield, FiUser, FiX } from 'react-icons/fi'
import { withGenericSignInError } from '../authentication'
import './auth.css'

export type AuthMode = 'sign-in' | 'sign-up'
type SignupDetails = { firstName: string; lastName: string; email: string; password: string }
type VerificationFlow = 'signup' | 'mfa' | null
const initialDetails: SignupDetails = { firstName: '', lastName: '', email: '', password: '' }
const apiUrl = import.meta.env.VITE_API_URL ?? 'http://localhost:3000'

function clerkErrorMessage(error: { message?: string } | null | undefined) {
  return error?.message || 'We could not complete that request. Please try again.'
}

export default function AuthModal({ initialMode, onClose }: { initialMode: AuthMode; onClose: () => void }) {
  const { getToken } = useAuth()
  const { signUp } = useSignUp()
  const { signIn } = useSignIn()
  const [mode, setMode] = useState<AuthMode>(initialMode)
  const [details, setDetails] = useState(initialDetails)
  const [loginEmail, setLoginEmail] = useState('')
  const [loginPassword, setLoginPassword] = useState('')
  const [code, setCode] = useState('')
  const [verificationFlow, setVerificationFlow] = useState<VerificationFlow>(null)
  const [signupFinalized, setSignupFinalized] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  function switchMode(nextMode: AuthMode) {
    setMode(nextMode)
    setVerificationFlow(null)
    setError('')
    setCode('')
    setSignupFinalized(false)
  }

  async function handleSignup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!signUp) return
    setError('')
    setBusy(true)
    try {
      const result = await signUp.password({
        emailAddress: details.email.trim(),
        password: details.password,
        firstName: details.firstName.trim(),
        lastName: details.lastName.trim(),
      })
      if (result.error) throw new Error(clerkErrorMessage(result.error))
      const verification = await signUp.verifications.sendEmailCode()
      if (verification.error) throw new Error(clerkErrorMessage(verification.error))
      setVerificationFlow('signup')
    } catch (signupError) {
      setError(signupError instanceof Error ? signupError.message : 'Unable to start signup. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  async function handleSignin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!signIn) return
    setError('')
    setBusy(true)
    try {
      const signInError = await withGenericSignInError(async () => {
        const result = await signIn.password({ emailAddress: loginEmail.trim(), password: loginPassword })
        if (result.error) throw new Error(clerkErrorMessage(result.error))
        if (signIn.status === 'complete') {
          const final = await signIn.finalize()
          if (final.error) throw new Error(clerkErrorMessage(final.error))
          onClose()
        } else if (signIn.status === 'needs_second_factor' || signIn.status === 'needs_client_trust') {
          const factor = signIn.supportedSecondFactors.find((item) => item.strategy === 'email_code')
          if (!factor) throw new Error('This account needs another verification method. Contact your portal administrator.')
          const sent = await signIn.mfa.sendEmailCode()
          if (sent.error) throw new Error(clerkErrorMessage(sent.error))
          setVerificationFlow('mfa')
        } else {
          throw new Error('Your account needs an additional sign-in step. Contact your portal administrator.')
        }
      })
      if (signInError) setError(signInError)
    } catch {
      setError('We could not complete that request. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  async function handleVerify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!signUp || !signIn || !verificationFlow) return
    setError('')
    setBusy(true)
    try {
      if (verificationFlow === 'signup') {
        if (!signupFinalized) {
          const result = await signUp.verifications.verifyEmailCode({ code: code.trim() })
          if (result.error) throw new Error(clerkErrorMessage(result.error))
          if (signUp.status !== 'complete') {
            throw new Error('Email verified, but Clerk requires more account information. Check required fields in your Clerk Dashboard.')
          }
          const final = await signUp.finalize()
          if (final.error) throw new Error(clerkErrorMessage(final.error))
          setSignupFinalized(true)
        }
        const token = await getToken()
        const response = await fetch(`${apiUrl}/api/portal/registration/complete`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        })
        const body: { message?: string } = await response.json()
        if (!response.ok) throw new Error(body.message ?? 'Your portal account could not be registered.')
      } else {
        const result = await signIn.mfa.verifyEmailCode({ code: code.trim() })
        if (result.error) throw new Error(clerkErrorMessage(result.error))
        if (signIn.status !== 'complete') throw new Error('Verification is not complete yet. Check the code and try again.')
        const final = await signIn.finalize()
        if (final.error) throw new Error(clerkErrorMessage(final.error))
      }
      onClose()
    } catch (verifyError) {
      setError(verifyError instanceof Error ? verifyError.message : 'Unable to verify your email.')
    } finally {
      setBusy(false)
    }
  }

  async function resendCode() {
    if (!signUp || !signIn || !verificationFlow) return
    setBusy(true)
    setError('')
    try {
      const result = verificationFlow === 'signup'
        ? await signUp.verifications.sendEmailCode()
        : await signIn.mfa.sendEmailCode()
      if (result.error) throw new Error(clerkErrorMessage(result.error))
    } catch (resendError) {
      setError(resendError instanceof Error ? resendError.message : 'Unable to resend the code.')
    } finally {
      setBusy(false)
    }
  }

  return <div className="auth-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose() }}>
    <section className="auth-dialog" role="dialog" aria-modal="true" aria-labelledby="auth-title">
      <button className="auth-close" type="button" onClick={onClose} aria-label="Close dialog" disabled={busy}><FiX /></button>
      <div className="auth-brand-mark"><FiShield /></div>
      {verificationFlow ? <div className="auth-content">
        <span className="auth-kicker">{signupFinalized ? 'ACCOUNT SETUP' : 'EMAIL VERIFICATION'}</span>
        <h1 id="auth-title">{signupFinalized ? 'Finish account setup' : 'Check your inbox'}</h1>
        <p className="auth-intro">{signupFinalized
          ? 'Your email is verified. Complete account setup now; your investor application is a separate step in the portal.'
          : <>We sent a verification code to <strong>{verificationFlow === 'signup' ? details.email : loginEmail}</strong>.</>}</p>
        <form className="auth-form" onSubmit={handleVerify}>
          {!signupFinalized && <label className="auth-field"><span>Verification code</span><div className="auth-input-wrap"><FiMail /><input autoFocus autoComplete="one-time-code" inputMode="numeric" required value={code} onChange={(event) => setCode(event.target.value)} placeholder="Enter your code" /></div></label>}
          {error && <p className="auth-error" role="alert">{error}</p>}
          <button className="auth-submit" type="submit" disabled={busy}>{busy ? 'Please wait…' : signupFinalized ? 'Continue to portal' : 'Verify and continue'} <FiArrowLeft className="auth-submit-arrow" /></button>
        </form>
        {!signupFinalized && <button className="auth-link-button resend-code" type="button" onClick={resendCode} disabled={busy}>Resend code</button>}
        <button className="auth-back" type="button" onClick={() => { setVerificationFlow(null); setError('') }}><FiArrowLeft /> Back to form</button>
      </div> : <div className="auth-content">
        <span className="auth-kicker">{mode === 'sign-up' ? 'INVESTOR PORTAL ACCOUNT' : 'SECURE PORTAL ACCESS'}</span>
        <h1 id="auth-title">{mode === 'sign-up' ? 'Create your account' : 'Welcome back'}</h1>
        <p className="auth-intro">{mode === 'sign-up'
          ? 'Create your Clerk account first. Application details are collected separately after sign-in.'
          : 'Sign in to continue to your secure investor workspace.'}</p>
        <form className="auth-form" onSubmit={mode === 'sign-up' ? handleSignup : handleSignin}>
          {mode === 'sign-up' ? <>
            <div className="auth-field-grid">
              <label className="auth-field"><span>First name</span><div className="auth-input-wrap"><FiUser /><input autoComplete="given-name" required value={details.firstName} onChange={(event) => setDetails((current) => ({ ...current, firstName: event.target.value }))} placeholder="First name" /></div></label>
              <label className="auth-field"><span>Last name</span><div className="auth-input-wrap"><FiUser /><input autoComplete="family-name" required value={details.lastName} onChange={(event) => setDetails((current) => ({ ...current, lastName: event.target.value }))} placeholder="Last name" /></div></label>
            </div>
            <label className="auth-field"><span>Email</span><div className="auth-input-wrap"><FiMail /><input autoComplete="email" type="email" required value={details.email} onChange={(event) => setDetails((current) => ({ ...current, email: event.target.value }))} placeholder="you@example.com" /></div></label>
            <label className="auth-field"><span>Password</span><div className="auth-input-wrap"><FiLock /><input autoComplete="new-password" type="password" required value={details.password} onChange={(event) => setDetails((current) => ({ ...current, password: event.target.value }))} placeholder="Create a password" /></div></label>
            <div className="intake-notice"><FiShield /><span>Clerk manages your sign-in and email verification. No identity, tax, bank, or investment information is requested at signup.</span></div>
          </> : <>
            <label className="auth-field"><span>Email</span><div className="auth-input-wrap"><FiMail /><input autoComplete="email" type="email" required value={loginEmail} onChange={(event) => setLoginEmail(event.target.value)} placeholder="you@example.com" /></div></label>
            <label className="auth-field"><span>Password</span><div className="auth-input-wrap"><FiLock /><input autoComplete="current-password" type="password" required value={loginPassword} onChange={(event) => setLoginPassword(event.target.value)} placeholder="Your password" /></div></label>
          </>}
          {error && <p className="auth-error" role="alert">{error}</p>}
          <button className="auth-submit" type="submit" disabled={busy}>{busy ? 'Please wait…' : mode === 'sign-up' ? 'Create account' : 'Sign in'} <FiArrowLeft className="auth-submit-arrow" /></button>
        </form>
        <p className="auth-switch">{mode === 'sign-up' ? 'Already have an account?' : 'New to the portal?'} <button type="button" onClick={() => switchMode(mode === 'sign-up' ? 'sign-in' : 'sign-up')}>{mode === 'sign-up' ? 'Sign in' : 'Create account'}</button></p>
      </div>}
    </section>
  </div>
}
