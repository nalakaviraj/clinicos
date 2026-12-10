import { useEffect, useMemo, useState, type FormEvent } from 'react'
import './App.css'
import AdminSettings from './AdminSettings'
import PatientsWorkspace from './PatientsWorkspace'
import VitalsWorkspace from './VitalsWorkspace'

type Stage = 'Waiting for vitals' | 'Waiting for doctor' | 'Awaiting POS' | 'Completed'
type Patient = { id: string; name: string; mrn: string; phone: string; visit: string; visitDate: string; stage: Stage; doctor: string; time: string }
type AuthUser = { id: string; branchId: string; email: string; fullName: string; role: 'receptionist' | 'doctor' | 'admin' }
type View = 'Dashboard' | 'Active chart' | 'Patients' | 'Vitals' | 'Consultations' | 'Reports' | 'Settings'
const branchApi = import.meta.env.VITE_BRANCH_API_URL ?? 'http://127.0.0.1:3001'
const nav: { group: string; items: View[] }[] = [
  { group: 'WORKSPACE', items: ['Dashboard', 'Active chart'] },
  { group: 'CLINICAL', items: ['Patients', 'Vitals', 'Consultations'] },
  { group: 'MANAGEMENT', items: ['Reports', 'Settings'] },
]
const stageClass: Record<Stage, string> = {
  'Waiting for vitals': 'sky', 'Waiting for doctor': 'amber', 'Awaiting POS': 'violet', Completed: 'green',
}
function initials(name: string) { return name.split(' ').map(x => x[0]).join('').slice(0, 2).toUpperCase() }
function dateInTimezone(timezone: string) { const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()); const values = Object.fromEntries(parts.map(part => [part.type, part.value])); return `${values.year}-${values.month}-${values.day}` }
function formatCalendarDate(value: string) { const [year, month, day] = value.slice(0, 10).split('-'); return `${day}/${month}/${year}` }
function Icon({ name }: { name: string }) {
  const shapes: Record<string, string> = { Dashboard: '▦', 'Active chart': '◫', Patients: '♙', Vitals: '♥', Consultations: '✚', Reports: '▤', Settings: '⚙' }
  return <span className="nav-icon" aria-hidden="true">{shapes[name] ?? '•'}</span>
}
function App() {
  const [view, setView] = useState<View>('Dashboard')
  const [patients, setPatients] = useState<Patient[]>([])
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('All visits')
  const [showRegistration, setShowRegistration] = useState(false)
  const [showVitals, setShowVitals] = useState(false)
  const [showConsultation, setShowConsultation] = useState(false)
  const [selected, setSelected] = useState<Patient | null>(null)
  const [notice, setNotice] = useState('')
  const [showMenu, setShowMenu] = useState(false)
  const [serverState, setServerState] = useState<'checking' | 'connected' | 'offline'>('checking')
  const [authToken, setAuthToken] = useState(() => sessionStorage.getItem('clinicos_session') ?? '')
  const [authUser, setAuthUser] = useState<AuthUser | null>(null)
  const [branchName, setBranchName] = useState('Branch')
  const [branchTimezone, setBranchTimezone] = useState('Asia/Colombo')
  const [authChecking, setAuthChecking] = useState(true)
  const [loginNotice, setLoginNotice] = useState('')
  const [loginBusy, setLoginBusy] = useState(false)

  useEffect(() => {
    let active = true
    async function loadBranchData() {
      if (!authToken) { setServerState('offline'); setAuthChecking(false); return }
      setAuthChecking(true)
      try {
        const sessionResponse = await fetch(`${branchApi}/api/auth/me`, { headers: { Authorization: `Bearer ${authToken}` } })
        if (sessionResponse.status === 401) {
          sessionStorage.removeItem('clinicos_session'); setAuthToken(''); setAuthUser(null)
          return
        }
        if (!sessionResponse.ok) throw new Error('Could not verify staff session')
        const session = await sessionResponse.json()
        if (!active) return
        setAuthUser(session.user)
        const [healthResponse, visitsResponse, branchResponse] = await Promise.all([
          fetch(`${branchApi}/api/health`), fetch(`${branchApi}/api/visits`, { headers: { Authorization: `Bearer ${authToken}` } }),
          fetch(`${branchApi}/api/branch`, { headers: { Authorization: `Bearer ${authToken}` } }),
        ])
        if (!healthResponse.ok || !visitsResponse.ok || !branchResponse.ok) throw new Error('Branch API unavailable')
        const [visits, branch] = await Promise.all([visitsResponse.json(), branchResponse.json()])
        if (!Array.isArray(visits)) throw new Error('Invalid branch response')
        if (!active) return
        setBranchName(branch.branchName); setBranchTimezone(branch.timezone)
        const statuses: Record<string, Stage> = {
          WAITING_VITALS: 'Waiting for vitals', WAITING_DOCTOR: 'Waiting for doctor',
          AWAITING_POS: 'Awaiting POS', COMPLETED: 'Completed',
        }
        setPatients(visits.map((v: Record<string, string>) => ({
          id: v.visitId, name: `${v.firstName} ${v.lastName}`, mrn: v.mrn, phone: v.phone,
          visit: v.chartNumber, stage: statuses[v.status] ?? 'Waiting for vitals',
          visitDate: v.visitDate,
          doctor: v.doctor, time: new Date(v.createdAt).toLocaleTimeString('en-LK', { timeZone: branch.timezone, hour: '2-digit', minute: '2-digit' }),
        })))
        setServerState('connected')
      } catch {
        if (active) setServerState('offline')
      } finally {
        if (active) setAuthChecking(false)
      }
    }
    void loadBranchData()
    return () => { active = false }
  }, [authToken])

  useEffect(() => {
    setFilter(view === 'Consultations' ? 'Waiting for doctor' : 'All visits')
  }, [view])

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setLoginBusy(true); setLoginNotice('')
    const form = new FormData(event.currentTarget)
    try {
      const response = await fetch(`${branchApi}/api/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: form.get('email'), password: form.get('password') }),
      })
      const result = await response.json()
      if (!response.ok) { setLoginNotice(result.error ?? 'Sign in failed.'); return }
      sessionStorage.setItem('clinicos_session', result.token)
      setAuthUser(null); setAuthToken(result.token); setServerState('checking')
    } catch {
      setLoginNotice('Cannot reach the branch server. Check that it is running on this computer.')
    } finally { setLoginBusy(false) }
  }

  async function signOut() {
    try { if (authToken) await fetch(`${branchApi}/api/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${authToken}` } }) } catch { /* clear the local session even if the branch server is offline */ }
    sessionStorage.removeItem('clinicos_session'); setAuthToken(''); setAuthUser(null); setPatients([]); setView('Dashboard')
  }

  const visible = useMemo(() => patients.filter(p => {
    const matches = `${p.name} ${p.mrn} ${p.phone} ${p.visit}`.toLowerCase().includes(search.toLowerCase())
    return matches && (filter === 'All visits' || p.stage === filter)
  }), [patients, search, filter])
  const counts = {
    active: patients.filter(p => p.stage !== 'Completed').length,
    vitals: patients.filter(p => p.stage === 'Waiting for vitals').length,
    doctor: patients.filter(p => p.stage === 'Waiting for doctor').length,
    pos: patients.filter(p => p.stage === 'Awaiting POS').length,
  }
  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const name = `${String(form.get('firstName')).trim()} ${String(form.get('lastName')).trim()}`.trim()
    const phone = String(form.get('phone')).trim()
    if (!/^0[1-9]\d{8}$/.test(phone)) { setNotice('Enter a valid 10-digit Sri Lankan phone number.'); return }
    if (serverState !== 'connected') { setNotice('Branch server is offline. Registration is unavailable.'); return }
    try {
      const response = await fetch(`${branchApi}/api/patients`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` },
        body: JSON.stringify({ firstName: form.get('firstName'), lastName: form.get('lastName'), phone, address: form.get('address'), doctor: form.get('doctor'), visitDate: form.get('visitDate') }),
      })
      const result = await response.json()
      if (!response.ok) { setNotice(result.error ?? 'Patient could not be registered.'); return }
      const patient: Patient = {
        id: result.id, name, phone, mrn: result.mrn, visit: result.chartNumber,
        stage: 'Waiting for vitals', visitDate: result.visitDate, doctor: result.doctor,
        time: new Date().toLocaleTimeString('en-LK', { hour: '2-digit', minute: '2-digit' }),
      }
      setPatients(list => [patient, ...list]); setShowRegistration(false); setView('Active chart')
      setNotice(`${name} registered and saved to the branch development database.`)
    } catch {
      setServerState('offline'); setNotice('Could not reach the branch server. The patient was not saved.')
    }
  }
  async function saveVitals(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selected) return
    const values = Object.fromEntries(new FormData(event.currentTarget).entries())
    try {
      const response = await fetch(`${branchApi}/api/visits/${selected.id}/vitals`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` }, body: JSON.stringify(values),
      })
      const result = await response.json()
      if (!response.ok) { setNotice(result.error ?? 'Vitals could not be saved.'); return }
      const updated = { ...selected, stage: 'Waiting for doctor' as Stage }
      setPatients(list => list.map(p => p.id === selected.id ? updated : p))
      setSelected(updated); setShowVitals(false)
      setNotice(`Vitals saved. ${result.doctorToken} entered the doctor queue.`)
    } catch {
      setServerState('offline'); setNotice('Could not reach the branch server. Vitals were not saved.')
    }
  }
  async function saveConsultation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selected) return
    const form = new FormData(event.currentTarget)
    const medicationName = String(form.get('medicationName') ?? '').trim()
    const prescriptionItems = medicationName ? [{
      medicationName, dose: form.get('dose'), frequency: form.get('frequency'),
      durationDays: Number(form.get('durationDays')), quantity: Number(form.get('quantity')),
      instructions: form.get('instructions'),
    }] : []
    const payload = {
      history: form.get('history'), examination: form.get('examination'), diagnosis: form.get('diagnosis'),
      treatmentPlan: form.get('treatmentPlan'), followUpDate: form.get('followUpDate'),
      prescriptionNotes: form.get('prescriptionNotes'), requiresPosConfirmation: form.get('requiresPosConfirmation') === 'on',
      prescriptionItems,
    }
    try {
      const response = await fetch(`${branchApi}/api/visits/${selected.id}/consultation`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` }, body: JSON.stringify(payload),
      })
      const result = await response.json()
      if (!response.ok) { setNotice(result.error ?? 'Consultation could not be saved.'); return }
      const stage: Stage = result.status === 'AWAITING_POS' ? 'Awaiting POS' : 'Completed'
      const updated = { ...selected, stage }
      setPatients(list => list.map(p => p.id === selected.id ? updated : p))
      setSelected(updated); setShowConsultation(false)
      setNotice(stage === 'Awaiting POS' ? 'Consultation saved. Visit is waiting for POS.' : 'No-charge consultation saved and visit completed.')
    } catch {
      setServerState('offline'); setNotice('Could not reach the branch server. Consultation was not saved.')
    }
  }
  const title = view === 'Dashboard' ? `Good morning, ${authUser?.fullName.split(' ')[0] ?? 'there'}` : view
  const subtitle = view === 'Dashboard' ? 'Here is what is happening at your branch today.' : view === 'Active chart' ? 'Follow every visit from reception through consultation.' : `Manage ${view.toLowerCase()} at this branch.`
  if (authChecking || !authToken || !authUser) return <LoginPage onSubmit={signIn} busy={loginBusy || authChecking} notice={loginNotice || (serverState === 'offline' && authToken ? 'Branch server is offline. Reconnect to verify your session.' : '')} />
  return <div className="app-shell">
    <aside className={`sidebar ${showMenu ? 'mobile-open' : ''}`}>
      <div className="brand"><div className="brand-mark">✚</div><div><strong>clinic<span>OS</span></strong><small>BRANCH WORKSPACE</small></div></div>
      <div className="branch-card"><div className="branch-dot" /><div><strong>{branchName}</strong><span>Local branch</span></div><b>⌄</b></div>
      <nav>{nav.map(section => <div className="nav-section" key={section.group}><div className="nav-group">{section.group}</div>{section.items.map(item => <button className={`nav-item ${view === item ? 'active' : ''}`} key={item} onClick={() => { setView(item); setShowMenu(false) }}><Icon name={item} />{item}{item === 'Active chart' && <em>{counts.active}</em>}</button>)}</div>)}</nav>
      <div className="sidebar-bottom"><div className="sync-pill"><span className={serverState === 'connected' ? 'online' : ''} /> {serverState === 'connected' ? 'Branch server connected' : serverState === 'checking' ? 'Connecting to branch…' : 'Branch server offline'}</div><div className="profile"><div className="profile-avatar">{initials(authUser.fullName)}</div><div><strong>{authUser.fullName}</strong><span>{authUser.role}</span></div><button className="signout-link" onClick={signOut}>Sign out</button></div></div>
    </aside>
    <main className="main">
      <header className="topbar"><div className="crumb"><button className="mobile-menu" onClick={() => setShowMenu(v => !v)} aria-label="Toggle menu">☰</button>Workspace <span>/</span> <strong>{view}</strong></div><div className="top-actions"><span className="demo-tag">BRANCH WORKSPACE</span><span className="today">{new Date().toLocaleDateString('en-GB', { timeZone: branchTimezone, day: 'numeric', month: 'short', year: 'numeric' })}</span><button className="circle" aria-label="Notifications">♧</button><div className="top-avatar">{initials(authUser.fullName)}</div></div></header>
      <div className="content"><div className="page-heading"><div><div className="eyebrow">CLINIC OPERATIONS <span>·</span> {branchName.toUpperCase()}</div><h1>{title}</h1><p>{subtitle}</p></div>{['receptionist', 'admin'].includes(authUser.role) && <button className="primary" onClick={() => setShowRegistration(true)}>＋ New patient</button>}</div>
      {notice && <div className="notice" role="status"><span>ⓘ</span>{notice}<button onClick={() => setNotice('')} aria-label="Dismiss">×</button></div>}
      {view === 'Dashboard' && <><div className="summary-grid"><Stat label="ACTIVE VISITS" value={counts.active} detail="Patients in progress" icon="◫" tone="blue"/><Stat label="WAITING FOR VITALS" value={counts.vitals} detail="Ready for nurse" icon="♥" tone="sky"/><Stat label="WAITING FOR DOCTOR" value={counts.doctor} detail="In consultation queue" icon="✚" tone="amber"/><Stat label="AWAITING POS" value={counts.pos} detail="Consultation finished" icon="▤" tone="violet"/></div><div className="section-head"><div><h2>Live patient flow</h2><p>Track today's visits across every station.</p></div><button className="text-button" onClick={() => setView('Active chart')}>View active chart →</button></div></>}
      {(view === 'Dashboard' || view === 'Active chart' || view === 'Consultations') ? <div className="panel"><div className="panel-top"><div><h3>{view === 'Consultations' ? 'Doctor queue' : 'Today’s visits'}</h3><p>{visible.length} visits shown at this branch</p></div><div className="filters"><input aria-label="Search patients" placeholder="⌕  Search name, MRN, phone..." value={search} onChange={e => setSearch(e.target.value)}/><select aria-label="Filter visits" value={filter} onChange={e => setFilter(e.target.value)}><option>All visits</option>{Object.keys(stageClass).map(s => <option key={s}>{s}</option>)}</select></div></div><div className="table-wrap"><table><thead><tr><th>PATIENT</th><th>VISIT</th><th>DOCTOR</th><th>VISIT DATE · TIME</th><th>STATUS</th><th></th></tr></thead><tbody>{visible.map(p => <tr key={p.id}><td><div className="person"><span className="avatar">{initials(p.name)}</span><div><strong>{p.name}</strong><small>{p.mrn} · {p.phone}</small></div></div></td><td>{p.visit}</td><td>{p.doctor}</td><td>{formatCalendarDate(p.visitDate)} · {p.time}</td><td><span className={`status ${stageClass[p.stage]}`}><i/>{p.stage}</span></td><td><button className="row-action" onClick={() => setSelected(p)}>Open →</button></td></tr>)}</tbody></table>{visible.length === 0 && <div className="empty">No matching visits. Try another search or filter.</div>}</div></div> : view === 'Vitals' ? <VitalsWorkspace api={branchApi} token={authToken} timezone={branchTimezone} waitingCount={counts.vitals}/> : view === 'Patients' ? <PatientsWorkspace api={branchApi} token={authToken} canEdit={['receptionist', 'admin'].includes(authUser.role)} timezone={branchTimezone}/> : view === 'Settings' && authUser.role === 'admin' ? <AdminSettings api={branchApi} token={authToken} onBranchUpdate={branch => { setBranchName(branch.branchName); setBranchTimezone(branch.timezone) }}/> : <div className="panel placeholder"><span className="placeholder-icon">▤</span><h2>{view} workspace</h2><p>{view === 'Settings' ? 'Only a branch administrator can manage settings.' : 'This area is planned. The first runnable slice focuses on the patient journey.'}</p></div>}
      <div className="demo-foot">Development preview · Use synthetic records while the branch workflow is being validated</div>
      </div>
    </main>
    {showRegistration && <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) setShowRegistration(false) }}><div className="dialog"><div className="dialog-head"><div><div className="eyebrow">RECEPTION</div><h2>Register a patient</h2><p>Create a demonstration visit in the vitals queue.</p></div><button onClick={() => setShowRegistration(false)} aria-label="Close">×</button></div><form onSubmit={register}><div className="form-grid"><label>First name<input name="firstName" required placeholder="First name" /></label><label>Last name<input name="lastName" required placeholder="Last name" /></label><label>Phone number<input name="phone" required pattern="0[1-9][0-9]{8}" placeholder="07XXXXXXXX" maxLength={10}/></label><label>Visit date<input name="visitDate" type="date" defaultValue={dateInTimezone(branchTimezone)} max={dateInTimezone(branchTimezone)} required /></label><label className="wide">Address<input name="address" required placeholder="Patient address" /></label><label className="wide">Assigned doctor<select name="doctor"><option>Dr. Fernando</option><option>Dr. Perera</option></select></label></div><div className="dialog-actions"><button type="button" className="secondary" onClick={() => setShowRegistration(false)}>Cancel</button><button className="primary" type="submit">Register & queue →</button></div></form></div></div>}
    {selected && <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) setSelected(null) }}><div className="dialog"><div className="dialog-head"><div><div className="eyebrow">VISIT {selected.visit}</div><h2>{selected.name}</h2><p>{selected.mrn} · {selected.phone}</p></div><button onClick={() => setSelected(null)} aria-label="Close">×</button></div><div className="visit-detail"><div><small>CURRENT STAGE</small><span className={`status ${stageClass[selected.stage]}`}><i/>{selected.stage}</span></div><div><small>ASSIGNED DOCTOR</small><strong>{selected.doctor}</strong></div><div><small>ARRIVAL</small><strong>{selected.time}</strong></div></div><p className="dialog-note">Development preview. Do not enter real patient information.</p><div className="dialog-actions"><button className="secondary" onClick={() => setSelected(null)}>Close</button>{selected.stage === 'Waiting for vitals' && serverState === 'connected' && <button className="primary" onClick={() => setShowVitals(true)}>Record vitals →</button>}{selected.stage === 'Waiting for doctor' && serverState === 'connected' && ['doctor', 'admin'].includes(authUser.role) && <button className="primary" onClick={() => setShowConsultation(true)}>Open consultation →</button>}</div></div></div>}
    {showVitals && selected && <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) setShowVitals(false) }}><div className="dialog"><div className="dialog-head"><div><div className="eyebrow">VITALS · {selected.visit}</div><h2>Record measurements</h2><p>{selected.name} · Branch development server</p></div><button onClick={() => setShowVitals(false)} aria-label="Close">×</button></div><form onSubmit={saveVitals}><div className="form-grid"><label>Height (cm)<input name="heightCm" type="number" min="0.1" step="0.1" required /></label><label>Weight (kg)<input name="weightKg" type="number" min="0.1" step="0.1" required /></label><label>Systolic BP<input name="bpSystolic" type="number" min="1" required /></label><label>Diastolic BP<input name="bpDiastolic" type="number" min="1" required /></label><label>Pulse (bpm)<input name="pulse" type="number" min="1" required /></label><label>SpO2 (%)<input name="spo2" type="number" min="1" required /></label><label>Temperature (°F)<input name="temperatureF" type="number" min="0.1" step="0.1" required /></label><label>Respiratory rate<input name="respRate" type="number" min="1" /></label><label>Blood sugar<input name="bloodSugar" type="number" min="0.1" step="0.1" /></label></div><div className="dialog-actions"><button type="button" className="secondary" onClick={() => setShowVitals(false)}>Cancel</button><button className="primary" type="submit">Save & send to doctor →</button></div></form></div></div>}
    {showConsultation && selected && <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) setShowConsultation(false) }}><div className="dialog consultation-dialog"><div className="dialog-head"><div><div className="eyebrow">DOCTOR · {selected.visit}</div><h2>Complete consultation</h2><p>{selected.name} · Branch development server</p></div><button onClick={() => setShowConsultation(false)} aria-label="Close">×</button></div><form onSubmit={saveConsultation}><div className="form-grid consultation-grid"><label className="wide">History<textarea name="history" rows={3} maxLength={5000} /></label><label className="wide">Examination<textarea name="examination" rows={3} maxLength={5000} /></label><label className="wide">Diagnosis<textarea name="diagnosis" rows={2} maxLength={500} /></label><label className="wide">Treatment plan<textarea name="treatmentPlan" rows={3} maxLength={5000} /></label><label>Follow-up date<input name="followUpDate" type="date" /></label><label className="wide">Prescription notes<textarea name="prescriptionNotes" rows={2} maxLength={5000} /></label><div className="wide medicine-section"><strong>Prescription item · optional</strong><span>Medication catalogue lookup and POS stock checks will be connected in a later step.</span></div><label className="wide">Medicine name<input name="medicationName" maxLength={180} placeholder="Type medicine name" /></label><label>Dose<input name="dose" maxLength={120} placeholder="e.g. 500 mg" /></label><label>Frequency<input name="frequency" maxLength={120} placeholder="e.g. twice daily" /></label><label>Duration (days)<input name="durationDays" type="number" min="1" step="1" /></label><label>Quantity<input name="quantity" type="number" min="1" step="1" /></label><label className="wide">Instructions<input name="instructions" maxLength={500} placeholder="e.g. after meals" /></label><label className="wide check-label"><input name="requiresPosConfirmation" type="checkbox" defaultChecked /> Send prescription and bill to POS for confirmation</label></div><div className="dialog-actions"><button type="button" className="secondary" onClick={() => setShowConsultation(false)}>Cancel</button><button className="primary" type="submit">Save consultation →</button></div></form></div></div>}
  </div>
}
function LoginPage({onSubmit,busy,notice}:{onSubmit:(event:FormEvent<HTMLFormElement>)=>void;busy:boolean;notice:string}){return <main className="login-shell"><section className="login-card"><div className="brand-mark login-mark">✚</div><div className="login-eyebrow">CLINIC BRANCH WORKSPACE</div><h1>{busy ? 'Checking your session' : 'Welcome back'}</h1><p>{busy ? 'Connecting securely to the branch server…' : 'Sign in with your branch staff account.'}</p>{notice && <div className="login-notice" role="alert">{notice}</div>}<form onSubmit={onSubmit}><label>Email address<input name="email" type="email" autoComplete="username" required maxLength={254} /></label><label>Password<input name="password" type="password" autoComplete="current-password" required maxLength={200} /></label><button className="primary login-submit" disabled={busy} type="submit">{busy ? 'Please wait…' : 'Sign in'}</button></form><small>Use an account created by your branch administrator.</small></section></main>}
function Stat({label,value,detail,icon,tone}:{label:string;value:number;detail:string;icon:string;tone:string}){return <div className="stat"><div className={`stat-icon ${tone}`}>{icon}</div><div className="stat-label">{label}</div><div className="stat-value">{value}<span>↗</span></div><div className="stat-detail">{detail}</div></div>}
export default App
