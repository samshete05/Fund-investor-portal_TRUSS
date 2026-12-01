import { useAuth } from '@clerk/react'
import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'

const apiUrl = import.meta.env.VITE_API_URL ?? 'http://localhost:3000'
const staffRoles = ['fund_manager', 'fund_operations', 'compliance_reviewer', 'approver', 'auditor_readonly'] as const
type StaffRole = typeof staffRoles[number]
type Staff = { userId: string; role: StaffRole | 'platform_admin'; name: string; email: string | null }
type AssignmentData = {
  assignments: Array<{ id: number; application_id: number; reviewer_clerk_user_id: string; assigned_at: string; revoked_at: string | null; is_demo: boolean }>
  candidates: Array<{ application_id: number; status: string; created_at: string; is_demo: boolean }>
}

export default function StaffAdministration() {
  const { getToken } = useAuth()
  const [staff, setStaff] = useState<Staff[]>([])
  const [assignmentData, setAssignmentData] = useState<AssignmentData>({ assignments: [], candidates: [] })
  const [applicationId, setApplicationId] = useState('')
  const [reviewerUserId, setReviewerUserId] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const token = await getToken()
    const headers = { Authorization: `Bearer ${token}` }
    const [staffResponse, assignmentResponse] = await Promise.all([
      fetch(`${apiUrl}/api/platform/staff`, { headers }),
      fetch(`${apiUrl}/api/platform/compliance-assignments`, { headers }),
    ])
    const staffBody = await staffResponse.json() as { staff?: Staff[]; message?: string }
    const assignmentBody = await assignmentResponse.json() as AssignmentData & { message?: string }
    if (!staffResponse.ok) throw new Error(staffBody.message ?? 'Staff accounts could not be loaded.')
    if (!assignmentResponse.ok) throw new Error(assignmentBody.message ?? 'Reviewer assignments could not be loaded.')
    setStaff(staffBody.staff ?? [])
    setAssignmentData(assignmentBody)
  }, [getToken])

  useEffect(() => {
    void Promise.resolve().then(load).catch((loadError: unknown) => setError(loadError instanceof Error ? loadError.message : 'Platform settings could not be loaded.'))
  }, [load])

  async function updateRole(userId: string, role: StaffRole) {
    if (!window.confirm(`Change this staff member's workspace to ${role.replaceAll('_', ' ')}?`)) return
    setBusy(true); setError(''); setNotice('')
    try {
      const token = await getToken()
      const response = await fetch(`${apiUrl}/api/platform/staff/${encodeURIComponent(userId)}/role`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ role }),
      })
      const body = await response.json() as { message?: string }
      if (!response.ok) throw new Error(body.message ?? 'Staff role could not be changed.')
      setNotice('Staff role changed and the event was recorded.')
      await load()
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : 'Staff role could not be changed.')
    } finally {
      setBusy(false)
    }
  }

  async function assignReviewer(event: FormEvent) {
    event.preventDefault()
    setBusy(true); setError(''); setNotice('')
    try {
      const token = await getToken()
      const response = await fetch(`${apiUrl}/api/platform/compliance-assignments`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ applicationId: Number(applicationId), reviewerUserId }),
      })
      const body = await response.json() as { message?: string }
      if (!response.ok) throw new Error(body.message ?? 'Reviewer assignment could not be saved.')
      setNotice('Compliance case assignment recorded.')
      await load()
    } catch (assignError) {
      setError(assignError instanceof Error ? assignError.message : 'Reviewer assignment could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  return <section className="space-y-5">
    <div className="rounded-xl border border-slate-200 bg-white p-5">
      <h2 className="font-semibold text-slate-800">Staff access</h2>
      <p className="mt-1 text-xs text-slate-500">Platform administration does not grant investment, approval, or financial-record permissions. Platform-admin elevation is configured directly in Clerk by an authorized operator.</p>
      {staff.map((member) => <div key={member.userId} className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
        <div><strong className="text-sm text-slate-800">{member.name}</strong><p className="text-xs text-slate-500">{member.email ?? member.userId} · {member.role.replaceAll('_', ' ')}</p></div>
        {member.role !== 'platform_admin' && <select aria-label={`Role for ${member.name}`} className="rounded-lg border border-slate-300 p-2 text-sm" disabled={busy} value={member.role} onChange={(event) => {
          const nextRole = staffRoles.find((role) => role === event.target.value)
          if (nextRole) void updateRole(member.userId, nextRole)
        }}>{staffRoles.map((role) => <option key={role} value={role}>{role.replaceAll('_', ' ')}</option>)}</select>}
      </div>)}
      {!staff.length && <p className="mt-3 text-sm text-slate-500">No staff roles are assigned yet.</p>}
    </div>
    <div className="rounded-xl border border-slate-200 bg-white p-5">
      <h2 className="font-semibold text-slate-800">Assigned compliance cases</h2>
      <form className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_auto]" onSubmit={(event) => void assignReviewer(event)}>
        <label className="text-xs font-medium text-slate-700">Application
          <select required className="mt-1 block w-full rounded-lg border border-slate-300 p-2.5" value={applicationId} onChange={(event) => setApplicationId(event.target.value)}><option value="">Select applicant case</option>{assignmentData.candidates.map((candidate) => <option key={candidate.application_id} value={candidate.application_id}>{candidate.is_demo ? 'DEMO · ' : ''}Case {candidate.application_id} · {candidate.status}</option>)}</select>
        </label>
        <label className="text-xs font-medium text-slate-700">Reviewer
          <select required className="mt-1 block w-full rounded-lg border border-slate-300 p-2.5" value={reviewerUserId} onChange={(event) => setReviewerUserId(event.target.value)}><option value="">Select compliance reviewer</option>{staff.filter(({ role }) => role === 'compliance_reviewer').map((member) => <option key={member.userId} value={member.userId}>{member.name}</option>)}</select>
        </label>
        <button disabled={busy} className="self-end rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">Assign case</button>
      </form>
      {assignmentData.assignments.map((assignment) => <p key={assignment.id} className="mt-3 border-t border-slate-100 pt-3 text-xs text-slate-600">{assignment.is_demo && <strong className="mr-2 rounded bg-amber-100 px-2 py-1 text-[10px] text-amber-900">DEMO</strong>}Application {assignment.application_id} · reviewer {assignment.reviewer_clerk_user_id} · {assignment.revoked_at ? 'assignment closed' : 'active'}</p>)}
    </div>
    {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">{error}</p>}
    {notice && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">{notice}</p>}
  </section>
}
