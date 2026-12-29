import { useCallback, useEffect, useState } from 'react'

type Branch = { branchId: string; branchName: string; active: boolean; lastReceivedAt: string | null; patientCount: number; visitCount: number; activeVisitCount: number; awaitingPosCount: number }
type Patient = { branchId: string; patientId: string; mrn: string; firstName: string; lastName: string; phone: string; assignedDoctor: string; updatedAt: string }
type Visit = { branchId: string; visitId: string; chartNumber: string; visitDate: string; status: string; queueToken: string | null; doctorToken: string | null; posSaleId: string | null; mrn: string; firstName: string; lastName: string; phone: string; branchName: string; vitals: Record<string, unknown> | null; consultation: Record<string, unknown> | null }
type Appointment = { branchId: string; appointmentId: string; doctorName: string; startAt: string; endAt: string; status: string; reminderChannel: string; mrn: string | null; firstName: string | null; lastName: string | null; phone: string | null; branchName: string }
type LabRegistration = { branchId: string; registrationId: string; patientId: string | null; fullName: string; phone: string; age: number; testName: string; laboratoryName: string; registeredAt: string; branchName: string }
type SyncEvent = { eventId: string; branchId: string; aggregateType: string; aggregateId: string; aggregateVersion: number; eventType: string; occurredAt: string; receivedAt: string; projectionStatus: 'APPLIED' | 'UNSUPPORTED'; projectionError: string | null }
type View = 'Overview' | 'Appointments' | 'Lab patients' | 'Visits' | 'Patients' | 'Sync activity'
const apiDefault = import.meta.env.VITE_REMOTE_API_URL ?? 'http://127.0.0.1:3002'
const statusLabel: Record<string, string> = { WAITING_VITALS: 'Waiting for vitals', WAITING_DOCTOR: 'Waiting for doctor', AWAITING_POS: 'Awaiting POS', BOOKED: 'Booked', CONFIRMED: 'Confirmed', ARRIVED: 'Arrived', NO_SHOW: 'No show', COMPLETED: 'Completed', CANCELLED: 'Cancelled' }
function today() { const parts = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()); const values = Object.fromEntries(parts.map(part => [part.type, part.value])); return `${values.year}-${values.month}-${values.day}` }
function monthStart() { return `${today().slice(0, 7)}-01` }
function time(value: string | null) { return value ? new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : 'No sync received' }
function freshness(value: string | null, active: boolean) {
  if (!active) return { label: 'Inactive', tone: 'bad' }
  if (!value) return { label: 'Never synced', tone: 'bad' }
  const minutes = Math.max(0, (Date.now() - new Date(value).getTime()) / 60000)
  if (minutes <= 5) return { label: 'Current', tone: 'good' }
  if (minutes <= 60) return { label: 'Delayed', tone: 'warning' }
  return { label: 'Stale', tone: 'bad' }
}
function App() {
  const [apiUrl, setApiUrl] = useState(apiDefault)
  const [authenticated, setAuthenticated] = useState(false)
  const [authChecking, setAuthChecking] = useState(true)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [view, setView] = useState<View>('Overview')
  const [branches, setBranches] = useState<Branch[]>([])
  const [patients, setPatients] = useState<Patient[]>([])
  const [visits, setVisits] = useState<Visit[]>([])
  const [appointments, setAppointments] = useState<Appointment[]>([])
  const [labRegistrations, setLabRegistrations] = useState<LabRegistration[]>([])
  const [events, setEvents] = useState<SyncEvent[]>([])
  const [branchId, setBranchId] = useState('')
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('')
  const [projectionStatus, setProjectionStatus] = useState('')
  const [fromDate, setFromDate] = useState(monthStart)
  const [toDate, setToDate] = useState(today)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [selectedVisit, setSelectedVisit] = useState<Visit | null>(null)
  const [loginBusy, setLoginBusy] = useState(false)
  const [showEnroll, setShowEnroll] = useState(false)
  const [enrollBranchId, setEnrollBranchId] = useState('')
  const [enrollBranchName, setEnrollBranchName] = useState('')
  const [syncToken, setSyncToken] = useState('')
  const [savedSyncToken, setSavedSyncToken] = useState('')
  const [enrolling, setEnrolling] = useState(false)
  const [enrollError, setEnrollError] = useState('')
  const [reprocessingEvent, setReprocessingEvent] = useState('')

  const api = apiUrl.trim().replace(/\/$/, '')
  const load = useCallback(async () => {
    if (!authenticated) return
    setLoading(true); setError('')
    try {
      const overviewParams = new URLSearchParams()
      if (fromDate) overviewParams.set('fromDate', fromDate)
      if (toDate) overviewParams.set('toDate', toDate)
      const response = await fetch(`${api}/api/remote/overview?${overviewParams}`, { credentials: 'include' })
      if (response.status === 401) { setAuthenticated(false); throw new Error('Your remote session expired. Sign in again.') }
      if (!response.ok) throw new Error('Could not load remote branch data.')
      const rows: Branch[] = await response.json()
      setBranches(rows)
      const visitParams = new URLSearchParams({ limit: '100' })
      const appointmentParams = new URLSearchParams({ limit: '100' })
      const patientParams = new URLSearchParams({ limit: '100' })
      const labParams = new URLSearchParams({ limit: '100' })
      if (branchId) { visitParams.set('branchId', branchId); appointmentParams.set('branchId', branchId); patientParams.set('branchId', branchId); labParams.set('branchId', branchId) }
      if (query.trim()) { visitParams.set('q', query.trim()); appointmentParams.set('q', query.trim()); patientParams.set('q', query.trim()); labParams.set('q', query.trim()) }
      if (fromDate) visitParams.set('fromDate', fromDate)
      if (toDate) visitParams.set('toDate', toDate)
      if (fromDate) appointmentParams.set('fromDate', fromDate)
      if (toDate) appointmentParams.set('toDate', toDate)
      if (fromDate) labParams.set('fromDate', fromDate)
      if (toDate) labParams.set('toDate', toDate)
      if (status) visitParams.set('status', status)
      const eventParams = new URLSearchParams({ limit: '100' })
      if (branchId) eventParams.set('branchId', branchId)
      if (query.trim()) eventParams.set('q', query.trim())
      if (fromDate) eventParams.set('fromDate', fromDate)
      if (toDate) eventParams.set('toDate', toDate)
      if (projectionStatus) eventParams.set('projectionStatus', projectionStatus)
      const [visitRows, appointmentRows, labRows, patientRows, eventRows] = await Promise.all([
        fetch(`${api}/api/remote/visits?${visitParams}`, { credentials: 'include' }),
        fetch(`${api}/api/remote/appointments?${appointmentParams}`, { credentials: 'include' }),
        fetch(`${api}/api/remote/lab-registrations?${labParams}`, { credentials: 'include' }),
        fetch(`${api}/api/remote/patients?${patientParams}`, { credentials: 'include' }),
        fetch(`${api}/api/remote/events?${eventParams}`, { credentials: 'include' }),
      ])
      if ([visitRows, appointmentRows, labRows, patientRows, eventRows].some(row => row.status === 401)) { setAuthenticated(false); throw new Error('Your remote session expired. Sign in again.') }
      if (!visitRows.ok || !appointmentRows.ok || !labRows.ok || !patientRows.ok || !eventRows.ok) throw new Error('Could not load remote oversight records.')
      setVisits(await visitRows.json()); setAppointments(await appointmentRows.json()); setLabRegistrations(await labRows.json()); setPatients(await patientRows.json()); setEvents(await eventRows.json())
    } catch (err) { setError(err instanceof Error ? err.message : 'Remote server is unavailable.') }
    finally { setLoading(false) }
  }, [api, authenticated, branchId, fromDate, projectionStatus, query, status, toDate])

  async function reprocessEvent(event: SyncEvent) {
    setReprocessingEvent(event.eventId); setError('')
    try {
      const response = await fetch(`${api}/api/remote/events/${encodeURIComponent(event.branchId)}/${encodeURIComponent(event.eventId)}/reproject`, {
        method: 'POST', credentials: 'include',
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Event could not be reprocessed.')
      await load()
      if (result.projectionStatus === 'UNSUPPORTED') setError(`Event still needs attention: ${result.error ?? 'Projection is unsupported.'}`)
    } catch (err) { setError(err instanceof Error ? err.message : 'Event could not be reprocessed.') }
    finally { setReprocessingEvent('') }
  }

  useEffect(() => {
    let active = true
    fetch(`${apiDefault}/api/remote/auth/me`, { credentials: 'include' }).then(response => {
      if (active) setAuthenticated(response.ok)
    }).catch(() => { if (active) setAuthenticated(false) }).finally(() => { if (active) setAuthChecking(false) })
    return () => { active = false }
  }, [])
  useEffect(() => { if (authenticated) void load() }, [authenticated])
  async function connect(event: React.FormEvent) {
    event.preventDefault(); setError(''); setLoginBusy(true)
    try {
      const response = await fetch(`${api}/api/remote/auth/login`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) })
      const result = await response.json()
      if (!response.ok) { setError(result.error ?? 'Sign in failed.'); return }
      setPassword(''); setAuthenticated(true)
    } catch { setError('Could not reach the remote server. Check its URL and connection.') }
    finally { setLoginBusy(false) }
  }
  async function disconnect() {
    try { await fetch(`${api}/api/remote/auth/logout`, { method: 'POST', credentials: 'include' }) } catch { /* Clear the page state even when the server is unavailable. */ }
    setAuthenticated(false); setBranches([]); setVisits([]); setPatients([]); setEvents([]); setView('Overview')
  }
  function beginEnrollment() {
    setEnrollBranchId(''); setEnrollBranchName(''); setSavedSyncToken(''); setEnrollError('')
    setSyncToken(Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join(''))
    setShowEnroll(true)
  }
  async function enrollBranch(event: React.FormEvent) {
    event.preventDefault(); setEnrolling(true); setEnrollError('')
    try {
      const response = await fetch(`${api}/api/remote/branches/${encodeURIComponent(enrollBranchId.trim())}`, {
        method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ branchName: enrollBranchName.trim(), token: syncToken }),
      })
      const result = await response.json()
      if (!response.ok) { setEnrollError(result.error ?? 'Branch could not be enrolled.'); return }
      setSavedSyncToken(syncToken); setSyncToken(''); await load()
    } catch { setEnrollError('Could not reach the remote server.') }
    finally { setEnrolling(false) }
  }
  async function copySyncToken() {
    try { await navigator.clipboard.writeText(savedSyncToken) }
    catch { setEnrollError('Clipboard access failed. Select and copy the sync key manually.') }
  }
  function closeEnrollment() { setShowEnroll(false); setSyncToken(''); setSavedSyncToken('') }
  const totals = branches.reduce((sum, branch) => ({ branches: sum.branches + 1, patients: sum.patients + branch.patientCount, visits: sum.visits + branch.visitCount, active: sum.active + branch.activeVisitCount, pos: sum.pos + branch.awaitingPosCount }), { branches: 0, patients: 0, visits: 0, active: 0, pos: 0 })
  const branchName = (id: string) => branches.find(branch => branch.branchId === id)?.branchName ?? 'Unknown branch'

  if (!authenticated) return <main className="connect-shell"><form className="connect-card" onSubmit={connect}><div className="brand-mark">C</div><span className="eyebrow">CLINICOS NETWORK</span><h1>Branch oversight</h1><p>Sign in to monitor branch activity and synced records.</p><label>Remote server URL<input value={apiUrl} onChange={event => setApiUrl(event.target.value)} placeholder="https://remote.example.com" /></label><label>Email<input type="email" value={email} onChange={event => setEmail(event.target.value)} autoComplete="username" required placeholder="admin@example.com" /></label><label>Password<input type="password" value={password} onChange={event => setPassword(event.target.value)} autoComplete="current-password" required placeholder="Remote console password" /></label>{error && <div className="error-note">{authChecking ? 'Checking your session…' : error}</div>}<button className="button primary full" disabled={loginBusy || authChecking}>{authChecking ? 'Checking session…' : loginBusy ? 'Signing in…' : 'Sign in securely'} <span>→</span></button><small>Sign-in sessions expire after eight hours. Use HTTPS outside local development.</small></form></main>

  return <div className="layout">
    <aside className="sidebar"><div className="brand"><div className="brand-mark">C</div><div><strong>clinic<span>OS</span></strong><small>NETWORK CONSOLE</small></div></div><div className="network-state"><i /> Remote server connected</div><nav>{(['Overview', 'Appointments', 'Lab patients', 'Visits', 'Patients', 'Sync activity'] as View[]).map((item, index) => <button key={item} className={`nav-item ${view === item ? 'active' : ''}`} onClick={() => setView(item)}><span>{['◫', '◷', '⚗', '▤', '♙', '↻'][index]}</span>{item}{item === 'Visits' && <em>{totals.active}</em>}{item === 'Sync activity' && events.some(event => event.projectionStatus === 'UNSUPPORTED') && <em>{events.filter(event => event.projectionStatus === 'UNSUPPORTED').length}</em>}</button>)}</nav><div className="side-foot"><div className="side-lock">⌑ <span>Read-only oversight</span></div><button onClick={disconnect}>Disconnect server <span>↗</span></button></div></aside>
    <main className="main"><header className="topbar"><div><span className="eyebrow">NETWORK OPERATIONS</span><h1>{view === 'Overview' ? 'Branch overview' : view === 'Appointments' ? 'Appointments across branches' : view === 'Lab patients' ? 'Lab registrations' : view === 'Visits' ? 'Clinic visits' : view === 'Patients' ? 'Patient directory' : 'Sync activity'}</h1></div><div className="top-actions"><span className="last-sync">Updated {time(branches.map(x => x.lastReceivedAt).filter(Boolean).sort().at(-1) ?? null)}</span><button className="button light" onClick={() => void load()} disabled={loading}>{loading ? 'Refreshing…' : '↻ Refresh'}</button></div></header>
      {error && <div className="error-banner">{error} <button onClick={() => void load()}>Retry</button></div>}
      <section className="filter-row"><label>Branch<select value={branchId} onChange={event => setBranchId(event.target.value)}><option value="">All branches</option>{branches.map(branch => <option key={branch.branchId} value={branch.branchId}>{branch.branchName}</option>)}</select></label>{view !== 'Patients' && <><label>{view === 'Sync activity' ? 'Received from' : 'From'}<input type="date" value={fromDate} max={toDate || undefined} onChange={event => setFromDate(event.target.value)} /></label><label>{view === 'Sync activity' ? 'Received to' : 'To'}<input type="date" value={toDate} min={fromDate || undefined} onChange={event => setToDate(event.target.value)} /></label></>}<label className="search-field"><span>⌕</span><input value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void load() }} placeholder={view === 'Sync activity' ? 'Search event type or aggregate' : 'Search patient, MRN, chart or phone'} /></label>{view === 'Visits' && <label>Status<select value={status} onChange={event => setStatus(event.target.value)}><option value="">All visit statuses</option>{Object.entries(statusLabel).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>}{view === 'Sync activity' && <label>Projection<select value={projectionStatus} onChange={event => setProjectionStatus(event.target.value)}><option value="">All projections</option><option value="APPLIED">Applied</option><option value="UNSUPPORTED">Needs attention</option></select></label>}<button className="button primary apply" onClick={() => void load()}>Apply filters</button></section>
      {view === 'Overview' && <><section className="metric-grid"><Metric label="Connected branches" value={totals.branches} detail="Enrolled locations" icon="⌂" tone="teal"/><Metric label="Patients synced" value={totals.patients.toLocaleString()} detail="Across selected locations" icon="♙" tone="blue"/><Metric label="Visits in period" value={totals.visits.toLocaleString()} detail={`${totals.active} active · ${fromDate || 'Any date'} to ${toDate || 'Any date'}`} icon="▤" tone="violet"/><Metric label="Awaiting POS" value={totals.pos} detail="Consultation billing handoff" icon="↗" tone="amber"/></section><section className="panel"><div className="panel-head"><div><h2>Branch health</h2><p>Sync freshness and clinical workload for the selected period</p></div><div className="branch-head-actions"><span className="count-pill">{branches.length} locations</span><button className="button primary" onClick={beginEnrollment}>+ Enroll branch</button></div></div><div className="table-wrap"><table><thead><tr><th>BRANCH</th><th>SYNC HEALTH</th><th>LAST RECEIVED</th><th>PATIENTS</th><th>ACTIVE VISITS</th><th>AWAITING POS</th></tr></thead><tbody>{branches.map(branch => { const sync = freshness(branch.lastReceivedAt, branch.active); return <tr key={branch.branchId}><td><strong className="branch-name"><i className={sync.tone === 'good' ? 'online-dot' : 'offline-dot'} />{branch.branchName}</strong><small className="muted id">{branch.branchId}</small></td><td><span className={`status-chip ${sync.tone}`}>{sync.label}</span></td><td>{time(branch.lastReceivedAt)}</td><td>{branch.patientCount}</td><td><strong>{branch.activeVisitCount}</strong><small className="muted"> in period · {branch.visitCount} visits</small></td><td><span className="amber-text">{branch.awaitingPosCount}</span></td></tr>})}{!branches.length && <Empty colSpan={6} loading={loading} />}</tbody></table></div></section><section className="panel latest-panel"><div className="panel-head"><div><h2>Visits in selected period</h2><p>Recent patient activity received from branches</p></div><button className="text-button" onClick={() => setView('Visits')}>View visits →</button></div><VisitTable visits={visits.slice(0, 5)} loading={loading} onSelect={setSelectedVisit} branchName={branchName}/></section></>}
      {view === 'Lab patients' && <section className="panel"><div className="panel-head"><div><h2>Lab registrations across branches</h2><p>Read-only copies received from local ClinicOS branch servers</p></div><span className="count-pill">{labRegistrations.length} records</span></div><div className="table-wrap"><table><thead><tr><th>PATIENT</th><th>TEST</th><th>LABORATORY</th><th>BRANCH</th><th>REGISTERED</th></tr></thead><tbody>{labRegistrations.map(row => <tr key={`${row.branchId}-${row.registrationId}`}><td><strong>{row.fullName}</strong><small className="muted">Age {row.age} · {row.phone}</small></td><td>{row.testName}</td><td>{row.laboratoryName}</td><td>{row.branchName}</td><td>{time(row.registeredAt)}</td></tr>)}{!labRegistrations.length && <Empty colSpan={5} loading={loading}/>}</tbody></table></div><p className="event-privacy-note">Identity card numbers are kept at the branch and are not included in remote lab registration records.</p></section>}
      {view === 'Visits' && <section className="panel"><div className="panel-head"><div><h2>Visits across branches</h2><p>Patient journey, clinical date and current handoff status</p></div><span className="count-pill">{visits.length} records</span></div><VisitTable visits={visits} loading={loading} onSelect={setSelectedVisit} branchName={branchName}/></section>}
      {view === 'Appointments' && <section className="panel"><div className="panel-head"><div><h2>Appointments across branches</h2><p>Read-only schedule copies received from branch servers</p></div><span className="count-pill">{appointments.length} records</span></div><div className="table-wrap"><table><thead><tr><th>APPOINTMENT</th><th>BRANCH</th><th>SCHEDULED</th><th>DOCTOR</th><th>STATUS</th><th>REMINDER</th></tr></thead><tbody>{appointments.map(appointment => <tr key={`${appointment.branchId}-${appointment.appointmentId}`}><td><strong>{appointment.firstName || 'Patient sync pending'} {appointment.lastName || ''}</strong><small className="muted">{appointment.mrn || appointment.appointmentId}</small></td><td>{appointment.branchName}</td><td>{time(appointment.startAt)}</td><td>{appointment.doctorName}</td><td><span className={`status-chip ${appointment.status === 'COMPLETED' ? 'good' : appointment.status === 'CANCELLED' || appointment.status === 'NO_SHOW' ? 'bad' : 'neutral'}`}>{statusLabel[appointment.status] ?? appointment.status}</span></td><td>{appointment.reminderChannel}</td></tr>)}{!appointments.length && <Empty colSpan={6} loading={loading}/>}</tbody></table></div></section>}
      {view === 'Patients' && <section className="panel"><div className="panel-head"><div><h2>Patient directory</h2><p>Branch-scoped profiles synced to the remote server</p></div><span className="count-pill">{patients.length} records</span></div><div className="table-wrap"><table><thead><tr><th>PATIENT</th><th>MRN</th><th>BRANCH</th><th>PHONE</th><th>ASSIGNED DOCTOR</th><th>LAST UPDATED</th></tr></thead><tbody>{patients.map(patient => <tr key={`${patient.branchId}-${patient.patientId}`}><td><strong>{patient.firstName} {patient.lastName}</strong></td><td><span className="code-pill">{patient.mrn}</span></td><td>{branchName(patient.branchId)}</td><td>{patient.phone}</td><td>{patient.assignedDoctor}</td><td>{time(patient.updatedAt)}</td></tr>)}{!patients.length && <Empty colSpan={6} loading={loading}/>}</tbody></table></div></section>}
      {view === 'Sync activity' && <section className="panel"><div className="panel-head"><div><h2>Received branch events</h2><p>Transport acknowledgements and read-model projection results</p></div><span className="count-pill">{events.length} recent events</span></div><div className="table-wrap"><table><thead><tr><th>RECEIVED</th><th>BRANCH</th><th>EVENT</th><th>RECORD</th><th>VERSION</th><th>PROJECTION</th><th>ACTION</th></tr></thead><tbody>{events.map(event => <tr key={event.eventId}><td>{time(event.receivedAt)}</td><td>{branchName(event.branchId)}</td><td><strong>{event.eventType}</strong><small className="muted">Occurred {time(event.occurredAt)}</small></td><td><span className="code-pill">{event.aggregateType}</span><small className="muted id">{event.aggregateId}</small></td><td>v{event.aggregateVersion}</td><td><span className={`status-chip ${event.projectionStatus === 'APPLIED' ? 'good' : 'bad'}`}>{event.projectionStatus === 'APPLIED' ? 'Applied' : 'Needs attention'}</span>{event.projectionError && <small className="projection-error">{event.projectionError}</small>}</td><td>{event.projectionStatus === 'UNSUPPORTED' ? <button className="text-button" disabled={Boolean(reprocessingEvent)} onClick={() => void reprocessEvent(event)}>{reprocessingEvent === event.eventId ? 'Reprocessing…' : 'Reprocess'}</button> : '—'}</td></tr>)}{!events.length && <Empty colSpan={7} loading={loading}/>}</tbody></table></div><p className="event-privacy-note">Clinical event payloads are omitted from this activity view. Reprocessing retries the stored projection and never asks a branch to resend the event.</p></section>}
      <footer className="footnote"><span>ClinicOS remote oversight</span><span>Synced clinical data is a read-only copy. Branch servers remain authoritative.</span></footer>
    </main>
    {selectedVisit && <div className="scrim" onClick={() => setSelectedVisit(null)}><section className="detail-panel" onClick={event => event.stopPropagation()}><header><div><span className="eyebrow">VISIT RECORD</span><h2>{selectedVisit.firstName} {selectedVisit.lastName}</h2><p>{selectedVisit.mrn} · {selectedVisit.chartNumber}</p></div><button className="close" onClick={() => setSelectedVisit(null)}>×</button></header><div className="detail-content"><Info label="Branch" value={selectedVisit.branchName}/><Info label="Visit date" value={new Date(`${selectedVisit.visitDate}T00:00:00`).toLocaleDateString()}/><Info label="Status" value={statusLabel[selectedVisit.status] ?? selectedVisit.status}/><Info label="Phone" value={selectedVisit.phone}/><Info label="Queue token" value={selectedVisit.queueToken ?? '—'}/><Info label="Doctor token" value={selectedVisit.doctorToken ?? '—'}/><div className="json-block"><h3>Vitals</h3><pre>{JSON.stringify(selectedVisit.vitals ?? {}, null, 2)}</pre></div><div className="json-block"><h3>Consultation</h3><pre>{JSON.stringify(selectedVisit.consultation ?? {}, null, 2)}</pre></div></div></section></div>}
    {showEnroll && <div className="scrim enroll-scrim" onClick={closeEnrollment}><section className="enroll-dialog" onClick={event => event.stopPropagation()}><header><div><span className="eyebrow">BRANCH ONBOARDING</span><h2>{savedSyncToken ? 'Branch enrolled' : 'Enroll a branch'}</h2><p>{savedSyncToken ? 'The remote server is ready to receive this branch.' : 'Use the branch ID shown in its local Settings → Branch location page.'}</p></div><button className="close" onClick={closeEnrollment}>×</button></header>{savedSyncToken ? <div className="enroll-result"><div className="success-callout">Branch <strong>{enrollBranchName}</strong> is enrolled. Save this sync key now; it is shown only once.</div><label>Branch sync key<div className="token-copy"><input readOnly value={savedSyncToken}/><button className="button primary" onClick={() => void copySyncToken()}>Copy key</button></div></label><ol><li>On the branch server, set <code>CLINICOS_REMOTE_SYNC_URL</code> to this remote server origin.</li><li>Set <code>CLINICOS_REMOTE_SYNC_TOKEN</code> to the key above.</li><li>Restart the branch server, then check its Settings → Cloud sync status.</li></ol><button className="button primary full" onClick={closeEnrollment}>Done</button></div> : <form className="enroll-form" onSubmit={enrollBranch}><label>Branch ID<input required pattern="[0-9a-fA-F-]{36}" maxLength={36} value={enrollBranchId} onChange={event => setEnrollBranchId(event.target.value)} placeholder="UUID from local branch settings" /></label><label>Branch name<input required maxLength={160} value={enrollBranchName} onChange={event => setEnrollBranchName(event.target.value)} placeholder="For example, Kandy Clinic" /></label><label>Generated sync key<input readOnly value={syncToken}/><small>A unique key is generated for this branch and stored remotely as a hash.</small></label>{enrollError && <div className="error-note">{enrollError}</div>}<div className="enroll-actions"><button type="button" className="button" onClick={() => setSyncToken(Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join(''))}>Regenerate key</button><button className="button primary" disabled={enrolling}>{enrolling ? 'Enrolling…' : 'Enroll branch'}</button></div><p className="enroll-warning">Re-enrolling an existing ID rotates its key. Update the local server key immediately to avoid a sync interruption.</p></form>}</section></div>}
  </div>
}
function Metric({ label, value, detail, icon, tone }: { label: string; value: string | number; detail: string; icon: string; tone: string }) { return <article className="metric"><div className={`metric-icon ${tone}`}>{icon}</div><span>{label}</span><strong>{value}</strong><small>{detail}</small><div className={`metric-line ${tone}`} /></article> }
function Empty({ colSpan, loading }: { colSpan: number; loading: boolean }) { return <tr><td colSpan={colSpan} className="empty">{loading ? 'Loading branch data…' : 'No matching records yet. Branches appear after their first sync.'}</td></tr> }
function Info({ label, value }: { label: string; value: string }) { return <div className="info"><small>{label}</small><strong>{value}</strong></div> }
function VisitTable({ visits, loading, onSelect, branchName }: { visits: Visit[]; loading: boolean; onSelect: (visit: Visit) => void; branchName: (id: string) => string }) { return <div className="table-wrap"><table><thead><tr><th>VISIT / PATIENT</th><th>BRANCH</th><th>VISIT DATE</th><th>STATUS</th><th>CONTACT</th></tr></thead><tbody>{visits.map(visit => <tr key={`${visit.branchId}-${visit.visitId}`} className="clickable" onClick={() => onSelect(visit)}><td><strong>{visit.firstName} {visit.lastName}</strong><small className="muted">{visit.mrn} · {visit.chartNumber}</small></td><td>{branchName(visit.branchId)}</td><td>{new Date(`${visit.visitDate}T00:00:00`).toLocaleDateString()}</td><td><span className={`status-chip ${visit.status === 'COMPLETED' ? 'good' : visit.status === 'AWAITING_POS' ? 'warning' : 'neutral'}`}>{statusLabel[visit.status] ?? visit.status}</span></td><td>{visit.phone}</td></tr>)}{!visits.length && <Empty colSpan={5} loading={loading}/>}</tbody></table></div> }
export default App
