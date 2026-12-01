import { useAuth } from '@clerk/react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { FiAlertCircle, FiArrowLeft, FiArrowRight, FiCheckCircle, FiSave } from 'react-icons/fi'

type Field = {
  id: string
  label: string
  type: 'text' | 'textarea' | 'select' | 'date' | 'checkbox'
  required: boolean
  helpText: string
  reason: string
  sensitive: boolean
  maxLength: number
  options?: { value: string; label: string }[]
}
type Section = { id: string; title: string; fields: Field[] }
type Disclosure = { id: string; title: string; version: string; href: string; required: boolean }
type Workflow = {
  key: string
  version: string
  title: string
  jurisdictionCode: string
  jurisdictionLabel: string
  masterFundId: number
  fundName: string
  investorTypes: ('individual' | 'organization')[]
  sections: { individual: Section[]; organization: Section[]; eligibility: Section[] }
  disclosures: Disclosure[]
  persona: { enabled: boolean }
  subscription: { enabled: boolean; agreementVersion: string | null }
  readiness: { ready: boolean; reasons: string[] }
}
type Application = {
  id: number
  status: 'draft' | 'submitted' | 'under_review' | 'more_information_required' | 'approved' | 'rejected'
  investor_kind: 'individual' | 'organization' | null
  workflow_key: string | null
  workflow_version: string | null
  application_answers: Record<string, string | boolean>
  acknowledged_documents: { id: string; version: string; acknowledgedAt: string }[]
}
type ApiError = { message?: string; errors?: string[] }
const apiUrl = import.meta.env.VITE_API_URL ?? 'http://localhost:3000'

