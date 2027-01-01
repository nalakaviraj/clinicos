import { useEffect, useState, type FormEvent } from 'react'

type Role = 'receptionist' | 'doctor' | 'admin'
type StaffUser = { id: string; email: string; fullName: string; role: Role; active: boolean }
type Laboratory = { id: string; name: string; agentName: string; phone: string; isActive: boolean; version: number }
type BranchService = { id: string; name: string; code: string | null; price: number; isActive: boolean; version: number }
type BranchSettings = { branchId: string; branchName: string; timezone: string }
type MedicineSyncStatus = { configured: boolean; sourceHost: string | null; lastSyncedAt: string | null; medicationCount: number; lastStatus: 'success' | 'failed' | null; lastError: string | null }
type RemoteSyncStatus = { configured: boolean; remoteHost: string | null; pending: number; inFlight: number; delivered: number; blocked: number; lastDeliveredAt: string | null; lastError: string | null }
type PermissionDefinition = { key: string; label: string }
type GroupPermissions = { role: 'receptionist' | 'doctor'; permissions: Record<string, boolean> }
type PermissionSettings = { definitions: PermissionDefinition[]; groups: GroupPermissions[]; adminFixed: boolean }

const roles: Role[] = ['receptionist', 'doctor', 'admin']

export default function AdminSettings({ api, token, onBranchUpdate }: { api: string; token: string; onBranchUpdate: (settings: BranchSettings) => void }) {
  const [users, setUsers] = useState<StaffUser[]>([])
  const [laboratories, setLaboratories] = useState<Laboratory[]>([])
  const [services, setServices] = useState<BranchService[]>([])
  const [editingService, setEditingService] = useState<BranchService | null>(null)
  const [editingLaboratory, setEditingLaboratory] = useState<Laboratory | null>(null)
  const [branch, setBranch] = useState<BranchSettings>({ branchId: '', branchName: '', timezone: 'Asia/Colombo' })
  const [tab, setTab] = useState<'Staff' | 'Permissions' | 'Location' | 'Laboratories' | 'Services' | 'Medicines' | 'Cloud sync'>('Staff')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [medicineSync, setMedicineSync] = useState<MedicineSyncStatus | null>(null)
  const [remoteSync, setRemoteSync] = useState<RemoteSyncStatus | null>(null)
  const [remoteSyncUpdatedAt, setRemoteSyncUpdatedAt] = useState<Date | null>(null)
  const [remoteSyncUnavailable, setRemoteSyncUnavailable] = useState(false)
  const [permissionSettings, setPermissionSettings] = useState<PermissionSettings | null>(null)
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

  async function loadMedicineSync() {
    try {
      const response = await fetch(`${api}/api/settings/medicine-sync`, { headers: { Authorization: `Bearer ${token}` } })
      if (response.ok) setMedicineSync(await response.json())
    } catch { /* The rest of branch settings can still be used while catalogue status is unavailable. */ }
  }

  async function loadRemoteSync() {
    try {
      const response = await fetch(`${api}/api/settings/remote-sync`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) })
      if (!response.ok) throw new Error('Branch server did not return sync status.')
      setRemoteSync(await response.json())
      setRemoteSyncUpdatedAt(new Date())
      setRemoteSyncUnavailable(false)
    } catch { setRemoteSyncUnavailable(true) }
  }

  async function loadPermissions() {
    try {
      const response = await fetch(`${api}/api/settings/permissions`, { headers: { Authorization: `Bearer ${token}` } })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Group permissions could not be loaded.')
      setPermissionSettings(result)
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Group permissions could not be loaded.') }
  }

  async function savePermissions(role: 'receptionist' | 'doctor', permissions: Record<string, boolean>) {
    setSaving(true); setNotice('')
    try {
      const response = await fetch(`${api}/api/settings/permissions`, {
        method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ role, permissions }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Group permissions could not be saved.')
      setPermissionSettings(current => current ? { ...current, groups: current.groups.map(group => group.role === role ? { ...group, permissions: result.permissions } : group) } : current)
      setNotice(`${role === 'doctor' ? 'Doctor' : 'Receptionist'} group permissions saved.`)
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Group permissions could not be saved.') }
    finally { setSaving(false) }
  }

  useEffect(() => { void load(); void loadMedicineSync() }, [api, token])
  useEffect(() => {
    if (tab !== 'Cloud sync') return
    void loadRemoteSync()
    const timer = window.setInterval(() => void loadRemoteSync(), 10_000)
    return () => window.clearInterval(timer)
  }, [api, token, tab])

  async function retryBlockedEvents() {
    setSaving(true); setNotice('')
    try {
      const response = await fetch(`${api}/api/settings/remote-sync/retry-blocked`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Blocked events could not be retried.')
      setNotice(`${result.retried} blocked events returned to the delivery queue.`)
      await loadRemoteSync()
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Blocked events could not be retried.') }
    finally { setSaving(false) }
  }

  async function syncMedicines() {
    setSyncing(true); setNotice('')
    try {
      const response = await fetch(`${api}/api/settings/medicine-sync`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Medicine catalogue sync failed.')
      setNotice(`${result.medicationCount} medicines are available from Billing.`)
      await loadMedicineSync()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Medicine catalogue sync failed.')
      await loadMedicineSync()
    } finally { setSyncing(false) }
  }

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

  async function loadLaboratories() {
    try {
      const response = await fetch(`${api}/api/settings/laboratories`, { headers: { Authorization: `Bearer ${token}` } })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Laboratories could not be loaded.')
      setLaboratories(result)
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Laboratories could not be loaded.') }
  }

  async function saveLaboratory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setNotice('')
    const formElement = event.currentTarget
    const form = new FormData(formElement)
    const details = { name: form.get('name'), agentName: form.get('agentName'), phone: form.get('phone') }
    const current = editingLaboratory
    try {
      const response = await fetch(current ? `${api}/api/settings/laboratories/${current.id}` : `${api}/api/settings/laboratories`, {
        method: current ? 'PATCH' : 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(current ? { ...details, isActive: current.isActive, version: current.version } : details),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Laboratory could not be saved.')
      setLaboratories(list => current ? list.map(item => item.id === current.id ? result : item).sort((a, b) => Number(b.isActive) - Number(a.isActive) || a.name.localeCompare(b.name)) : [...list, result].sort((a, b) => a.name.localeCompare(b.name)))
      setEditingLaboratory(null); formElement.reset()
      setNotice(current ? 'Laboratory details saved.' : 'Laboratory added.')
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Laboratory could not be saved.') }
    finally { setSaving(false) }
  }

  async function toggleLaboratory(laboratory: Laboratory) {
    setSaving(true); setNotice('')
    try {
      const response = await fetch(`${api}/api/settings/laboratories/${laboratory.id}`, {
        method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: laboratory.name, agentName: laboratory.agentName, phone: laboratory.phone, isActive: !laboratory.isActive, version: laboratory.version }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Laboratory status could not be changed.')
      setLaboratories(list => list.map(item => item.id === laboratory.id ? result : item).sort((a, b) => Number(b.isActive) - Number(a.isActive) || a.name.localeCompare(b.name)))
      if (editingLaboratory?.id === laboratory.id) setEditingLaboratory(result)
      setNotice(result.isActive ? 'Laboratory activated.' : 'Laboratory deactivated.')
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Laboratory status could not be changed.') }
    finally { setSaving(false) }
  }

  async function loadServices() {
    try {
      const response = await fetch(`${api}/api/settings/services`, { headers: { Authorization: `Bearer ${token}` } })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Services could not be loaded.')
      setServices(result)
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Services could not be loaded.') }
  }

  async function saveService(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setNotice('')
    const form = new FormData(event.currentTarget)
    const body = { name: form.get('name'), code: form.get('code'), price: Number(form.get('price')), isActive: form.get('isActive') === 'on' }
    const current = editingService
    try {
      const response = await fetch(current ? `${api}/api/settings/services/${current.id}` : `${api}/api/settings/services`, {
        method: current ? 'PATCH' : 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(current ? { ...body, version: current.version } : body),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Service could not be saved.')
      setServices(list => current ? list.map(item => item.id === current.id ? result : item).sort((a, b) => Number(b.isActive) - Number(a.isActive) || a.name.localeCompare(b.name)) : [...list, result].sort((a, b) => a.name.localeCompare(b.name)))
      setEditingService(null); setNotice(current ? 'Service updated.' : 'Service added.')
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Service could not be saved.') }
    finally { setSaving(false) }
  }

  async function toggleService(service: BranchService) {
    setSaving(true); setNotice('')
    try {
      const response = await fetch(`${api}/api/settings/services/${service.id}`, {
        method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: service.name, code: service.code, price: service.price, isActive: !service.isActive, version: service.version }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Service status could not be changed.')
      setServices(list => list.map(item => item.id === service.id ? result : item).sort((a, b) => Number(b.isActive) - Number(a.isActive) || a.name.localeCompare(b.name)))
      if (editingService?.id === service.id) setEditingService(result)
      setNotice(result.isActive ? 'Service activated.' : 'Service deactivated.')
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Service status could not be changed.') }
    finally { setSaving(false) }
  }

  return <section className="panel settings-panel">
    <div className="settings-tabs"><button className={tab === 'Staff' ? 'selected' : ''} onClick={() => setTab('Staff')}>Staff accounts</button><button className={tab === 'Permissions' ? 'selected' : ''} onClick={() => { setTab('Permissions'); void loadPermissions() }}>Group permissions</button><button className={tab === 'Location' ? 'selected' : ''} onClick={() => setTab('Location')}>Branch location</button><button className={tab === 'Laboratories' ? 'selected' : ''} onClick={() => { setTab('Laboratories'); void loadLaboratories() }}>Laboratories</button><button className={tab === 'Services' ? 'selected' : ''} onClick={() => { setTab('Services'); void loadServices() }}>Services</button><button className={tab === 'Medicines' ? 'selected' : ''} onClick={() => setTab('Medicines')}>Medicine sync</button><button className={tab === 'Cloud sync' ? 'selected' : ''} onClick={() => setTab('Cloud sync')}>Cloud sync</button></div>
    {notice && <div className="settings-notice" role="status">{notice}<button onClick={() => setNotice('')} aria-label="Dismiss">×</button></div>}
    {loading ? <div className="settings-loading">Loading settings…</div> : tab === 'Staff' ? <>
      <div className="settings-intro"><div><h2>Staff accounts</h2><p>Manage who can sign in to this branch and the actions each role can perform.</p></div><span>{users.length} accounts</span></div>
      <div className="table-wrap"><table className="settings-table"><thead><tr><th>STAFF MEMBER</th><th>ROLE</th><th>ACCESS</th></tr></thead><tbody>{users.map(user => <tr key={user.id}><td><strong>{user.fullName}</strong><small>{user.email}</small></td><td><select value={user.role} onChange={e => void updateStaff(user, { role: e.target.value as Role })}>{roles.map(role => <option key={role} value={role}>{role}</option>)}</select></td><td><button className={`account-toggle ${user.active ? 'enabled' : ''}`} onClick={() => void updateStaff(user, { active: !user.active })}>{user.active ? 'Active' : 'Disabled'}</button></td></tr>)}</tbody></table>{users.length === 0 && <div className="empty">No staff accounts yet.</div>}</div>
      <form className="add-staff-form" onSubmit={addStaff}><div className="settings-subhead"><h3>Add staff account</h3><p>Passwords must be at least 12 characters.</p></div><div className="settings-form-grid"><label>Full name<input name="fullName" required maxLength={160} /></label><label>Email<input name="email" type="email" required maxLength={254} /></label><label>Role<select name="role" defaultValue="receptionist">{roles.map(role => <option key={role}>{role}</option>)}</select></label><label>Temporary password<input name="password" type="password" minLength={12} maxLength={200} required autoComplete="new-password" /></label></div><div className="settings-actions"><button type="submit" className="primary" disabled={saving}>{saving ? 'Creating…' : 'Create account'}</button></div></form>
    </> : tab === 'Permissions' ? <div className="role-permissions"><div className="settings-intro"><div><h2>Group permissions</h2><p>Choose which branch workspaces and actions each staff group can use. Changes apply to the next request.</p></div></div><div className="permission-admin-note"><strong>Administrator</strong><span>Full access to all branch settings and workspaces. This group is fixed to protect administrator access.</span></div>{permissionSettings?.definitions ? <div className="permission-groups">{permissionSettings.groups.map(group => <div className="permission-group" key={group.role}><div className="permission-group-head"><div><h3>{group.role === 'doctor' ? 'Doctor' : 'Receptionist'}</h3><p>Default permissions can be adjusted for this branch.</p></div><button type="button" className="secondary" disabled={saving} onClick={() => void savePermissions(group.role, group.permissions)}>{saving ? 'Saving…' : 'Save permissions'}</button></div><div className="permission-list">{permissionSettings.definitions.map(permission => <label className="permission-row" key={permission.key}><span><strong>{permission.label}</strong><small>{permission.key}</small></span><input type="checkbox" checked={group.permissions[permission.key] === true} onChange={event => setPermissionSettings(current => current ? { ...current, groups: current.groups.map(item => item.role === group.role ? { ...item, permissions: { ...item.permissions, [permission.key]: event.target.checked } } : item) } : current)} /></label>)}</div></div>)}</div> : <div className="settings-loading">Loading group permissions…</div>}</div> : tab === 'Location' ? <>
      <div className="settings-intro"><div><h2>Branch location</h2><p>This local server represents one branch location.</p></div></div>
      <form className="branch-settings-form" onSubmit={saveBranch}><label>Branch name<input name="branchName" value={branch.branchName} onChange={e => setBranch({ ...branch, branchName: e.target.value })} required maxLength={160} /></label><label>Time zone<select name="timezone" value={branch.timezone} onChange={e => setBranch({ ...branch, timezone: e.target.value })}><option value="Asia/Colombo">Asia/Colombo</option><option value="UTC">UTC</option><option value="Asia/Kolkata">Asia/Kolkata</option><option value="Asia/Dubai">Asia/Dubai</option><option value="Europe/London">Europe/London</option><option value="America/New_York">America/New_York</option></select></label><div className="branch-id">Branch ID <code>{branch.branchId}</code></div><div className="settings-actions"><button type="submit" className="primary" disabled={saving}>{saving ? 'Saving…' : 'Save location'}</button></div></form>
    </> : tab === 'Laboratories' ? <div><div className="settings-intro"><div><h2>Laboratories</h2><p>Manage laboratories available to this branch. Deactivate a lab when it should no longer appear in registration.</p></div><span>{laboratories.length} labs</span></div><div className="table-wrap"><table className="settings-table"><thead><tr><th>LABORATORY</th><th>CONTACT PERSON</th><th>PHONE</th><th>STATUS</th><th>ACTION</th></tr></thead><tbody>{laboratories.map(lab => <tr key={lab.id}><td><strong>{lab.name}</strong></td><td>{lab.agentName}</td><td>{lab.phone}</td><td><span className={`account-toggle ${lab.isActive ? 'enabled' : ''}`}>{lab.isActive ? 'Active' : 'Inactive'}</span></td><td><button className="secondary" type="button" onClick={() => setEditingLaboratory(lab)}>Edit</button> <button className="account-toggle" type="button" disabled={saving} onClick={() => void toggleLaboratory(lab)}>{lab.isActive ? 'Deactivate' : 'Activate'}</button></td></tr>)}</tbody></table>{laboratories.length === 0 && <div className="empty">No laboratories have been added.</div>}</div><form className="add-staff-form" onSubmit={saveLaboratory}><div className="settings-subhead"><h3>{editingLaboratory ? `Edit ${editingLaboratory.name}` : 'Add laboratory'}</h3><p>Name and contact person are required. Use a valid Sri Lankan phone number in 0XXXXXXXXX format.</p></div><div className="settings-form-grid"><label>Laboratory name<input key={editingLaboratory?.id ?? 'new-name'} name="name" defaultValue={editingLaboratory?.name ?? ''} required maxLength={191} /></label><label>Contact person<input key={editingLaboratory?.id ?? 'new-agent'} name="agentName" defaultValue={editingLaboratory?.agentName ?? ''} required maxLength={191} /></label><label>Phone<input key={editingLaboratory?.id ?? 'new-phone'} name="phone" defaultValue={editingLaboratory?.phone ?? ''} required pattern="0[1-9][0-9]{8}" maxLength={10} /></label></div><div className="settings-actions">{editingLaboratory && <button type="button" className="secondary" onClick={() => setEditingLaboratory(null)}>Cancel edit</button>}<button type="submit" className="primary" disabled={saving}>{saving ? 'Saving…' : editingLaboratory ? 'Save laboratory' : 'Add laboratory'}</button></div></form><p className="medicine-sync-footnote">Labs cannot be deleted because existing patient registrations may refer to them. Use Deactivate to stop new selection while preserving history.</p></div> : tab === 'Services' ? <div><div className="settings-intro"><div><h2>Services</h2><p>Maintain branch service names and prices available to doctors during consultation.</p></div><span>{services.filter(service => service.isActive).length} active</span></div><div className="table-wrap"><table className="settings-table"><thead><tr><th>SERVICE</th><th>CODE</th><th>PRICE</th><th>STATUS</th><th>ACTION</th></tr></thead><tbody>{services.map(service => <tr key={service.id}><td><strong>{service.name}</strong></td><td>{service.code ?? '—'}</td><td>Rs {service.price.toFixed(2)}</td><td><span className={`account-toggle ${service.isActive ? 'enabled' : ''}`}>{service.isActive ? 'Active' : 'Inactive'}</span></td><td><button className="secondary" type="button" onClick={() => setEditingService(service)}>Edit</button> <button className="account-toggle" type="button" disabled={saving} onClick={() => void toggleService(service)}>{service.isActive ? 'Deactivate' : 'Activate'}</button></td></tr>)}</tbody></table>{services.length === 0 && <div className="empty">No services configured for this branch.</div>}</div><form className="add-staff-form" onSubmit={saveService}><div className="settings-subhead"><h3>{editingService ? `Edit ${editingService.name}` : 'Add service'}</h3><p>Price is in rupees. Existing consultation items keep their saved price when the catalogue changes.</p></div><div className="settings-form-grid"><label>Service name<input key={editingService?.id ?? 'new-service-name'} name="name" defaultValue={editingService?.name ?? ''} required maxLength={191} /></label><label>Code <small>Optional</small><input key={editingService?.id ?? 'new-service-code'} name="code" defaultValue={editingService?.code ?? ''} maxLength={64} /></label><label>Price (Rs)<input key={editingService?.id ?? 'new-service-price'} name="price" type="number" min="0" max="1000000" step="0.01" defaultValue={editingService?.price ?? ''} required /></label><label className="permission-row"><span>Active</span><input key={editingService?.id ?? 'new-service-active'} name="isActive" type="checkbox" defaultChecked={editingService?.isActive ?? true} /></label></div><div className="settings-actions">{editingService && <button type="button" className="secondary" onClick={() => setEditingService(null)}>Cancel edit</button>}<button type="submit" className="primary" disabled={saving}>{saving ? 'Saving…' : editingService ? 'Save service' : 'Add service'}</button></div></form></div> : tab === 'Medicines' ? <div className="medicine-sync-settings"><div className="settings-intro"><div><h2>Medicine catalogue sync</h2><p>Billing is the source of truth for medicine names, prices, and branch stock. Sync imports an active local snapshot for doctor lookup.</p></div></div><div className="medicine-sync-grid"><div className="medicine-sync-card"><span>SYNC STATUS</span><strong className={medicineSync?.lastStatus === 'success' ? 'sync-ok' : medicineSync?.lastStatus === 'failed' ? 'sync-failed' : ''}>{medicineSync?.lastStatus ?? 'Not synced'}</strong><small>{medicineSync?.lastSyncedAt ? new Date(medicineSync.lastSyncedAt).toLocaleString('en-LK') : 'No successful sync yet'}</small></div><div className="medicine-sync-card"><span>LOCAL MEDICINES</span><strong>{medicineSync?.medicationCount ?? 0}</strong><small>Active products in this branch catalogue</small></div><div className="medicine-sync-card"><span>BILLING SOURCE</span><strong>{medicineSync?.configured ? 'Connected' : 'Not configured'}</strong><small>{medicineSync?.sourceHost ?? 'Set connection on the branch server'}</small></div></div>{medicineSync?.lastError && <div className="medicine-sync-error">Latest sync error: {medicineSync.lastError}</div>}<div className="settings-actions"><button type="button" className="primary" onClick={() => void syncMedicines()} disabled={syncing || !medicineSync?.configured}>{syncing ? 'Syncing medicines…' : 'Sync medicines now'}</button></div><p className="medicine-sync-footnote">The branch catalogue remains available offline between syncs. Failed or empty feeds leave the last successful catalogue in place.</p></div> : <div className="remote-sync-settings"><div className="settings-intro"><div><h2>Branch to remote sync</h2><p>Clinical events stay in the branch outbox until the remote server acknowledges their event ID.</p><small>{remoteSyncUnavailable ? 'Branch sync status unavailable; trying again automatically.' : remoteSyncUpdatedAt ? `Updated ${remoteSyncUpdatedAt.toLocaleTimeString('en-LK')} · refreshes every 10 seconds` : 'Loading branch sync status…'}</small></div><button className="secondary" type="button" onClick={() => void loadRemoteSync()}>Refresh status</button></div><div className="medicine-sync-grid"><div className="medicine-sync-card"><span>REMOTE SERVER</span><strong>{remoteSync?.configured ? 'Configured' : 'Not configured'}</strong><small>{remoteSync?.remoteHost ?? 'Set remote connection on the branch server'}</small></div><div className="medicine-sync-card"><span>PENDING / SENDING</span><strong>{remoteSync?.pending ?? 0} / {remoteSync?.inFlight ?? 0}</strong><small>Events waiting or being delivered</small></div><div className="medicine-sync-card"><span>DELIVERED / BLOCKED</span><strong>{remoteSync?.delivered ?? 0} / {remoteSync?.blocked ?? 0}</strong><small>{remoteSync?.lastDeliveredAt ? `Last acknowledgement ${new Date(remoteSync.lastDeliveredAt).toLocaleString('en-LK')}` : 'No event acknowledged yet'}</small></div></div>{remoteSync?.lastError && <div className="medicine-sync-error">Latest delivery error: {remoteSync.lastError}</div>}<div className="settings-actions"><button type="button" className="primary" onClick={() => void retryBlockedEvents()} disabled={saving || !remoteSync?.configured || !remoteSync.blocked}>{saving ? 'Retrying…' : 'Retry blocked events'}</button></div><p className="medicine-sync-footnote">A retry sends the same event ID and version. The receiver must deduplicate retries before applying a change.</p></div>}
  </section>
}
