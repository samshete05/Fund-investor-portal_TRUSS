import { useAuth } from '@clerk/react'
import { useCallback, useEffect, useMemo, useState } from 'react'

const apiUrl = import.meta.env.VITE_API_URL ?? 'http://localhost:3000'

type Fund = {
  id: number
  name: string
  fund_type?: 'master' | 'underlying'
  asset_class?: string | null
  currency_code: string
  status?: string
  description?: string | null
  token_symbol?: string | null
  token_units_per_fund_unit?: string | null
  is_demo?: boolean
}
type Holding = {
  id: number
  master_fund_id: number
  master_fund_name: string
  underlying_fund_name: string
  status: string
}
type UnderlyingCommitment = {
  id: number
  holding_id: number
  master_fund_id: number
  master_fund_name: string
  underlying_fund_name: string
  commitment_amount: string
  currency_code: string
  status: string
}
type UnderlyingCommitmentEvent = {
  id: number
  commitment_id: number
  event_type: string
  amount: string
  currency_code: string
  effective_at: string
  status: string
  source_reference: string
}
type ValuationInput = {
  id: number
  master_fund_id: number
  input_type: string
  line_item_key: string
  value_amount: string
  currency_code: string
  valuation_as_of: string
  source_name: string
  source_reference: string
  status: string
}
type Expense = {
  id: number
  master_fund_id: number
  entry_type: string
  description: string
  amount: string
  currency_code: string
  effective_as_of: string
  status: string
}
type NavSnapshot = {
  id: number
  master_fund_id: number
  fund_name: string
  reporting_date: string
  net_assets: string
  nav_per_unit: string
  currency_code: string
  status: string
  calculation_version: string
  revision_number: number
  supersedes_snapshot_id: number | null
  submitted_by_clerk_user_id?: string
  reviewed_by_clerk_user_id?: string | null
  reviewed_at?: string | null
  is_demo?: boolean
}
type InvestorCommitment = {
  id: number
  master_fund_id: number
  fund_name: string
  requested_amount: string
  currency_code: string
  status: string
  signed_at: string | null
  is_demo?: boolean
}
type Investor = { id: number; first_name: string; last_name: string; email: string; is_demo?: boolean }
type AdminData = {
  funds: Fund[]
  holdings: Holding[]
  commitments: UnderlyingCommitment[]
  commitmentEvents: UnderlyingCommitmentEvent[]
  valuationInputs: ValuationInput[]
  expensesLiabilities: Expense[]
  investorCommitments: Array<InvestorCommitment & { first_name: string; last_name: string; email: string; application_id: number }>
  capitalEvents: Array<{ id: number; application_id: number; event_type: string; amount: string; currency_code: string; effective_at: string; source_reference: string; status: string; first_name: string; last_name: string; fund_name: string; recorded_by_clerk_user_id: string; created_at: string }>
  navSnapshots: NavSnapshot[]
  reports: Array<{ id: number; title: string; fund_name: string; status: string; document_reference: string; is_demo?: boolean }>
  distributions: Array<{ id: number; master_fund_id: number; fund_name: string; total_amount: string; currency_code: string; status: string; is_demo?: boolean }>
  unitLedger: Array<{ id: number | string; application_id: number | string; master_fund_id: number | string; units_delta: string; status: string; effective_at: string; source_reference: string; created_by_clerk_user_id: string; created_at: string; first_name: string; last_name: string; fund_name: string }>
  demoWallets: Array<{ application_id: number; wallet_address: string; first_name: string; last_name: string }>
  chainOperations: Array<{ operation_id: string; action: string; status: string; transaction_hash: string | null; contract_address: string | null; application_id: number | string | null; unit_ledger_entry_id: number | string | null; distribution_id: number | string | null; first_name: string | null; last_name: string | null }>
  demoChainEnabled: boolean
}
type InvestorData = {
  funds: Array<Fund & {
    units: string
    commitment_status: string | null
    reporting_date: string | null
    nav_per_unit: string | null
    market_value: string | null
    demo_wallet_address?: string | null
    tokenMirror?: {
      status: string
      expectedTokenUnits?: string
      onChainTokenUnits?: string
      walletAddress?: string | null
      contractAddress?: string | null
    } | null
  }>
  commitments: InvestorCommitment[]
  capitalEvents: Array<{ event_type: string; amount: string; currency_code: string; effective_at: string }>
  reports: Array<{ id: number; title: string; fund_name: string; reporting_period_end: string; document_reference: string }>
  distributionPreviews: Array<{
    distribution_id: number
    fund_name: string
    distribution_date: string
    amount: string
    currency_code: string
    status: string
    current_chain_status: string | null
  }>
  chainStatus?: { enabled: boolean; available: boolean; contractAddress: string | null; message: string | null }
  availableFunds: Fund[]
  underlyingFunds: Array<{ master_fund_id: number; master_fund_name: string; underlying_fund_name: string; asset_class: string; status: string }>
  navHistory: Array<{ id: number; master_fund_id: number; fund_name: string; reporting_date: string; valuation_as_of: string; net_assets: string; nav_per_unit: string; currency_code: string; calculation_version: string; revision_number: number; supersedes_snapshot_id: number | null }>
}

const emptyAdmin: AdminData = {
  funds: [], holdings: [], commitments: [], commitmentEvents: [], valuationInputs: [], expensesLiabilities: [],
  investorCommitments: [], capitalEvents: [], navSnapshots: [], reports: [], distributions: [], unitLedger: [], demoWallets: [], chainOperations: [], demoChainEnabled: false,
}
const emptyInvestor: InvestorData = {
  funds: [], commitments: [], capitalEvents: [], reports: [], distributionPreviews: [], availableFunds: [], underlyingFunds: [], navHistory: [],
}

function messageFrom(error: unknown) {
  return error instanceof Error ? error.message : 'The fund workspace could not complete that request.'
}

function promptForSourceReference(action: string) {
  const sourceReference = window.prompt(`Enter the verified source/reference for ${action}.`)
  return sourceReference?.trim() || null
}

function money(amount: string | null | undefined, currency: string) {
  if (!amount) return 'Not yet reported'
  return `${currency} ${amount}`
}

function dateValue() {
  return new Date().toISOString().slice(0, 10)
}