export default function InvestorApplicationForm() {
  const { getToken } = useAuth()
  const [workflows, setWorkflows] = useState<Workflow[]>([])
  const [application, setApplication] = useState<Application | null>(null)
  const [investorKind, setInvestorKind] = useState<'individual' | 'organization' | ''>('')
  const [answers, setAnswers] = useState<Record<string, string | boolean>>({})
  const [acknowledgedIds, setAcknowledgedIds] = useState<string[]>([])
  const [activeStep, setActiveStep] = useState(0)
  const [message, setMessage] = useState('')
  const [messageIsError, setMessageIsError] = useState(false)
  const [errors, setErrors] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)

  const workflow = workflows[0] ?? null
  const sections = useMemo(() => {
    if (!workflow || !investorKind) return []
    return [...workflow.sections[investorKind], ...workflow.sections.eligibility]
  }, [investorKind, workflow])
  const steps = useMemo(() => [
    ...sections.map((section) => ({ id: section.id, title: section.title, section })),
    ...(workflow ? [{ id: 'disclosures', title: 'Disclosures', section: null }] : []),
  ], [sections, workflow])
  const editable = !application || ['draft', 'rejected', 'more_information_required'].includes(application.status)

  const load = useCallback(async () => {
    setMessage('')
    setMessageIsError(false)
    const token = await getToken()
    const [configResponse, applicationResponse] = await Promise.all([
      fetch(`${apiUrl}/api/investor/application/config`, { headers: { Authorization: `Bearer ${token}` } }),
      fetch(`${apiUrl}/api/investor/application`, { headers: { Authorization: `Bearer ${token}` } }),
    ])
    const [configBody, applicationBody]: [
      { workflows?: Workflow[]; message?: string },
      { application?: Application; message?: string },
    ] = await Promise.all([configResponse.json(), applicationResponse.json()])
    if (!configResponse.ok) throw new Error(configBody.message ?? 'Unable to load application requirements.')
    if (!applicationResponse.ok) throw new Error(applicationBody.message ?? 'Unable to load your application.')
    const nextApplication = applicationBody.application
    if (!nextApplication) throw new Error('Your application draft is not available.')
    setWorkflows(configBody.workflows ?? [])
    setApplication(nextApplication)
    setInvestorKind(nextApplication.investor_kind ?? '')
    setAnswers(nextApplication.application_answers ?? {})
    setAcknowledgedIds((nextApplication.acknowledged_documents ?? []).map(({ id }) => id))
  }, [getToken])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(load).catch((loadError: unknown) => {
      if (active) {
        setMessage(loadError instanceof Error ? loadError.message : 'Unable to load the application form.')
        setMessageIsError(true)
      }
    }).finally(() => {
      if (active) setLoading(false)
    })
    return () => { active = false }
  }, [load])

  async function saveDraft() {
    setBusy(true)
    setMessage('')
    setMessageIsError(false)
    setErrors([])
    try {
      const token = await getToken()
      const response = await fetch(`${apiUrl}/api/investor/application`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          investorKind,
          answers: workflow ? answers : {},
          acknowledgedDocumentIds: workflow ? acknowledgedIds : [],
        }),
      })
      const body: { application?: Application } & ApiError = await response.json()
      if (!response.ok) {
        setErrors(body.errors ?? [])
        throw new Error(body.message ?? 'Unable to save your draft.')
      }
      if (body.application) setApplication(body.application)
      setMessage('Draft saved. It has not been submitted for review.')
      return true
    } catch (saveError) {
      setMessage(saveError instanceof Error ? saveError.message : 'Unable to save your draft.')
      setMessageIsError(true)
      return false
    } finally {
      setBusy(false)
    }
  }

  async function submitApplication() {
    if (!workflow?.readiness.ready) return
    setBusy(true)
    setMessage('')
    setMessageIsError(false)
    setErrors([])
    try {
      const token = await getToken()
      const saveResponse = await fetch(`${apiUrl}/api/investor/application`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          investorKind,
          answers,
          acknowledgedDocumentIds: acknowledgedIds,
        }),
      })
      const saveBody: { application?: Application } & ApiError = await saveResponse.json()
      if (!saveResponse.ok) {
        setErrors(saveBody.errors ?? [])
        throw new Error(saveBody.message ?? 'Unable to save your application.')
      }
      const submitResponse = await fetch(`${apiUrl}/api/investor/application/submit`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      })
      const submitBody: { application?: Application } & ApiError = await submitResponse.json()
      if (!submitResponse.ok) {
        setErrors(submitBody.errors ?? [])
        throw new Error(submitBody.message ?? 'Unable to submit your application.')
      }
      await load()
      setMessage('Application submitted for staff review.')
    } catch (submitError) {
      setMessage(submitError instanceof Error ? submitError.message : 'Unable to submit your application.')
      setMessageIsError(true)
    } finally {
      setBusy(false)
    }
  }

  function chooseInvestorKind(kind: 'individual' | 'organization' | '') {
    if (kind !== investorKind && Object.keys(answers).length > 0
      && !window.confirm('Changing the applicant type clears answers from the previous type. Continue?')) return
    setInvestorKind(kind)
    setAnswers({})
    setActiveStep(0)
  }

  function setAnswer(field: Field, value: string | boolean) {
    setAnswers((current) => ({ ...current, [field.id]: value }))
  }

  const currentStep = steps[activeStep]
  const kindOptions = ([
    { value: 'individual', label: 'Individual' },
    { value: 'organization', label: 'Organization' },
  ] as const).filter((option) => !workflow || workflow.investorTypes.includes(option.value))

  return <section className="mb-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
    <div className="flex items-start justify-between gap-4">
      <div>
        <p className="text-[10px] font-bold tracking-widest text-slate-500">INVESTOR ONBOARDING</p>
        <h2 className="mt-1 text-lg font-semibold text-slate-900">Application and subscription journey</h2>
        <p className="mt-2 max-w-3xl text-sm leading-relaxed text-slate-600">Account signup is separate. Only fields configured for the selected, approved fund and jurisdiction workflow appear here. Investors apply to the fund; they do not choose underlying funds or portfolio companies.</p>
      </div>
      {application && <span className="shrink-0 rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold capitalize text-slate-700">{application.status.replaceAll('_', ' ')}</span>}
    </div>

    {message && <p className={`mt-4 flex items-start gap-2 rounded-lg border p-3 text-sm ${messageIsError || errors.length ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-blue-200 bg-blue-50 text-blue-900'}`} role={messageIsError || errors.length ? 'alert' : 'status'}><FiAlertCircle className="mt-0.5 shrink-0" />{message}</p>}
    {errors.length > 0 && <ul className="mt-2 list-disc space-y-1 pl-9 text-sm text-rose-800">{errors.map((error) => <li key={error}>{error}</li>)}</ul>}
    {loading ? <p className="py-8 text-center text-sm text-slate-500">Loading your application…</p> : <>
      {application?.workflow_key && !workflow && <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">The workflow used for this application is no longer active. Contact the portal team before changing workflow or continuing.</p>}
      {workflows.length === 0 && <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-relaxed text-amber-900">Workflow configuration is required. No jurisdiction-specific application rules, required fields, disclosure versions, or provider templates have been supplied. You may save your applicant type as a draft; submission, verification, and subscription actions remain unavailable.</p>}

      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <label className="block text-sm font-medium text-slate-700">Applicant type
          <select disabled={!editable} value={investorKind} onChange={(event) => chooseInvestorKind(event.target.value as 'individual' | 'organization' | '')} className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-100">
            <option value="">Select type</option>{kindOptions.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}
          </select>
        </label>
        <div className="self-end rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-700">
          <span className="block text-xs font-medium text-slate-500">Application workflow</span>
          <span>{workflow ? `${workflow.jurisdictionLabel} · ${workflow.fundName}` : 'Not configured'}</span>
        </div>
      </div>

      {workflow && <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed text-slate-700">
        <strong>{workflow.fundName}</strong> · {workflow.jurisdictionLabel} · configuration {workflow.version}.
        {workflow.persona.enabled ? ' Identity verification is configured to launch after submission.' : ' Identity verification is not enabled for this workflow.'}
        {workflow.subscription.enabled ? ` Subscription agreement version: ${workflow.subscription.agreementVersion}.` : ' Subscription document workflow is not enabled.'}
      </div>}
      {workflow && !workflow.readiness.ready && <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"><strong>Submission unavailable until configuration is complete:</strong><ul className="mt-2 list-disc space-y-1 pl-5">{workflow.readiness.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul></div>}

      {steps.length > 0 && <nav aria-label="Application progress" className="mt-6">
        <ol className="flex flex-wrap gap-2">{steps.map((step, index) => <li key={step.id}><button type="button" disabled={!editable} onClick={() => setActiveStep(index)} aria-current={index === activeStep ? 'step' : undefined} className={`rounded-full px-3 py-1.5 text-xs font-semibold ${index === activeStep ? 'bg-teal-900 text-white' : index < activeStep ? 'bg-teal-50 text-teal-900' : 'bg-slate-100 text-slate-600'}`}>{index + 1}. {step.title}</button></li>)}</ol>
      </nav>}

      {currentStep?.section && <div className="mt-5 space-y-4">
        {currentStep.section.fields.map((field) => <div key={field.id}>
          <label className="block text-sm font-medium text-slate-700" htmlFor={`application-${field.id}`}>{field.label}{field.required && <span className="ml-1 text-rose-700" aria-label="required">*</span>}</label>
          {field.type === 'checkbox' ? <label className="mt-2 flex items-start gap-2 text-sm text-slate-700">
            <input id={`application-${field.id}`} type="checkbox" checked={answers[field.id] === true} disabled={!editable} onChange={(event) => setAnswer(field, event.target.checked)} className="mt-1 accent-teal-800" />
            <span>{field.helpText || field.label}</span>
          </label> : field.type === 'textarea' ? <textarea id={`application-${field.id}`} rows={4} maxLength={field.maxLength} required={field.required} disabled={!editable} value={typeof answers[field.id] === 'string' ? answers[field.id] as string : ''} onChange={(event) => setAnswer(field, event.target.value)} className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-100 disabled:bg-slate-100" /> : field.type === 'select' ? <select id={`application-${field.id}`} required={field.required} disabled={!editable} value={typeof answers[field.id] === 'string' ? answers[field.id] as string : ''} onChange={(event) => setAnswer(field, event.target.value)} className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-100 disabled:bg-slate-100">
            <option value="">Select an option</option>{field.options?.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select> : <input id={`application-${field.id}`} type={field.type} maxLength={field.type === 'date' ? undefined : field.maxLength} required={field.required} disabled={!editable} value={typeof answers[field.id] === 'string' ? answers[field.id] as string : ''} onChange={(event) => setAnswer(field, event.target.value)} className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-100 disabled:bg-slate-100" />}
          {field.sensitive && <p className="mt-1.5 rounded-md bg-amber-50 p-2 text-xs text-amber-900">Sensitive information requested. Reason: {field.reason}</p>}
          {field.helpText && field.type !== 'checkbox' && <p className="mt-1 text-xs text-slate-500">{field.helpText}</p>}
        </div>)}
      </div>}

      {currentStep?.id === 'disclosures' && workflow && <div className="mt-5 space-y-3">
        <p className="text-sm leading-relaxed text-slate-600">Open each applicable document and acknowledge its exact version. Acknowledgements and versions are retained with the application for staff review.</p>
        {workflow.disclosures.map((document) => <div key={document.id} className="rounded-lg border border-slate-200 p-4">
          <a href={document.href} target="_blank" rel="noreferrer" className="font-semibold text-teal-900 underline underline-offset-2">{document.title}</a>
          <p className="mt-1 text-xs text-slate-500">Version {document.version}{document.required ? ' · Required' : ' · Optional'}</p>
          <label className="mt-3 flex items-start gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={acknowledgedIds.includes(document.id)} disabled={!editable} onChange={(event) => setAcknowledgedIds((current) => event.target.checked
              ? [...current, document.id]
              : current.filter((id) => id !== document.id))} className="mt-1 accent-teal-800" />
            <span>I acknowledge receiving and reviewing version {document.version}.</span>
          </label>
        </div>)}
      </div>}

      {editable && <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
        <div className="flex gap-2">
          {activeStep > 0 && <button type="button" onClick={() => setActiveStep((current) => Math.max(0, current - 1))} className="inline-flex items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700"><FiArrowLeft /> Back</button>}
          {activeStep < steps.length - 1 && <button type="button" disabled={!currentStep} onClick={() => setActiveStep((current) => Math.min(steps.length - 1, current + 1))} className="inline-flex items-center gap-2 rounded-lg bg-slate-800 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">Next <FiArrowRight /></button>}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy || !investorKind} onClick={() => void saveDraft()} className="inline-flex items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 disabled:opacity-50"><FiSave />{busy ? 'Saving…' : 'Save draft'}</button>
          {application?.status === 'draft' && workflow?.readiness.ready && <button type="button" disabled={busy || !investorKind} onClick={() => void submitApplication()} className="rounded-lg bg-amber-500 px-4 py-2 text-sm font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-50">{busy ? 'Submitting…' : 'Submit application'}</button>}
        </div>
      </div>}
      {!editable && <p className="mt-5 flex items-center gap-2 border-t border-slate-100 pt-4 text-sm text-slate-600"><FiCheckCircle className="text-teal-700" />This application is locked while it is under staff review or has been approved.</p>}
    </>}
  </section>
}
