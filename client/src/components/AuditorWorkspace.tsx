import { useAuth } from '@clerk/react'
import { useCallback, useEffect, useState } from 'react'

const apiUrl = import.meta.env.VITE_API_URL ?? 'http://localhost:3000'
type AuditData = {
  funds: Array<{ id: number; name: string; fund_type: string; status: string; is_demo: boolean }>
  navSnapshots: Array<{ id: number; fund_name: string; reporting_date: string; status: string; revision_number: number; net_assets: string; nav_per_unit: string; currency_code: string; is_demo: boolean }>
  reports: Array<{ id: number; fund_name: string; title: string; reporting_period_end: string; status: string; is_demo: boolean }>
  distributions: Array<{ id: number; fund_name: string; distribution_date: string; total_amount: string; currency_code: string; status: string; is_demo: boolean }>
  fundEvents: Array<{ id: number; created_at: string; actor_clerk_user_id: string; entity_type: string; entity_id: string; event_type: string; source_reference: string | null; details: { demo?: boolean } }>
  applicationEvents: Array<{ id: number; application_id: number; reviewer_clerk_user_id: string; previous_status: string; new_status: string; created_at: string; is_demo: boolean }>
  providerEvents: Array<{ id: number; application_id: number; provider: string; event_type: string; old_status: string | null; new_status: string | null; created_at: string; is_demo: boolean }>
}

export default function AuditorWorkspace() {
  const { getToken } = useAuth()
  const [data, setData] = useState<AuditData | null>(null)
  const [error, setError] = useState('')
  const load = useCallback(async () => {
    const token = await getToken()
    const response = await fetch(`${apiUrl}/api/audit/workspace`, { headers: { Authorization: `Bearer ${token}` } })
    const body = await response.json() as AuditData & { message?: string }
    if (!response.ok) throw new Error(body.message ?? 'Audit records could not be loaded.')
    setData(body)
  }, [getToken])

  useEffect(() => {
    void Promise.resolve().then(load).catch((loadError: unknown) => setError(loadError instanceof Error ? loadError.message : 'Audit records could not be loaded.'))
  }, [load])

  if (error) return <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">{error}</p>
  if (!data) return <p role="status" className="rounded-xl bg-white p-5 text-sm text-slate-600">Loading approved and historical records…</p>
  const history = [
    ...data.fundEvents.map((item) => ({ id: `fund-${item.id}`, created_at: item.created_at, text: `${item.details?.demo ? 'DEMO · ' : ''}${item.event_type} · ${item.entity_type} ${item.entity_id} · actor ${item.actor_clerk_user_id}` })),
    ...data.applicationEvents.map((item) => ({ id: `application-${item.id}`, created_at: item.created_at, text: `${item.is_demo ? 'DEMO · ' : ''}Application ${item.application_id} · ${item.previous_status} → ${item.new_status} · reviewer ${item.reviewer_clerk_user_id}` })),
    ...data.providerEvents.map((item) => ({ id: `provider-${item.id}`, created_at: item.created_at, text: `${item.is_demo ? 'DEMO · ' : ''}Application ${item.application_id} · ${item.provider} · ${item.event_type} · ${item.old_status ?? '—'} → ${item.new_status ?? '—'}` })),
  ].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()).slice(0, 200)
  return <section className="space-y-5">
    <div className="rounded-xl border border-slate-200 bg-white p-5">
      <h2 className="font-semibold text-slate-800">Approved and historical NAV snapshots</h2>
      {data.navSnapshots.map((item) => <p key={item.id} className="mt-3 border-t border-slate-100 pt-3 text-sm text-slate-700"><strong>{item.fund_name} · {item.reporting_date}</strong> · {item.status} · revision {item.revision_number} · NAV/unit {item.nav_per_unit} {item.currency_code}{item.is_demo && <strong className="ml-2 rounded bg-amber-100 px-2 py-1 text-[10px] text-amber-900">DEMO</strong>}</p>)}
      {!data.navSnapshots.length && <p className="mt-3 text-sm text-slate-500">No NAV snapshots are recorded.</p>}
    </div>
    <div className="grid gap-5 lg:grid-cols-2">
      <div className="rounded-xl border border-slate-200 bg-white p-5"><h2 className="font-semibold text-slate-800">Funds</h2>{data.funds.map((item) => <p key={item.id} className="mt-3 text-sm text-slate-700">{item.name} · {item.fund_type} · {item.status}{item.is_demo && <strong className="ml-2 rounded bg-amber-100 px-2 py-1 text-[10px] text-amber-900">DEMO</strong>}</p>)}</div>
      <div className="rounded-xl border border-slate-200 bg-white p-5"><h2 className="font-semibold text-slate-800">Reports and distributions</h2>{data.reports.map((item) => <p key={`r-${item.id}`} className="mt-3 text-sm text-slate-700">Report · {item.title} · {item.fund_name} · {item.status}{item.is_demo && <strong className="ml-2 rounded bg-amber-100 px-2 py-1 text-[10px] text-amber-900">DEMO</strong>}</p>)}{data.distributions.map((item) => <p key={`d-${item.id}`} className="mt-3 text-sm text-slate-700">Distribution · {item.fund_name} · {item.total_amount} {item.currency_code} · {item.status}{item.is_demo && <strong className="ml-2 rounded bg-amber-100 px-2 py-1 text-[10px] text-amber-900">DEMO</strong>}</p>)}</div>
    </div>
    <div className="rounded-xl border border-slate-200 bg-white p-5"><h2 className="font-semibold text-slate-800">Audit history</h2>{history.map((item) => <p key={item.id} className="mt-3 border-t border-slate-100 pt-3 text-xs text-slate-700">{new Date(item.created_at).toLocaleString()} · {item.text}</p>)}</div>
  </section>
}