export default function FundWorkspace({ role }: { role: 'fund_manager' | 'fund_operations' | 'investor' }) {
  const { getToken } = useAuth()
  const [adminData, setAdminData] = useState<AdminData>(emptyAdmin)
  const [investorData, setInvestorData] = useState<InvestorData>(emptyInvestor)
  const [investors, setInvestors] = useState<Investor[]>([])
  const [kycApproved, setKycApproved] = useState(false)
  const [kycEvidenceReviewed, setKycEvidenceReviewed] = useState(false)
  const [selectedFundId, setSelectedFundId] = useState('')
  const [revisionOfSnapshotId, setRevisionOfSnapshotId] = useState('')
  const [navReportingDate, setNavReportingDate] = useState(dateValue())
  const [selectedAssets, setSelectedAssets] = useState<number[]>([])
  const [selectedAdjustments, setSelectedAdjustments] = useState<number[]>([])
  const [requestedAmount, setRequestedAmount] = useState('')
  const [selectedSubscriptionFund, setSelectedSubscriptionFund] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [previewPayload, setPreviewPayload] = useState<Record<string, unknown> | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const token = await getToken()
    const headers = { Authorization: `Bearer ${token}` }
    if (role !== 'investor') {
      const overviewResponse = await fetch(`${apiUrl}${role === 'fund_manager' ? '/api/manager/funds' : '/api/operations/funds'}`, { headers })
      const overview = await overviewResponse.json() as AdminData & { message?: string }
      if (!overviewResponse.ok) throw new Error(overview.message ?? 'Fund operations could not be loaded.')
      setAdminData(overview)
      if (role === 'fund_operations') {
        const investorsResponse = await fetch(`${apiUrl}/api/admin/investors`, { headers })
        const investorBody = await investorsResponse.json() as { investors?: Investor[]; message?: string }
        if (!investorsResponse.ok) throw new Error(investorBody.message ?? 'Investor records could not be loaded.')
        setInvestors(investorBody.investors ?? [])
      } else {
        setInvestors([])
      }
      return
    }

    const [applicationResponse, workflowResponse] = await Promise.all([
      fetch(`${apiUrl}/api/investor/application`, { headers }),
      fetch(`${apiUrl}/api/investor/workflow`, { headers }),
    ])
    const application = await applicationResponse.json() as { application?: { status?: string }; message?: string }
    const workflow = await workflowResponse.json() as { workflow?: { kyc_status?: string; kyc_review_status?: string }; message?: string }
    if (!applicationResponse.ok && applicationResponse.status !== 404) throw new Error(application.message ?? 'Your investor application could not be loaded.')
    if (application.application?.status === 'approved') {
      const portfolioResponse = await fetch(`${apiUrl}/api/investor/fund`, { headers })
      const portfolio = await portfolioResponse.json() as InvestorData & { message?: string }
      if (!portfolioResponse.ok) throw new Error(portfolio.message ?? 'Your fund information could not be loaded.')
      setInvestorData(portfolio)
    } else {
      setInvestorData(emptyInvestor)
    }
    setKycApproved(workflowResponse.ok && workflow.workflow?.kyc_status === 'approved')
    setKycEvidenceReviewed(workflowResponse.ok && workflow.workflow?.kyc_review_status === 'proceed')
  }, [getToken, role])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(load).catch((loadError: unknown) => {
      if (active) setError(messageFrom(loadError))
    })
    return () => { active = false }
  }, [load])

  async function refresh() {
    setError('')
    try {
      await load()
    } catch (loadError) {
      setError(messageFrom(loadError))
    }
  }

  const selectedFund = Number(selectedFundId)
  const eligibleAssets = useMemo(
    () => adminData.valuationInputs.filter((item) => Number(item.master_fund_id) === selectedFund && item.status === 'approved'),
    [adminData.valuationInputs, selectedFund],
  )
  const eligibleAdjustments = useMemo(
    () => adminData.expensesLiabilities.filter((item) => Number(item.master_fund_id) === selectedFund && item.entry_type === 'liability' && item.status === 'approved'),
    [adminData.expensesLiabilities, selectedFund],
  )
  const revisionCandidates = useMemo(() => {
    const latestByDate = new Map<string, NavSnapshot>()
    for (const snapshot of adminData.navSnapshots.filter((item) => Number(item.master_fund_id) === selectedFund)) {
      const current = latestByDate.get(snapshot.reporting_date)
      if (!current || snapshot.revision_number > current.revision_number) latestByDate.set(snapshot.reporting_date, snapshot)
    }
    return [...latestByDate.values()].filter((snapshot) => snapshot.status !== 'pending')
  }, [adminData.navSnapshots, selectedFund])

  async function request(method: string, path: string, body?: Record<string, unknown>) {
    setBusy(true)
    setError('')
    setNotice('')
    setPreviewPayload(null)
    try {
      const token = await getToken()
      const response = await fetch(`${apiUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
      const result = await response.json() as { message?: string; preview?: { payload?: Record<string, unknown> & { notice?: string } }; mode?: string }
      if (!response.ok) throw new Error(result.message ?? 'The request could not be completed.')
      await load()
      setNotice(result.preview?.payload?.notice ?? (result.mode === 'local_demo' ? 'Local test-chain operation recorded. No real assets or payments moved.' : 'Saved. The record is available in the refreshed workspace.'))
      if (result.preview?.payload) setPreviewPayload(result.preview.payload)
    } catch (requestError) {
      setNotice('')
      setPreviewPayload(null)
      setError(messageFrom(requestError))
    } finally {
      setBusy(false)
    }
  }

  function toggleSelection(current: number[], id: number, setter: (ids: number[]) => void) {
    setter(current.includes(id) ? current.filter((value) => value !== id) : [...current, id])
  }

  if (role === 'investor') {
    return <section className="activity-panel mt-6">
      <div className="panel-heading"><div><span className="dashboard-eyebrow">FUND OF FUNDS</span><h2>Your fund information</h2></div><button className="text-sm font-semibold text-slate-600 underline" onClick={() => void refresh()}>Refresh</button></div>
      {error && <p className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800" role="alert">{error}</p>}
      {notice && <p className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800" role="status">{notice}</p>}
      <p className="mb-5 text-sm text-slate-600">The manager selects underlying funds. Your view shows your own fund interest, approved NAV, and disclosures—not individual portfolio-company choices.</p>

      <div className="grid gap-4 md:grid-cols-2">
        {investorData.funds.map((fund) => <article className="rounded-xl border border-slate-200 bg-white p-4" key={fund.id}>
          <div className="flex items-start justify-between gap-3"><div><h3 className="font-semibold text-slate-900">{fund.name}</h3><p className="mt-1 text-sm text-slate-500">{fund.description ?? 'Fund-of-funds interest'}</p></div><span className="rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800">{Number(fund.units) > 0 ? 'Fund position' : `Request: ${fund.commitment_status?.replaceAll('_', ' ') ?? 'pending'}`}</span></div>
          <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
            <div><dt className="text-slate-500">Fund units</dt><dd className="font-medium text-slate-900">{fund.units}</dd></div>
            <div><dt className="text-slate-500">Market value</dt><dd className="font-medium text-slate-900">{money(fund.market_value, fund.currency_code)}</dd></div>
            <div><dt className="text-slate-500">Approved NAV / unit</dt><dd className="font-medium text-slate-900">{money(fund.nav_per_unit, fund.currency_code)}</dd></div>
            <div><dt className="text-slate-500">Reporting date</dt><dd className="font-medium text-slate-900">{fund.reporting_date ?? 'Not yet reported'}</dd></div>
          </dl>
          {fund.token_symbol && <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-xs text-slate-700">
            <strong className="text-slate-900">Local test-chain mirror · not proof of legal ownership or custody</strong>
            <p className="mt-1">Status: {fund.tokenMirror?.status?.replaceAll('_', ' ') ?? 'unavailable'}</p>
            {fund.tokenMirror?.walletAddress && <p className="break-all">Test wallet: <code>{fund.tokenMirror.walletAddress}</code></p>}
            {fund.tokenMirror?.expectedTokenUnits !== undefined && <p>Expected mirror: {fund.tokenMirror.expectedTokenUnits} {fund.token_symbol}</p>}
            {fund.tokenMirror?.onChainTokenUnits !== undefined && <p>Current local-chain balance: {fund.tokenMirror.onChainTokenUnits} {fund.token_symbol}</p>}
            {investorData.chainStatus?.message && <p>{investorData.chainStatus.message}</p>}
          </div>}
          {investorData.underlyingFunds.some((holding) => Number(holding.master_fund_id) === Number(fund.id)) && <div className="mt-4 border-t border-slate-100 pt-3"><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Manager-selected underlying funds</p><ul className="mt-2 space-y-1 text-sm text-slate-700">{investorData.underlyingFunds.filter((holding) => Number(holding.master_fund_id) === Number(fund.id)).map((holding) => <li key={`${holding.master_fund_id}-${holding.underlying_fund_name}`}>{holding.underlying_fund_name} · {holding.asset_class.replaceAll('_', ' ')}</li>)}</ul></div>}
        </article>)}
      </div>
      {!investorData.funds.length && <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-600">No approved fund units or subscription requests are associated with your account yet.</p>}

      <form className="mt-6 grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 md:grid-cols-[1fr_1fr_auto]" onSubmit={(event) => {
        event.preventDefault()
        void request('POST', '/api/investor/commitments', { masterFundId: Number(selectedSubscriptionFund), requestedAmount })
      }}>
        <label className="text-sm font-medium text-slate-700">Active fund
          <select className="mt-1 block w-full rounded-lg border border-slate-300 bg-white p-2.5" required value={selectedSubscriptionFund} onChange={(event) => setSelectedSubscriptionFund(event.target.value)}>
            <option value="">Select a fund</option>
            {investorData.availableFunds.map((fund) => <option value={fund.id} key={fund.id}>{fund.name} · {fund.currency_code}</option>)}
          </select>
        </label>
        <label className="text-sm font-medium text-slate-700">Requested amount (not accepted or funded)
          <input className="mt-1 block w-full rounded-lg border border-slate-300 bg-white p-2.5" min="0.01" step="0.01" required type="number" value={requestedAmount} onChange={(event) => setRequestedAmount(event.target.value)} />
        </label>
        <button className="self-end rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50" disabled={busy || !kycApproved || !investorData.availableFunds.length}>Submit request</button>
      </form>
      {!kycApproved && <p className="mt-2 text-xs text-slate-500">Complete provider identity verification before requesting subscription documents.</p>}
      {investorData.commitments.length > 0 && <p className="mt-2 text-xs text-slate-500">This prototype currently supports one DocuSign subscription envelope per investor account.</p>}
      {kycApproved && !kycEvidenceReviewed && investorData.commitments.some((commitment) => commitment.status === 'pending') && <p className="mt-2 text-xs text-slate-500">The Persona result is waiting for administrator review before subscription documents can be sent.</p>}

      {investorData.commitments.length > 0 && <div className="mt-6"><h3 className="mb-2 font-semibold text-slate-900">Subscription workflow</h3><div className="space-y-2">
        {investorData.commitments.map((commitment) => <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 p-3" key={commitment.id}>
          <div><strong className="text-sm text-slate-900">{commitment.fund_name}</strong><p className="text-sm text-slate-600">{money(commitment.requested_amount, commitment.currency_code)} · {commitment.status.replaceAll('_', ' ')}</p></div>
          {commitment.status === 'pending' && kycApproved && kycEvidenceReviewed && <button className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 disabled:opacity-50" disabled={busy} onClick={() => void request('POST', '/api/investor/workflow/agreement/send')}>Send subscription documents</button>}
        </div>)}
      </div></div>}

      <InvestorRecords data={investorData} />
      <p className="mt-5 text-xs text-slate-500">A request is not an accepted subscription, allocation, or evidence that capital was received. NAV and fund records are shown only after approval.</p>
    </section>
  }

  return <section className="activity-panel mt-6">
    <div className="panel-heading"><div><span className="dashboard-eyebrow">{role === 'fund_manager' ? 'MANAGER-CONTROLLED PORTFOLIO' : 'FUND OPERATIONS'}</span><h2>{role === 'fund_manager' ? 'Portfolio and valuation preparation' : 'Fund operations and records'}</h2></div><div className="flex items-center gap-3"><span className="record-count">{adminData.funds.length} funds</span><button className="text-sm font-semibold text-slate-600 underline" onClick={() => void refresh()}>Refresh</button></div></div>
    {error && <p className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800" role="alert">{error}</p>}
    {notice && <p className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800" role="status">{notice}</p>}
    {previewPayload && <pre className="mb-4 max-h-72 overflow-auto rounded-lg bg-slate-950 p-4 text-xs text-emerald-100">{JSON.stringify(previewPayload, null, 2)}</pre>}
    <div className="grid gap-6 xl:grid-cols-2">
      {role === 'fund_manager' && <section className="rounded-xl border border-slate-200 p-4">
        <h3 className="font-semibold text-slate-900">Create a fund record</h3>
        <form className="mt-3 grid gap-3" onSubmit={(event) => {
          event.preventDefault()
          const form = event.currentTarget
          const data = new FormData(form)
          const fundType = String(data.get('fundType'))
          void request('POST', '/api/admin/funds', {
            name: String(data.get('name')), fundType,
            assetClass: fundType === 'underlying' ? String(data.get('assetClass')) : null,
            currencyCode: String(data.get('currencyCode')).toUpperCase(),
            sourceReference: String(data.get('sourceReference')),
            description: String(data.get('description') ?? ''),
            tokenSymbol: data.get('tokenSymbol') ? String(data.get('tokenSymbol')) : null,
            tokenUnitsPerFundUnit: data.get('tokenUnitsPerFundUnit') ? String(data.get('tokenUnitsPerFundUnit')) : null,
          })
        }}>
          <input className="rounded-lg border border-slate-300 p-2.5" name="name" placeholder="Fund name" required />
          <div className="grid gap-3 sm:grid-cols-2">
            <select className="rounded-lg border border-slate-300 p-2.5" name="fundType"><option value="master">Master fund</option><option value="underlying">Underlying fund</option></select>
            <select className="rounded-lg border border-slate-300 p-2.5" name="assetClass"><option value="private_equity">Private equity</option><option value="private_credit">Private credit</option></select>
            <input className="rounded-lg border border-slate-300 p-2.5" defaultValue="USD" maxLength={3} name="currencyCode" placeholder="ISO currency" required />
            <input className="rounded-lg border border-slate-300 p-2.5" name="sourceReference" placeholder="Source/reference ID" required />
            <input className="rounded-lg border border-slate-300 p-2.5" name="tokenSymbol" placeholder="Optional preview symbol" />
            <input className="rounded-lg border border-slate-300 p-2.5" min="0.0000000001" name="tokenUnitsPerFundUnit" placeholder="Optional token ratio" step="any" type="number" />
          </div>
          <textarea className="rounded-lg border border-slate-300 p-2.5" name="description" placeholder="Description (optional)" rows={2} />
          <button className="w-fit rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={busy}>Create fund</button>
        </form>
        <div className="mt-4 space-y-2">{adminData.funds.map((fund) => <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 p-3 text-sm" key={fund.id}>
          <span><strong>{fund.name}</strong> · {fund.fund_type} · {fund.status} {fund.is_demo && <strong className="ml-2 rounded bg-amber-100 px-2 py-1 text-[10px] text-amber-900">DEMO</strong>}</span>
          {fund.status !== 'closed' && <button className="font-semibold text-emerald-800 underline" disabled={busy} onClick={() => {
            const sourceReference = promptForSourceReference(`the ${fund.name} status change`)
            if (sourceReference) void request('PATCH', `/api/admin/funds/${fund.id}/status`, { status: fund.status === 'active' ? 'closed' : 'active', sourceReference })
          }}>{fund.status === 'active' ? 'Close fund' : 'Activate fund'}</button>}
        </div>)}</div>
      </section>}

      <section className="rounded-xl border border-slate-200 p-4">
        <h3 className="font-semibold text-slate-900">Select an underlying fund</h3>
        {role === 'fund_manager' && <form className="mt-3 grid gap-3" onSubmit={(event) => {
          event.preventDefault()
          const data = new FormData(event.currentTarget)
          void request('POST', '/api/admin/fund-holdings', {
            masterFundId: Number(data.get('masterFundId')), underlyingFundId: Number(data.get('underlyingFundId')),
            sourceReference: String(data.get('sourceReference')), managerNote: String(data.get('managerNote') ?? ''),
          })
        }}>
          <select className="rounded-lg border border-slate-300 p-2.5" name="masterFundId" required><option value="">Master fund</option>{adminData.funds.filter((fund) => fund.fund_type === 'master').map((fund) => <option key={fund.id} value={fund.id}>{fund.name} ({fund.currency_code})</option>)}</select>
          <select className="rounded-lg border border-slate-300 p-2.5" name="underlyingFundId" required><option value="">Underlying fund</option>{adminData.funds.filter((fund) => fund.fund_type === 'underlying').map((fund) => <option key={fund.id} value={fund.id}>{fund.name} · {fund.asset_class}</option>)}</select>
          <input className="rounded-lg border border-slate-300 p-2.5" name="sourceReference" placeholder="Selection source/reference" required />
          <input className="rounded-lg border border-slate-300 p-2.5" name="managerNote" placeholder="Manager note (optional)" />
          <button className="w-fit rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={busy}>Add holding</button>
        </form>}
        <div className="mt-4 space-y-2">{adminData.holdings.map((holding) => <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 p-3 text-sm" key={holding.id}>
          <span>{holding.master_fund_name} → {holding.underlying_fund_name} <strong className="ml-1 capitalize">({holding.status})</strong></span>
          {role === 'fund_manager' && holding.status === 'selected' && <button className="text-sm font-semibold text-emerald-800 underline" disabled={busy} onClick={() => {
            const sourceReference = promptForSourceReference(`activating the ${holding.underlying_fund_name} holding`)
            if (sourceReference) void request('PATCH', `/api/admin/fund-holdings/${holding.id}/status`, { status: 'active', sourceReference })
          }}>Activate</button>}
          {role === 'fund_manager' && holding.status === 'active' && <button className="text-sm font-semibold text-red-700 underline" disabled={busy} onClick={() => {
            const sourceReference = promptForSourceReference(`exiting the ${holding.underlying_fund_name} holding`)
            if (sourceReference) void request('PATCH', `/api/admin/fund-holdings/${holding.id}/status`, { status: 'exited', sourceReference })
          }}>Mark exited</button>}
        </div>)}</div>
        {role === 'fund_operations' && <form className="mt-5 grid gap-3 border-t border-slate-200 pt-4" onSubmit={(event) => {
          event.preventDefault()
          const data = new FormData(event.currentTarget)
          void request('POST', '/api/admin/fund-commitments', {
            holdingId: Number(data.get('holdingId')), commitmentAmount: String(data.get('commitmentAmount')),
            currencyCode: String(data.get('currencyCode')), commitmentDate: String(data.get('commitmentDate')),
            sourceReference: String(data.get('sourceReference')),
          })
        }}>
          <strong className="text-sm">Record an underlying fund commitment</strong>
          <select className="rounded-lg border border-slate-300 p-2.5" name="holdingId" required><option value="">Selected holding</option>{adminData.holdings.filter((holding) => holding.status !== 'exited').map((holding) => <option key={holding.id} value={holding.id}>{holding.master_fund_name} → {holding.underlying_fund_name}</option>)}</select>
          <div className="grid gap-3 sm:grid-cols-2"><input className="rounded-lg border border-slate-300 p-2.5" min="0.01" name="commitmentAmount" placeholder="Commitment amount" required step="0.01" type="number" /><input className="rounded-lg border border-slate-300 p-2.5" defaultValue="USD" maxLength={3} name="currencyCode" required /></div>
          <div className="grid gap-3 sm:grid-cols-2"><input className="rounded-lg border border-slate-300 p-2.5" defaultValue={dateValue()} name="commitmentDate" required type="date" /><input className="rounded-lg border border-slate-300 p-2.5" name="sourceReference" placeholder="Executed commitment/source ID" required /></div>
          <button className="w-fit rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={busy}>Record commitment draft</button>
        </form>}
        {role === 'fund_operations' && <div className="mt-4 space-y-2">{adminData.commitments.map((commitment) => <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 p-3 text-sm" key={commitment.id}>
          <span>{commitment.underlying_fund_name} · {money(commitment.commitment_amount, commitment.currency_code)} · {commitment.status}</span>
        </div>)}</div>
        }
        {role === 'fund_operations' && <form className="mt-4 grid gap-3 border-t border-slate-200 pt-4" onSubmit={(event) => {
          event.preventDefault()
          const data = new FormData(event.currentTarget)
          void request('POST', `/api/admin/fund-commitments/${Number(data.get('commitmentId'))}/events`, {
            eventType: String(data.get('eventType')), amount: String(data.get('amount')),
            currencyCode: String(data.get('currencyCode')), effectiveAt: new Date(String(data.get('effectiveAt'))).toISOString(),
            sourceReference: String(data.get('sourceReference')),
          })
        }}>
          <strong className="text-sm">Record an underlying capital event</strong>
          <select className="rounded-lg border border-slate-300 p-2.5" name="commitmentId" required><option value="">Approved commitment</option>{adminData.commitments.filter((commitment) => commitment.status === 'approved').map((commitment) => <option key={commitment.id} value={commitment.id}>{commitment.underlying_fund_name} · {commitment.commitment_amount} {commitment.currency_code}</option>)}</select>
          <div className="grid gap-3 sm:grid-cols-2"><select className="rounded-lg border border-slate-300 p-2.5" name="eventType"><option value="capital_call">Capital call</option><option value="capital_contributed">Capital contributed</option><option value="commitment_returned">Commitment returned</option></select><input className="rounded-lg border border-slate-300 p-2.5" min="0.01" name="amount" placeholder="Amount" required step="0.01" type="number" /></div>
          <div className="grid gap-3 sm:grid-cols-2"><input className="rounded-lg border border-slate-300 p-2.5" defaultValue="USD" maxLength={3} name="currencyCode" required /><input className="rounded-lg border border-slate-300 p-2.5" name="effectiveAt" required type="datetime-local" /></div>
          <input className="rounded-lg border border-slate-300 p-2.5" name="sourceReference" placeholder="Call/custody source reference" required />
          <button className="w-fit rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={busy}>Record event</button>
        </form>}
        {!!adminData.commitmentEvents.length && <div className="mt-4 border-t border-slate-200 pt-4"><strong className="text-sm">Recent underlying capital events</strong>{adminData.commitmentEvents.slice(0, 5).map((item) => <p className="mt-2 text-sm text-slate-600" key={item.id}>{item.event_type.replaceAll('_', ' ')} · {money(item.amount, item.currency_code)} · {item.effective_at} · {item.status} · source {item.source_reference}</p>)}</div>}
      </section>

      <section className="rounded-xl border border-slate-200 p-4">
        <h3 className="font-semibold text-slate-900">{role === 'fund_manager' ? 'Submit an asset valuation input' : 'Record expenses and liabilities'}</h3>
        {role === 'fund_manager' && <form className="mt-3 grid gap-3" onSubmit={(event) => {
          event.preventDefault()
          const data = new FormData(event.currentTarget)
          const inputType = String(data.get('inputType'))
          void request('POST', '/api/admin/fund-valuation-inputs', {
            masterFundId: Number(data.get('masterFundId')), inputType,
            holdingId: inputType === 'holding_value' ? Number(data.get('holdingId')) : null,
            lineItemKey: inputType === 'holding_value' ? '' : String(data.get('lineItemKey')),
            valueAmount: String(data.get('valueAmount')), currencyCode: String(data.get('currencyCode')),
            valuationAsOf: new Date(String(data.get('valuationAsOf'))).toISOString(),
            sourceName: String(data.get('sourceName')), sourceReference: String(data.get('sourceReference')),
          })
        }}>
          <select className="rounded-lg border border-slate-300 p-2.5" name="masterFundId" required><option value="">Master fund</option>{adminData.funds.filter((fund) => fund.fund_type === 'master').map((fund) => <option key={fund.id} value={fund.id}>{fund.name} ({fund.currency_code})</option>)}</select>
          <select className="rounded-lg border border-slate-300 p-2.5" name="inputType"><option value="holding_value">Underlying holding value</option><option value="cash_asset">Cash asset</option><option value="other_asset">Other asset</option></select>
          <select className="rounded-lg border border-slate-300 p-2.5" name="holdingId"><option value="">Holding (for underlying valuation)</option>{adminData.holdings.filter((holding) => holding.status === 'active').map((holding) => <option key={holding.id} value={holding.id}>{holding.master_fund_name} · {holding.underlying_fund_name}</option>)}</select>
          <input className="rounded-lg border border-slate-300 p-2.5" name="lineItemKey" placeholder="Stable cash/asset line key" />
          <div className="grid gap-3 sm:grid-cols-2"><input className="rounded-lg border border-slate-300 p-2.5" min="0" name="valueAmount" placeholder="Value" required type="number" step="0.01" /><input className="rounded-lg border border-slate-300 p-2.5" defaultValue="USD" maxLength={3} name="currencyCode" required /></div>
          <input className="rounded-lg border border-slate-300 p-2.5" name="valuationAsOf" required type="datetime-local" />
          <div className="grid gap-3 sm:grid-cols-2"><input className="rounded-lg border border-slate-300 p-2.5" name="sourceName" placeholder="Valuation source" required /><input className="rounded-lg border border-slate-300 p-2.5" name="sourceReference" placeholder="Source/reference ID" required /></div>
          <button className="w-fit rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={busy}>Submit for review</button>
        </form>}
        {role === 'fund_operations' && <form className="mt-3 grid gap-3" onSubmit={(event) => {
          event.preventDefault()
          const data = new FormData(event.currentTarget)
          void request('POST', '/api/admin/fund-expenses-liabilities', {
            masterFundId: Number(data.get('masterFundId')), entryType: String(data.get('entryType')),
            description: String(data.get('description')), amount: String(data.get('amount')),
            currencyCode: String(data.get('currencyCode')), effectiveAsOf: new Date(String(data.get('effectiveAsOf'))).toISOString(),
            dueDate: String(data.get('dueDate') ?? ''), sourceReference: String(data.get('sourceReference')),
          })
        }}>
          <strong className="text-sm">Submit an expense or liability</strong>
          <select className="rounded-lg border border-slate-300 p-2.5" name="masterFundId" required><option value="">Master fund</option>{adminData.funds.filter((fund) => fund.fund_type === 'master').map((fund) => <option key={fund.id} value={fund.id}>{fund.name}</option>)}</select>
          <div className="grid gap-3 sm:grid-cols-2"><select className="rounded-lg border border-slate-300 p-2.5" name="entryType"><option value="expense">Expense</option><option value="liability">Liability</option></select><input className="rounded-lg border border-slate-300 p-2.5" name="description" placeholder="Description" required /></div>
          <div className="grid gap-3 sm:grid-cols-2"><input className="rounded-lg border border-slate-300 p-2.5" min="0" name="amount" placeholder="Amount" required step="0.01" type="number" /><input className="rounded-lg border border-slate-300 p-2.5" defaultValue="USD" maxLength={3} name="currencyCode" required /></div>
          <input className="rounded-lg border border-slate-300 p-2.5" name="effectiveAsOf" required type="datetime-local" />
          <div className="grid gap-3 sm:grid-cols-2"><input className="rounded-lg border border-slate-300 p-2.5" name="dueDate" type="date" /><input className="rounded-lg border border-slate-300 p-2.5" name="sourceReference" placeholder="Source/reference ID" required /></div>
          <button className="w-fit rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={busy}>Submit for review</button>
        </form>}
      </section>

      {role === 'fund_manager' && <section className="rounded-xl border border-slate-200 p-4">
        <h3 className="font-semibold text-slate-900">Calculate and review NAV</h3>
        <label className="mt-3 block text-sm font-medium text-slate-700">Master fund
          <select className="mt-1 block w-full rounded-lg border border-slate-300 p-2.5" value={selectedFundId} onChange={(event) => { setSelectedFundId(event.target.value); setSelectedAssets([]); setSelectedAdjustments([]); setRevisionOfSnapshotId(''); setNavReportingDate(dateValue()) }}>
            <option value="">Select a fund</option>{adminData.funds.filter((fund) => fund.fund_type === 'master').map((fund) => <option key={fund.id} value={fund.id}>{fund.name}</option>)}
          </select>
        </label>
        {selectedFundId && <form className="mt-3 space-y-3" onSubmit={(event) => {
          event.preventDefault()
          const data = new FormData(event.currentTarget)
          void request('POST', `/api/admin/funds/${selectedFundId}/nav/calculate`, {
            reportingDate: String(data.get('reportingDate')),
            valuationAsOf: new Date(String(data.get('valuationAsOf'))).toISOString(),
            assetInputIds: selectedAssets, adjustmentIds: selectedAdjustments,
            revisionOfSnapshotId: revisionOfSnapshotId ? Number(revisionOfSnapshotId) : null,
          })
        }}>
          <label className="block text-sm text-slate-700">Reporting date<input className="mt-1 block w-full rounded-lg border border-slate-300 p-2.5" value={navReportingDate} name="reportingDate" onChange={(event) => setNavReportingDate(event.target.value)} required type="date" /></label>
          <label className="block text-sm text-slate-700">Revision of an existing snapshot (optional)
            <select className="mt-1 block w-full rounded-lg border border-slate-300 p-2.5" value={revisionOfSnapshotId} onChange={(event) => {
              const snapshotId = event.target.value
              setRevisionOfSnapshotId(snapshotId)
              const snapshot = revisionCandidates.find((item) => String(item.id) === snapshotId)
              if (snapshot) setNavReportingDate(snapshot.reporting_date)
            }}>
              <option value="">New reporting date</option>
              {revisionCandidates.map((snapshot) => <option key={snapshot.id} value={snapshot.id}>{snapshot.reporting_date} · revision {snapshot.revision_number} · {snapshot.status}</option>)}
            </select>
          </label>
          <label className="block text-sm text-slate-700">Valuation as of<input className="mt-1 block w-full rounded-lg border border-slate-300 p-2.5" name="valuationAsOf" required type="datetime-local" /></label>
          <div className="max-h-36 space-y-2 overflow-auto rounded-lg bg-slate-50 p-3"><strong className="text-sm">Approved asset sources</strong>{eligibleAssets.map((item) => <label className="flex items-center gap-2 text-sm" key={item.id}><input checked={selectedAssets.includes(item.id)} onChange={() => toggleSelection(selectedAssets, item.id, setSelectedAssets)} type="checkbox" />{item.line_item_key}: {money(item.value_amount, item.currency_code)} · {item.valuation_as_of}</label>)}{!eligibleAssets.length && <p className="text-sm text-slate-500">No approved asset inputs.</p>}</div>
          <div className="max-h-36 space-y-2 overflow-auto rounded-lg bg-slate-50 p-3"><strong className="text-sm">Approved balance-sheet liabilities</strong><p className="text-xs text-slate-500">Only liabilities reduce net assets here. Expense records are tracked separately and should not be deducted twice.</p>{eligibleAdjustments.map((item) => <label className="flex items-center gap-2 text-sm" key={item.id}><input checked={selectedAdjustments.includes(item.id)} onChange={() => toggleSelection(selectedAdjustments, item.id, setSelectedAdjustments)} type="checkbox" />{item.description}: {money(item.amount, item.currency_code)} · {item.effective_as_of}</label>)}{!eligibleAdjustments.length && <p className="text-sm text-slate-500">No approved liabilities.</p>}</div>
          <button className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={busy || !selectedAssets.length}>Calculate pending NAV</button>
        </form>}
        <div className="mt-4 space-y-2">{adminData.navSnapshots.map((snapshot) => <div className="rounded-lg border border-slate-200 p-3 text-sm" key={snapshot.id}>
          <div className="flex flex-wrap justify-between gap-2"><strong>{snapshot.fund_name} · {snapshot.reporting_date}</strong><span className="capitalize">{snapshot.status}</span></div>
          <p className="mt-1 text-slate-600">Revision {snapshot.revision_number} · {snapshot.calculation_version} · Net assets {money(snapshot.net_assets, snapshot.currency_code)} · NAV/unit {snapshot.nav_per_unit}</p>
          <p className="mt-1 text-xs text-slate-500">Prepared by {snapshot.submitted_by_clerk_user_id}; reviewed {snapshot.reviewed_at ? `by ${snapshot.reviewed_by_clerk_user_id} at ${new Date(snapshot.reviewed_at).toLocaleString()}` : 'pending approval'}{snapshot.supersedes_snapshot_id ? ` · revises snapshot ${snapshot.supersedes_snapshot_id}` : ''}</p>
          {snapshot.is_demo && <strong className="ml-2 rounded bg-amber-100 px-2 py-1 text-[10px] text-amber-900">DEMO</strong>}
        </div>)}</div>
      </section>}

      {role === 'fund_operations' && <AdminInvestorLedger data={adminData} investors={investors} busy={busy} request={request} />}
      {role === 'fund_operations' && <AdminReportsAndDistributions data={adminData} investors={investors} busy={busy} request={request} />}
    </div>
    <p className="mt-5 text-xs text-slate-500">{role === 'fund_manager' ? 'NAV is a manually prepared, traceable snapshot—not continuous or real-time pricing. A separate approver publishes it.' : 'Token and distribution previews are test-only operations. This workspace cannot approve NAV or distribution records.'}</p>
  </section>
}

function InvestorRecords({ data }: { data: InvestorData }) {
  return <div className="mt-6 grid gap-5 md:grid-cols-2">
    <section><h3 className="mb-2 font-semibold text-slate-900">Approved NAV history</h3>{!data.navHistory.length ? <p className="text-sm text-slate-500">No approved NAV snapshots are available for your fund units.</p> : data.navHistory.map((snapshot) => <article className="mb-2 rounded-lg border border-slate-200 p-3 text-sm" key={snapshot.id}><strong>{snapshot.fund_name} · {snapshot.reporting_date}</strong><p className="text-slate-600">NAV/unit {snapshot.nav_per_unit} {snapshot.currency_code} · net assets {money(snapshot.net_assets, snapshot.currency_code)}</p><p className="text-xs text-slate-500">Valuation as of {new Date(snapshot.valuation_as_of).toLocaleString()} · revision {snapshot.revision_number} · {snapshot.calculation_version}{snapshot.supersedes_snapshot_id ? ` · revises snapshot ${snapshot.supersedes_snapshot_id}` : ''}</p></article>)}</section>
    <section><h3 className="mb-2 font-semibold text-slate-900">Approved fund reports</h3>{!data.reports.length ? <p className="text-sm text-slate-500">No approved reports are available.</p> : data.reports.map((report) => <article className="mb-2 rounded-lg border border-slate-200 p-3" key={report.id}><strong className="text-sm">{report.title}</strong><p className="text-sm text-slate-600">{report.fund_name} · through {report.reporting_period_end}</p><p className="text-xs text-slate-500">Private document reference: {report.document_reference}</p></article>)}</section>
    <section><h3 className="mb-2 font-semibold text-slate-900">Capital and distribution records</h3>{data.capitalEvents.map((event, index) => <p className="mb-2 rounded-lg border border-slate-200 p-3 text-sm" key={`${event.event_type}-${event.effective_at}-${index}`}>{event.event_type.replaceAll('_', ' ')} · {money(event.amount, event.currency_code)} · {event.effective_at}</p>)}{data.distributionPreviews.map((item) => <p className="mb-2 rounded-lg border border-slate-200 p-3 text-sm" key={`${item.distribution_id}-${item.fund_name}`}><strong>Approved allocation · not a payment</strong><br />{item.fund_name} · {money(item.amount, item.currency_code)} · {item.distribution_date}<br />Approval: {item.status.replaceAll('_', ' ')} · local-chain record: {item.current_chain_status?.replaceAll('_', ' ') ?? 'not recorded'}</p>)}{!data.capitalEvents.length && !data.distributionPreviews.length && <p className="text-sm text-slate-500">No approved capital events or distribution allocations.</p>}</section>
  </div>
}

function AdminInvestorLedger({
  data, investors, busy, request,
}: {
  data: AdminData
  investors: Investor[]
  busy: boolean
  request: (method: string, path: string, body?: Record<string, unknown>) => Promise<void>
}) {
  return <section className="rounded-xl border border-slate-200 p-4">
    <h3 className="font-semibold text-slate-900">Subscription, capital, and unit ledger</h3>
    <div className="mt-3 space-y-2">{data.investorCommitments.map((commitment) => <div className="rounded-lg bg-slate-50 p-3 text-sm" key={commitment.id}>
      <div className="flex flex-wrap justify-between gap-2"><strong>{commitment.first_name} {commitment.last_name} · {commitment.fund_name}</strong><span className="capitalize">{commitment.status.replaceAll('_', ' ')}</span></div>
      <p className="text-slate-600">{money(commitment.requested_amount, commitment.currency_code)} · {commitment.email}</p>
      {commitment.is_demo && <strong className="mt-2 inline-block rounded bg-amber-100 px-2 py-1 text-[10px] text-amber-900">DEMO</strong>}
    </div>)}</div>
    <form className="mt-4 grid gap-3" onSubmit={(event) => {
      event.preventDefault()
      const form = event.currentTarget
      const data = new FormData(form)
      const fields: Record<string, string> = {}
      data.forEach((value, key) => { fields[key] = String(value) })
      void request('POST', '/api/admin/investor-capital-events', {
        ...fields, applicationId: Number(fields.applicationId), masterFundId: Number(fields.masterFundId),
        effectiveAt: new Date(fields.effectiveAt).toISOString(),
      })
    }}>
      <strong className="text-sm">Record externally evidenced capital event</strong>
      <select className="rounded-lg border border-slate-300 p-2.5" name="applicationId" required><option value="">Approved investor</option>{investors.map((investor) => <option key={investor.id} value={investor.id}>{investor.is_demo ? 'DEMO · ' : ''}{investor.first_name} {investor.last_name} · {investor.email}</option>)}</select>
      <select className="rounded-lg border border-slate-300 p-2.5" name="masterFundId" required><option value="">Master fund</option>{data.funds.filter((fund) => fund.fund_type === 'master').map((fund) => <option key={fund.id} value={fund.id}>{fund.name} · {fund.currency_code}</option>)}</select>
      <div className="grid gap-3 sm:grid-cols-2"><select className="rounded-lg border border-slate-300 p-2.5" name="eventType"><option value="capital_received">Capital received</option><option value="capital_returned">Capital returned</option></select><input className="rounded-lg border border-slate-300 p-2.5" min="0.01" name="amount" placeholder="Amount" required step="0.01" type="number" /></div>
      <div className="grid gap-3 sm:grid-cols-2"><input className="rounded-lg border border-slate-300 p-2.5" defaultValue="USD" maxLength={3} name="currencyCode" required /><input className="rounded-lg border border-slate-300 p-2.5" name="effectiveAt" required type="datetime-local" /></div>
      <input className="rounded-lg border border-slate-300 p-2.5" name="sourceReference" placeholder="Bank/custody reference" required />
      <button className="w-fit rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={busy}>Record capital event</button>
    </form>
    <form className="mt-5 grid gap-3 border-t border-slate-200 pt-4" onSubmit={(event) => {
      event.preventDefault()
      const form = event.currentTarget
      const data = new FormData(form)
      const fields: Record<string, string> = {}
      data.forEach((value, key) => { fields[key] = String(value) })
      void request('POST', '/api/admin/investor-units', {
        ...fields, applicationId: Number(fields.applicationId), masterFundId: Number(fields.masterFundId),
        effectiveAt: new Date(fields.effectiveAt).toISOString(),
      })
    }}>
      <strong className="text-sm">Record reconciled unit ledger entry</strong>
      <select className="rounded-lg border border-slate-300 p-2.5" name="applicationId" required><option value="">Approved investor</option>{investors.map((investor) => <option key={investor.id} value={investor.id}>{investor.is_demo ? 'DEMO · ' : ''}{investor.first_name} {investor.last_name} · {investor.email}</option>)}</select>
      <select className="rounded-lg border border-slate-300 p-2.5" name="masterFundId" required><option value="">Master fund</option>{data.funds.filter((fund) => fund.fund_type === 'master').map((fund) => <option key={fund.id} value={fund.id}>{fund.name}</option>)}</select>
      <div className="grid gap-3 sm:grid-cols-2"><select className="rounded-lg border border-slate-300 p-2.5" name="entryType"><option value="issue">Issue (positive)</option><option value="redeem">Redeem (negative)</option><option value="correction">Correction (+/-)</option></select><input className="rounded-lg border border-slate-300 p-2.5" name="unitsDelta" placeholder="Units delta (use minus for redemption)" required /></div>
      <input className="rounded-lg border border-slate-300 p-2.5" name="effectiveAt" required type="datetime-local" />
      <input className="rounded-lg border border-slate-300 p-2.5" name="sourceReference" placeholder="Reconciliation source/reference" required />
      <button className="w-fit rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={busy}>Post ledger entry</button>
    </form>
    {(data.capitalEvents.length > 0 || data.unitLedger.length > 0) && <div className="mt-5 space-y-2 border-t border-slate-200 pt-4">
      <strong className="text-sm">Recent investor financial events · review status</strong>
      {data.capitalEvents.slice(0, 5).map((event) => <p className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600" key={`capital-${event.id}`}>
        Capital {event.event_type.replaceAll('_', ' ')} · {event.first_name} {event.last_name} · {event.fund_name} · {money(event.amount, event.currency_code)} · {event.status} · effective {event.effective_at} · source {event.source_reference} · entered by {event.recorded_by_clerk_user_id} at {event.created_at}
      </p>)}
      {data.unitLedger.slice(0, 5).map((entry) => <p className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600" key={`unit-${entry.id}`}>
        Unit entry · {entry.first_name} {entry.last_name} · {entry.fund_name} · {entry.units_delta} units · {entry.status} · effective {entry.effective_at} · source {entry.source_reference} · entered by {entry.created_by_clerk_user_id} at {entry.created_at}
      </p>)}
    </div>}
  </section>
}

function AdminReportsAndDistributions({
  data, investors, busy, request,
}: {
  data: AdminData
  investors: Investor[]
  busy: boolean
  request: (method: string, path: string, body?: Record<string, unknown>) => Promise<void>
}) {
  return <section className="rounded-xl border border-slate-200 p-4">
    <h3 className="font-semibold text-slate-900">Reports and simulation previews</h3>
    <form className="mt-3 grid gap-3" onSubmit={(event) => {
      event.preventDefault()
      const form = event.currentTarget
      const data = new FormData(form)
      void request('POST', '/api/admin/fund-reports', {
        masterFundId: Number(data.get('masterFundId')), title: String(data.get('title')),
        periodStart: String(data.get('periodStart')), periodEnd: String(data.get('periodEnd')),
        documentReference: String(data.get('documentReference')),
      })
    }}>
      <strong className="text-sm">Submit a report for review</strong>
      <select className="rounded-lg border border-slate-300 p-2.5" name="masterFundId" required><option value="">Master fund</option>{data.funds.filter((fund) => fund.fund_type === 'master').map((fund) => <option key={fund.id} value={fund.id}>{fund.name}</option>)}</select>
      <input className="rounded-lg border border-slate-300 p-2.5" name="title" placeholder="Report title" required />
      <div className="grid gap-3 sm:grid-cols-2"><input className="rounded-lg border border-slate-300 p-2.5" name="periodStart" required type="date" /><input className="rounded-lg border border-slate-300 p-2.5" name="periodEnd" required type="date" /></div>
      <input className="rounded-lg border border-slate-300 p-2.5" name="documentReference" placeholder="Private document reference" required />
      <button className="w-fit rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={busy}>Submit report</button>
    </form>
    <div className="mt-4 space-y-2">{data.reports.filter((report) => report.status === 'pending').map((report) => <div className="flex flex-wrap justify-between gap-2 rounded-lg bg-slate-50 p-3 text-sm" key={report.id}>
      <span>{report.fund_name} · {report.title} · awaiting separate approval</span>{report.is_demo && <strong className="rounded bg-amber-100 px-2 py-1 text-[10px] text-amber-900">DEMO</strong>}
    </div>)}</div>

    <form className="mt-5 grid gap-3 border-t border-slate-200 pt-4" onSubmit={(event) => {
      event.preventDefault()
      const form = event.currentTarget
      const data = new FormData(form)
      void request('POST', '/api/admin/fund-distributions', {
        masterFundId: Number(data.get('masterFundId')), distributionDate: String(data.get('distributionDate')),
        currencyCode: String(data.get('currencyCode')), totalAmount: String(data.get('totalAmount')),
        sourceReference: String(data.get('sourceReference')),
      })
    }}>
      <strong className="text-sm">Prepare a manual distribution allocation</strong>
      <p className="text-xs text-slate-600">No allocation formula is configured. Enter only amounts calculated under an approved fund policy and include its source reference; this form does not calculate eligibility or payouts.</p>
      <select className="rounded-lg border border-slate-300 p-2.5" name="masterFundId" required><option value="">Master fund</option>{data.funds.filter((fund) => fund.fund_type === 'master' && fund.status === 'active').map((fund) => <option key={fund.id} value={fund.id}>{fund.name}</option>)}</select>
      <div className="grid gap-3 sm:grid-cols-2"><input className="rounded-lg border border-slate-300 p-2.5" defaultValue={dateValue()} name="distributionDate" required type="date" /><input className="rounded-lg border border-slate-300 p-2.5" defaultValue="USD" maxLength={3} name="currencyCode" required /></div>
      <input className="rounded-lg border border-slate-300 p-2.5" min="0.01" name="totalAmount" placeholder="Total amount" required step="0.01" type="number" />
      <input className="rounded-lg border border-slate-300 p-2.5" name="sourceReference" placeholder="Distribution source/reference" required />
      <button className="w-fit rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={busy}>Create distribution</button>
    </form>

    {data.distributions.filter((distribution) => ['draft', 'previewed', 'approved', 'recorded'].includes(distribution.status)).map((distribution) => <DistributionDraft key={distribution.id} distribution={distribution} funds={data.funds} investors={investors} demoChainEnabled={data.demoChainEnabled} busy={busy} request={request} />)}
    {data.funds.filter((fund) => fund.fund_type === 'master' && fund.token_symbol).map((fund) => <TokenPreview key={fund.id} fund={fund} investors={investors} busy={busy} request={request} />)}
    <LocalChainControls data={data} investors={investors} busy={busy} request={request} />
  </section>
}

function DistributionDraft({
  distribution, funds, investors, demoChainEnabled, busy, request,
}: {
  distribution: AdminData['distributions'][number]
  funds: Fund[]
  investors: Investor[]
  demoChainEnabled: boolean
  busy: boolean
  request: (method: string, path: string, body?: Record<string, unknown>) => Promise<void>
}) {
  const [applicationId, setApplicationId] = useState('')
  const [amount, setAmount] = useState('')
  const [sourceReference, setSourceReference] = useState('')
  const fundId = distribution.master_fund_id || funds.find((fund) => fund.name === distribution.fund_name)?.id
  return <div className="mt-4 rounded-lg border border-slate-200 p-3">
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm"><strong>{distribution.fund_name} · {money(distribution.total_amount, distribution.currency_code)} · {distribution.status.replaceAll('_', ' ')} {distribution.is_demo && <span className="rounded bg-amber-100 px-2 py-1 text-[10px] text-amber-900">DEMO</span>}</strong>
      {distribution.status === 'draft' && <button className="font-semibold text-emerald-800 underline" disabled={busy} onClick={() => void request('POST', `/api/admin/fund-distributions/${distribution.id}/preview`)}>Preview only</button>}
      {distribution.status === 'previewed' && <span className="text-xs text-amber-800">Awaiting separate approval</span>}
      {['approved', 'recorded'].includes(distribution.status) && <button className="font-semibold text-emerald-800 underline disabled:opacity-50" disabled={busy || !demoChainEnabled} onClick={() => {
        if (window.confirm('Verify or rebuild this approved allocation on the local test chain? This records an allocation only; no payment is made.')) {
          void request('POST', `/api/admin/fund-distributions/${distribution.id}/demo-chain`)
        }
      }}>{distribution.status === 'recorded' ? 'Verify / rebuild local allocation' : 'Record allocation on local chain'}</button>}
    </div>
    {['draft', 'previewed'].includes(distribution.status) && <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_1fr_1.2fr_auto]">
      <select className="rounded-lg border border-slate-300 p-2" value={applicationId} onChange={(event) => setApplicationId(event.target.value)}><option value="">Approved investor</option>{investors.map((investor) => <option key={investor.id} value={investor.id}>{investor.first_name} {investor.last_name}</option>)}</select>
      <input className="rounded-lg border border-slate-300 p-2" min="0.01" placeholder="Manual allocation" step="0.01" type="number" value={amount} onChange={(event) => setAmount(event.target.value)} />
      <input className="rounded-lg border border-slate-300 p-2" maxLength={300} placeholder="Allocation source/reference" required value={sourceReference} onChange={(event) => setSourceReference(event.target.value)} />
      <button className="rounded-lg border border-slate-300 px-3 py-2 text-sm" disabled={busy || !applicationId || !amount || !sourceReference.trim()} onClick={() => void request('POST', `/api/admin/fund-distributions/${distribution.id}/allocations`, { applicationId: Number(applicationId), amount, sourceReference: sourceReference.trim() })}>Add</button>
    </div>}
    {['approved', 'recorded'].includes(distribution.status) && <p className="mt-2 text-xs text-slate-500">Approved allocation record · no payment or transfer · current local-chain state can be reconciled after a reset.</p>}
    {!fundId && <p className="mt-2 text-xs text-red-700">The fund record could not be resolved; reload the workspace.</p>}
  </div>
}

function TokenPreview({
  fund, investors, busy, request,
}: {
  fund: Fund
  investors: Investor[]
  busy: boolean
  request: (method: string, path: string, body?: Record<string, unknown>) => Promise<void>
}) {
  const [applicationId, setApplicationId] = useState('')
  return <div className="mt-4 grid gap-2 rounded-lg bg-slate-50 p-3 sm:grid-cols-[1fr_auto]">
    <select className="rounded-lg border border-slate-300 p-2" value={applicationId} onChange={(event) => setApplicationId(event.target.value)}><option value="">Investor for {fund.name} token simulation</option>{investors.map((investor) => <option key={investor.id} value={investor.id}>{investor.first_name} {investor.last_name}</option>)}</select>
    <button className="rounded-lg border border-slate-300 px-3 py-2 text-sm" disabled={busy || !applicationId} onClick={() => void request('POST', `/api/admin/funds/${fund.id}/tokenization-preview`, { applicationId: Number(applicationId) })}>Create simulation preview</button>
    <p className="text-xs text-slate-500 sm:col-span-2">Configured token ratio: {fund.token_units_per_fund_unit} {fund.token_symbol} per fund unit. This does not mint tokens.</p>
  </div>
}

function LocalChainControls({
  data, investors, busy, request,
}: {
  data: AdminData
  investors: Investor[]
  busy: boolean
  request: (method: string, path: string, body?: Record<string, unknown>) => Promise<void>
}) {
  const [applicationId, setApplicationId] = useState('')
  const [walletAddress, setWalletAddress] = useState('')
  return <section className="rounded-xl border border-amber-200 bg-amber-50/60 p-4 xl:col-span-2">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><h3 className="font-semibold text-slate-900">Local token and distribution demo</h3><p className="mt-1 text-xs text-slate-600">Hardhat local chain · chain ID 31337 · no wallet keys or personal data are published.</p></div>
      <span className="rounded-full bg-white px-3 py-1 text-xs font-semibold text-slate-700">{data.demoChainEnabled ? 'Enabled by server configuration' : 'Disabled'}</span>
    </div>
    {!data.demoChainEnabled && <p className="mt-3 text-sm text-slate-600">Enable the local-only chain in the server environment and restart the API before assigning test wallets or recording operations.</p>}
    {data.demoChainEnabled && <>
      <form className="mt-4 grid gap-2 sm:grid-cols-[1fr_1.2fr_auto]" onSubmit={(event) => {
        event.preventDefault()
        void request('PUT', `/api/admin/investors/${applicationId}/demo-wallet`, { walletAddress })
        setWalletAddress('')
      }}>
        <select className="rounded-lg border border-slate-300 bg-white p-2" required value={applicationId} onChange={(event) => setApplicationId(event.target.value)}>
          <option value="">Approved investor</option>
          {investors.map((investor) => <option key={investor.id} value={investor.id}>{investor.first_name} {investor.last_name}</option>)}
        </select>
        <input aria-label="Local test wallet address" className="rounded-lg border border-slate-300 bg-white p-2 font-mono text-xs" pattern="0x[a-fA-F0-9]{40}" placeholder="0x local test wallet address" required value={walletAddress} onChange={(event) => setWalletAddress(event.target.value)} />
        <button className="rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={busy || !applicationId}>Assign demo wallet</button>
      </form>
      {!!data.demoWallets.length && <div className="mt-3 flex flex-wrap gap-2">{data.demoWallets.map((wallet) => <span className="rounded-lg bg-white px-3 py-2 text-xs text-slate-700" key={wallet.application_id}>{wallet.first_name} {wallet.last_name} · <code>{wallet.wallet_address}</code></span>)}</div>}
      <div className="mt-4 space-y-2">
        {data.unitLedger.filter((entry) => entry.status === 'approved' && data.funds.some((fund) => Number(fund.id) === Number(entry.master_fund_id) && fund.token_symbol)).map((entry) => {
          const operation = data.chainOperations.find((item) => Number(item.unit_ledger_entry_id) === Number(entry.id))
          return <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white p-3 text-xs" key={entry.id}>
            <span>{entry.first_name} {entry.last_name} · {entry.fund_name} · {entry.units_delta} approved fund units · {operation ? operation.status : 'not mirrored'}</span>
            <button className="font-semibold text-emerald-800 underline disabled:opacity-50" disabled={busy} onClick={() => void request('POST', `/api/admin/unit-ledger/${entry.id}/demo-chain`)}>{operation?.status === 'confirmed' ? 'Verify / rebuild mirror' : operation?.status === 'submitted' ? 'Check local transaction' : operation ? 'Retry local operation' : 'Mirror on local chain'}</button>
            {operation?.transaction_hash && <code className="break-all text-slate-500">{operation.transaction_hash}</code>}
          </div>
        })}
      </div>
      <div className="mt-4 border-t border-amber-200 pt-3">
        <strong className="text-xs text-slate-800">Rebuild current local-chain state</strong>
        <p className="mt-1 text-xs text-slate-600">Replays approved unit entries in effective-date order and previously approved allocation operations. It does not create payments.</p>
        <div className="mt-2 flex flex-wrap gap-2">{data.funds.filter((fund) => fund.fund_type === 'master' && fund.token_symbol).map((fund) => <button className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold disabled:opacity-50" key={fund.id} disabled={busy} onClick={() => {
          if (window.confirm(`Reconcile ${fund.name} on the current local test chain? Approved unit changes and previously approved allocation records may be replayed. No payment is made.`)) {
            void request('POST', `/api/admin/funds/${fund.id}/demo-chain/reconcile`)
          }
        }}>Reconcile {fund.name}</button>)}</div>
      </div>
      {!!data.chainOperations.length && <div className="mt-4 border-t border-amber-200 pt-3">
        <strong className="text-xs text-slate-800">Durable local-chain operations</strong>
        {data.chainOperations.map((operation) => <p className="mt-2 break-all text-xs text-slate-600" key={operation.operation_id}>
          {operation.action.replaceAll('_', ' ')} · {operation.status} · operation {operation.operation_id}
          {operation.transaction_hash ? ` · tx ${operation.transaction_hash}` : ''}
        </p>)}
      </div>}
    </>}
    <p className="mt-3 text-xs text-slate-600">Tokens are non-transferable local mirrors of approved unit-ledger entries, not proof of legal ownership or custody. Distribution calls record test allocations only; they do not pay investors or transfer assets.</p>
  </section>
}
