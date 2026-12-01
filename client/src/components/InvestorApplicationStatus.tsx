import { useAuth } from '@clerk/react'
import { useCallback, useEffect, useState } from 'react'
import { FiAlertCircle, FiCheckCircle, FiClock, FiFileText } from 'react-icons/fi'

type ApplicationStatus = 'draft' | 'submitted' | 'under_review' | 'more_information_required' | 'approved' | 'rejected'
type Application = {
  id: string
  status: ApplicationStatus
  admin_note: string | null
  applicant_response: string | null
  reviewed_at: string | null
  created_at: string
}
const apiUrl = import.meta.env.VITE_API_URL ?? 'http://localhost:3000'

export default function InvestorApplicationStatus() {
  const { getToken } = useAuth()
  const [application, setApplication] = useState<Application | null>(null)
  const [message, setMessage] = useState('')
  const [response, setResponse] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)

  const loadApplication = useCallback(async () => {
    const token = await getToken()
    const result = await fetch(`${apiUrl}/api/investor/application`, { headers: { Authorization: `Bearer ${token}` } })
    const body: { application?: Application; message?: string } = await result.json()
    if (!result.ok && result.status !== 404) throw new Error(body.message ?? 'Unable to load application status.')
    setApplication(body.application ?? null)
    setMessage(result.status === 404 ? 'No application has been submitted yet.' : '')
  }, [getToken])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(loadApplication).catch((error: unknown) => {
      if (active) setMessage(error instanceof Error ? error.message : 'Unable to load application status.')
    }).finally(() => {
      if (active) setLoading(false)
    })
    return () => { active = false }
  }, [loadApplication])

  async function updateApplication(path: string, body?: Record<string, string>) {
    setBusy(true)
    setMessage('')
    try {
      const token = await getToken()
      const result = await fetch(`${apiUrl}${path}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
      const resultBody: { message?: string } = await result.json()
      if (!result.ok) throw new Error(resultBody.message ?? 'Unable to update your application.')
      setResponse('')
      await loadApplication()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to update your application.')
    } finally {
      setBusy(false)
    }
  }

  const status = application?.status
  const Icon = status === 'approved' ? FiCheckCircle : status === 'rejected' ? FiAlertCircle : FiClock
  const tone = status === 'approved'
    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
    : status === 'rejected'
      ? 'border-rose-200 bg-rose-50 text-rose-800'
      : status === 'more_information_required'
        ? 'border-blue-200 bg-blue-50 text-blue-800'
        : 'border-amber-200 bg-amber-50 text-amber-900'
  const descriptions: Record<ApplicationStatus, string> = {
    draft: 'Your profile is saved as a draft and has not been submitted for review.',
    submitted: 'Your application was submitted and is waiting to be reviewed.',
    under_review: 'An administrator is reviewing your application.',
    more_information_required: 'Please respond to the administrator’s request for more information.',
    approved: 'Your application was approved by an administrator.',
    rejected: 'An administrator reviewed your application. Contact the portal team if you have questions.',
  }

  return <section className="mb-5 rounded-xl border border-slate-200 bg-white p-5 shadow-sm" aria-live="polite">
    <div className="flex items-start gap-3"><span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-slate-100 text-slate-600"><FiFileText/></span><div className="min-w-0 flex-1"><p className="text-[10px] font-bold tracking-widest text-slate-500">INVESTOR APPLICATION</p><h2 className="mt-1 text-base font-semibold text-slate-800">Review status</h2>
      {loading ? <p className="mt-2 text-sm text-slate-500">Loading application status…</p> : status && application ? <>
        <span className={`mt-2 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${tone}`}><Icon/>{status.replaceAll('_', ' ')}</span>
        <p className="mt-2 text-sm leading-relaxed text-slate-600">{descriptions[status]}</p>
        {application.admin_note && <p className="mt-2 rounded-lg bg-slate-50 p-3 text-sm text-slate-700"><strong>Administrator note:</strong> {application.admin_note}</p>}
        {status === 'more_information_required' && <div className="mt-3 space-y-2"><label className="block text-xs font-semibold text-slate-600" htmlFor="application-response">Your response</label><textarea id="application-response" rows={3} maxLength={1000} value={response} onChange={(event) => setResponse(event.target.value)} className="w-full rounded-lg border border-slate-200 p-3 text-sm" placeholder="Provide the requested information"/><button className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white disabled:opacity-60" disabled={busy || !response.trim()} onClick={() => void updateApplication('/api/investor/application/respond', { response: response.trim() })}>{busy ? 'Sending…' : 'Send response for review'}</button></div>}
      </> : <p className="mt-2 text-sm text-slate-600">{message || 'No application has been submitted yet.'}</p>}
      {message && status && <p className="mt-2 text-sm text-rose-700" role="alert">{message}</p>}
    </div></div>
  </section>
}
