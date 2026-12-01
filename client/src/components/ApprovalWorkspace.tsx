import { useAuth } from '@clerk/react'
import { useCallback, useEffect, useState } from 'react'

const apiUrl = import.meta.env.VITE_API_URL ?? 'http://localhost:3000'
type ApprovalData = {
  sources: Array<{
    record_type: string
    id: number
    fund_name: string
    record_name: string
    amount: string
    currency_code: string
    status: string
    effective_date: string
    source_reference: string
    entered_by: string
    entered_at: string
  }>
  navSnapshots: Array<{ id: number; fund_name: string; reporting_date: string; net_assets: string; nav_per_unit: string; currency_code: string; revision_number: number }>
  reports: Array<{ id: number; title: string; fund_name: string; reporting_period_end: string }>
  commitments: Array<{ id: number; application_id: number; fund_name: string; requested_amount: string; currency_code: string }>
  distributions: Array<{ id: number; fund_name: string; distribution_date: string; total_amount: string; currency_code: string }>
}

export default function ApprovalWorkspace() {
  const { getToken } = useAuth()
  const [data, setData] = useState<ApprovalData>({ sources: [], navSnapshots: [], reports: [], commitments: [], distributions: [] })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const token = await getToken()
    const response = await fetch(`${apiUrl}/api/approver/workspace`, { headers: { Authorization: `Bearer ${token}` } })
    const body = await response.json() as ApprovalData & { message?: string }
    if (!response.ok) throw new Error(body.message ?? 'Approval queue could not be loaded.')
    setData(body)
  }, [getToken])

  useEffect(() => {
    void Promise.resolve().then(load).catch((loadError: unknown) => setError(loadError instanceof Error ? loadError.message : 'Approval queue could not be loaded.'))
  }, [load])

  async function decide(path: string, method: 'PATCH' | 'POST', status?: string, note?: string) {
    if (!window.confirm('Confirm this approval decision? The action will be recorded in the audit history.')) return
    const decisionNote = status === 'rejected'
      ? window.prompt('Enter the reason for rejecting this record:')?.trim()
      : note
    if (status === 'rejected' && !decisionNote) return
    setBusy(true)
    setError('')
    try {
      const token = await getToken()
      const response = await fetch(`${apiUrl}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...(status ? { status } : {}), ...(decisionNote ? { note: decisionNote } : {}) }),
      })
      const body = await response.json() as { message?: string }
      if (!response.ok) throw new Error(body.message ?? 'Approval decision could not be saved.')
      await load()
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : 'Approval decision could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  const count = data.sources.length + data.navSnapshots.length + data.reports.length + data.commitments.length + data.distributions.length
  return <section className="mb-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
    <p className="text-[10px] font-bold tracking-widest text-slate-500">SEPARATE APPROVAL</p>
    <h2 className="mt-1 text-lg font-semibold text-slate-800">Pending records</h2>
    <p className="mt-1 text-xs text-slate-500">{count} item{count === 1 ? '' : 's'} awaiting an authorized decision. Demo records are excluded.</p>
    {error && <p role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">{error}</p>}
    {!count && !error && <p className="mt-4 rounded-lg bg-slate-50 p-4 text-sm text-slate-600">Nothing is awaiting approval.</p>}

    {data.sources.map((item) => <article key={`${item.record_type}-${item.id}`} className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-4">
      <div className="min-w-0 flex-1">
        <strong className="text-sm text-slate-800">{item.record_type.replaceAll('_', ' ')} · {item.fund_name}</strong>
        <p className="mt-1 text-xs text-slate-600">{item.record_name} · {item.amount} {item.currency_code} · effective {item.effective_date}</p>
        <p className="mt-1 break-all text-xs text-slate-500">Source: {item.source_reference} · Entered by {item.entered_by} at {item.entered_at}</p>
      </div>
      <div className="flex gap-2">
        <button disabled={busy} className="rounded-lg bg-emerald-800 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50" onClick={() => void decide(`/api/admin/fund-sources/${item.record_type}/${item.id}/review`, 'PATCH', 'approved')}>Approve</button>
        <button disabled={busy} className="rounded-lg border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700 disabled:opacity-50" onClick={() => void decide(`/api/admin/fund-sources/${item.record_type}/${item.id}/review`, 'PATCH', item.record_type === 'underlying_commitment' ? 'cancelled' : 'rejected')}>{item.record_type === 'underlying_commitment' ? 'Cancel' : 'Reject'}</button>
      </div>
    </article>)}
    {data.navSnapshots.map((item) => <article key={`nav-${item.id}`} className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-4">
      <div><strong className="text-sm text-slate-800">NAV · {item.fund_name} · {item.reporting_date}</strong><p className="mt-1 text-xs text-slate-600">Net assets {item.net_assets} {item.currency_code} · NAV/unit {item.nav_per_unit} · revision {item.revision_number}</p></div>
      <div className="flex gap-2"><button disabled={busy} className="rounded-lg bg-emerald-800 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50" onClick={() => void decide(`/api/admin/fund-nav/${item.id}/review`, 'PATCH', 'approved')}>Approve</button><button disabled={busy} className="rounded-lg border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700 disabled:opacity-50" onClick={() => void decide(`/api/admin/fund-nav/${item.id}/review`, 'PATCH', 'rejected', 'Rejected during separate NAV review.')}>Reject</button></div>
    </article>)}
    {data.reports.map((item) => <article key={`report-${item.id}`} className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-4">
      <div><strong className="text-sm text-slate-800">Report · {item.title}</strong><p className="mt-1 text-xs text-slate-600">{item.fund_name} · through {item.reporting_period_end}</p></div>
      <div className="flex gap-2"><button disabled={busy} className="rounded-lg bg-emerald-800 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50" onClick={() => void decide(`/api/admin/fund-reports/${item.id}/review`, 'PATCH', 'approved')}>Approve</button><button disabled={busy} className="rounded-lg border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700 disabled:opacity-50" onClick={() => void decide(`/api/admin/fund-reports/${item.id}/review`, 'PATCH', 'rejected', 'Rejected during separate report review.')}>Reject</button></div>
    </article>)}
    {data.commitments.map((item) => <article key={`commitment-${item.id}`} className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-4">
      <div><strong className="text-sm text-slate-800">Signed subscription · {item.fund_name}</strong><p className="mt-1 text-xs text-slate-600">Application {item.application_id} · {item.requested_amount} {item.currency_code}</p></div>
      <div className="flex gap-2"><button disabled={busy} className="rounded-lg bg-emerald-800 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50" onClick={() => void decide(`/api/admin/investor-commitments/${item.id}/review`, 'PATCH', 'approved')}>Approve</button><button disabled={busy} className="rounded-lg border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700 disabled:opacity-50" onClick={() => void decide(`/api/admin/investor-commitments/${item.id}/review`, 'PATCH', 'rejected', 'Rejected during subscription review.')}>Reject</button></div>
    </article>)}
    {data.distributions.map((item) => <article key={`distribution-${item.id}`} className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-4">
      <div><strong className="text-sm text-slate-800">Distribution · {item.fund_name}</strong><p className="mt-1 text-xs text-slate-600">{item.total_amount} {item.currency_code} · {item.distribution_date}</p></div>
      <div className="flex gap-2"><button disabled={busy} className="rounded-lg bg-emerald-800 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50" onClick={() => void decide(`/api/admin/fund-distributions/${item.id}/approve`, 'POST')}>Approve test record</button></div>
    </article>)}
  </section>
}
