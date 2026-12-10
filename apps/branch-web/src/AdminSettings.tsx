import { useEffect, useState, type FormEvent } from 'react'

type Role = 'receptionist' | 'doctor' | 'admin'
type StaffUser = { id: string; email: string; fullName: string; role: Role; active: boolean }
type BranchSettings = { branchId: string; branchName: string; timezone: string }

const roles: Role[] = ['receptionist', 'doctor', 'admin']

export default function AdminSettings({ api, token, onBranchUpdate }: { api: string; token: string; onBranchUpdate: (settings: BranchSettings) => void }) {
  const [users, setUsers] = useState<StaffUser[]>([])
  const [branch, setBranch] = useState<BranchSettings>({ branchId: '', branchName: '', timezone: 'Asia/Colombo' })
  const [tab, setTab] = useState<'Staff' | 'Location'>('Staff')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')

  async function load() {
    setLoading(true)
    try {
      const headers = { Authorization: `Bearer ${token}` }
      const [staffResponse, branchResponse] = await Promise.all([
        fetch(`${api}/api/auth/users`, { headers }), fetch(`${api}/api/settings/branch`, { headers }),
      ])
      const staffData = await staffResponse.json()
      const branchData = await branchResponse.json()
      if (!staffResponse.ok || !branchResponse.ok) throw new Error(staffData.error ?? branchData.error ?? 'Settings could not be loaded.')
      setUsers(staffData); setBranch(branchData)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Settings could not be loaded.')
    } finally { setLoading(false) }
  }

  useEffect(() => { void load() }, [api, token])

  async function addStaff(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setNotice('')
    const formElement = event.currentTarget
    const form = new FormData(formElement)
    try {
      const response = await fetch(`${api}/api/auth/users`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullName: form.get('fullName'), email: form.get('email'), role: form.get('role'), password: form.get('password') }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Staff account could not be created.')
      setUsers(list => [...list, result].sort((a, b) => a.fullName.localeCompare(b.fullName)))
      formElement.reset(); setNotice('Staff account created.')
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Staff account could not be created.') }
    finally { setSaving(false) }
  }

  async function updateStaff(user: StaffUser, changes: Partial<Pick<StaffUser, 'role' | 'active'>>) {
    setNotice('')
    try {
      const response = await fetch(`${api}/api/auth/users/${user.id}`, {
        method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(changes),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Staff account could not be updated.')
      setUsers(list => list.map(item => item.id === user.id ? { ...item, ...changes } : item))
      setNotice('Staff account updated.')
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Staff account could not be updated.') }
  }

  async function saveBranch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setNotice('')
    const form = new FormData(event.currentTarget)
    const payload = { branchName: form.get('branchName'), timezone: form.get('timezone') }
    try {
      const response = await fetch(`${api}/api/settings/branch`, {
        method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Branch settings could not be saved.')
      setBranch(result); onBranchUpdate(result); setNotice('Branch settings saved.')
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Branch settings could not be saved.') }
    finally { setSaving(false) }
  }

  return <section className="panel settings-panel">
    <div className="settings-tabs"><button className={tab === 'Staff' ? 'selected' : ''} onClick={() => setTab('Staff')}>Staff accounts</button><button className={tab === 'Location' ? 'selected' : ''} onClick={() => setTab('Location')}>Branch location</button></div>
    {notice && <div className="settings-notice" role="status">{notice}<button onClick={() => setNotice('')} aria-label="Dismiss">×</button></div>}
    {loading ? <div className="settings-loading">Loading settings…</div> : tab === 'Staff' ? <>
      <div className="settings-intro"><div><h2>Staff accounts</h2><p>Manage who can sign in to this branch and the actions each role can perform.</p></div><span>{users.length} accounts</span></div>
      <div className="table-wrap"><table className="settings-table"><thead><tr><th>STAFF MEMBER</th><th>ROLE</th><th>ACCESS</th></tr></thead><tbody>{users.map(user => <tr key={user.id}><td><strong>{user.fullName}</strong><small>{user.email}</small></td><td><select value={user.role} onChange={e => void updateStaff(user, { role: e.target.value as Role })}>{roles.map(role => <option key={role} value={role}>{role}</option>)}</select></td><td><button className={`account-toggle ${user.active ? 'enabled' : ''}`} onClick={() => void updateStaff(user, { active: !user.active })}>{user.active ? 'Active' : 'Disabled'}</button></td></tr>)}</tbody></table>{users.length === 0 && <div className="empty">No staff accounts yet.</div>}</div>
      <form className="add-staff-form" onSubmit={addStaff}><div className="settings-subhead"><h3>Add staff account</h3><p>Passwords must be at least 12 characters.</p></div><div className="settings-form-grid"><label>Full name<input name="fullName" required maxLength={160} /></label><label>Email<input name="email" type="email" required maxLength={254} /></label><label>Role<select name="role" defaultValue="receptionist">{roles.map(role => <option key={role}>{role}</option>)}</select></label><label>Temporary password<input name="password" type="password" minLength={12} maxLength={200} required autoComplete="new-password" /></label></div><div className="settings-actions"><button type="submit" className="primary" disabled={saving}>{saving ? 'Creating…' : 'Create account'}</button></div></form>
    </> : <>
      <div className="settings-intro"><div><h2>Branch location</h2><p>This local server represents one branch location.</p></div></div>
      <form className="branch-settings-form" onSubmit={saveBranch}><label>Branch name<input name="branchName" value={branch.branchName} onChange={e => setBranch({ ...branch, branchName: e.target.value })} required maxLength={160} /></label><label>Time zone<select name="timezone" value={branch.timezone} onChange={e => setBranch({ ...branch, timezone: e.target.value })}><option value="Asia/Colombo">Asia/Colombo</option><option value="UTC">UTC</option><option value="Asia/Kolkata">Asia/Kolkata</option><option value="Asia/Dubai">Asia/Dubai</option><option value="Europe/London">Europe/London</option><option value="America/New_York">America/New_York</option></select></label><div className="branch-id">Branch ID <code>{branch.branchId}</code></div><div className="settings-actions"><button type="submit" className="primary" disabled={saving}>{saving ? 'Saving…' : 'Save location'}</button></div></form>
    </>}
  </section>
}
