import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import './App.css'
import AdminSettings from './AdminSettings'
import PatientsWorkspace from './PatientsWorkspace'
import VitalsWorkspace from './VitalsWorkspace'
import PrescriptionBuilder from './PrescriptionBuilder'
import PosHandoffWorkspace from './PosHandoffWorkspace'
import ReportsWorkspace from './ReportsWorkspace'
import AppointmentsWorkspace from './AppointmentsWorkspace'
import ConsultationsWorkspace from './ConsultationsWorkspace'
import LabPatientsWorkspace from './LabPatientsWorkspace'
import MyAccountWorkspace from './MyAccountWorkspace'
import ConsultationConfirmationDialog, { type ConsultationPreviewItem } from './ConsultationConfirmationDialog'
import QuickTextarea from './QuickTextarea'

type Stage = 'Waiting for vitals' | 'Waiting for doctor' | 'Awaiting POS' | 'Completed'
type VitalSet = { heightCm: number | null; weightKg: number | null; bpSystolic: number | null; bpDiastolic: number | null; pulse: number | null; temperatureF: number | null; spo2: number | null; respiratoryRate: number | null; bloodSugar: number | null; notes: string | null }
type Patient = { id: string; name: string; mrn: string; phone: string; visit: string; visitDate: string; stage: Stage; doctor: string; time: string; vitals: VitalSet | null }
type AuthUser = { id: string; branchId: string; email: string; fullName: string; role: 'receptionist' | 'doctor' | 'admin' }
type DoctorOption = { id: string; fullName: string }
type DashboardSummary = { visitDate: string; visitCount: number; activeVisits: number; waitingVitals: number; waitingDoctor: number; awaitingPos: number; completedVisits: number }
type View = 'Dashboard' | 'Active chart' | 'Appointments' | 'Lab patients' | 'Patients' | 'Vitals' | 'Consultations' | 'Billing' | 'Reports' | 'My account' | 'Settings'
const savedBranchApi = localStorage.getItem('clinicos_branch_api_url')
const branchServerPage = window.location.protocol !== 'file:' && window.location.port === '3001'
const defaultBranchApi = window.location.protocol === 'file:' ? 'http://127.0.0.1:3001' : branchServerPage ? window.location.origin : `${window.location.protocol}//${window.location.hostname}:3001`
const branchApi = import.meta.env.VITE_BRANCH_API_URL ?? (branchServerPage ? defaultBranchApi : savedBranchApi ?? defaultBranchApi)
const nav: { group: string; items: View[] }[] = [
  { group: 'WORKSPACE', items: ['Dashboard', 'Active chart'] },
  { group: 'FRONT OFFICE', items: ['Appointments', 'Lab patients'] },
  { group: 'CLINICAL', items: ['Patients', 'Vitals', 'Consultations'] },
  { group: 'OPERATIONS', items: ['Billing'] },
  { group: 'MANAGEMENT', items: ['Reports', 'My account', 'Settings'] },
]
const visitReasonSuggestions = ['Fever', 'Cough', 'Cold', 'Headache', 'Body pain', 'Chest pain', 'Abdominal pain', 'Vomiting', 'Diarrhea', 'Dizziness', 'Shortness of breath', 'Sore throat']
const conditionSuggestions = ['No', 'Diabetes', 'Hypertension', 'Asthma', 'Heart disease', 'Kidney disease']
const medicationSuggestions = ['No', 'Metformin', 'Losartan', 'Amlodipine', 'Insulin']
const hospitalizationSuggestions = ['No', 'Surgery', 'Accident', 'Admission', 'ICU']
const allergySuggestions = ['No', 'Penicillin', 'Aspirin', 'NSAIDs', 'Sulfa', 'Food allergy']
const historySuggestions = ['Acute onset', 'Gradual onset', 'Since yesterday', 'For 3 days', 'Worsening', 'Recurrent', 'No fever', 'No vomiting']
const examinationSuggestions = ['Alert', 'Febrile', 'Afebrile', 'Hydrated', 'Chest clear', 'Abdomen soft', 'No distress', 'Stable']
const planSuggestions = ['Medication started', 'Review if worsening', 'Rest advised', 'Hydration advised', 'Follow up advised', 'Refer if no improvement']
const stageClass: Record<Stage, string> = {
  'Waiting for vitals': 'sky', 'Waiting for doctor': 'amber', 'Awaiting POS': 'violet', Completed: 'green',
}
function initials(name: string) { return name.split(' ').map(x => x[0]).join('').slice(0, 2).toUpperCase() }
function dateInTimezone(timezone: string) { const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()); const values = Object.fromEntries(parts.map(part => [part.type, part.value])); return `${values.year}-${values.month}-${values.day}` }
function formatCalendarDate(value: string) { const [year, month, day] = value.slice(0, 10).split('-'); return `${day}/${month}/${year}` }
function mapVisitRows(rows: Record<string, string | number | null>[], timezone: string): Patient[] {
  const statuses: Record<string, Stage> = {
    WAITING_VITALS: 'Waiting for vitals', WAITING_DOCTOR: 'Waiting for doctor',
    AWAITING_POS: 'Awaiting POS', COMPLETED: 'Completed',
  }
  return rows.map(row => ({
    id: String(row.visitId), name: `${row.firstName} ${row.lastName}`, mrn: String(row.mrn), phone: String(row.phone),
    visit: String(row.chartNumber), stage: statuses[String(row.status)] ?? 'Waiting for vitals',
    visitDate: String(row.visitDate),
    vitals: row.heightCm === null ? null : {
      heightCm: Number(row.heightCm), weightKg: Number(row.weightKg), bpSystolic: Number(row.bpSystolic),
      bpDiastolic: Number(row.bpDiastolic), pulse: Number(row.pulse), temperatureF: Number(row.temperatureC) * 9 / 5 + 32,
      spo2: Number(row.spo2), respiratoryRate: row.respiratoryRate === null ? null : Number(row.respiratoryRate),
      bloodSugar: row.bloodSugar === null ? null : Number(row.bloodSugar), notes: row.vitalNotes == null ? null : String(row.vitalNotes),
    },
    doctor: String(row.doctor),
    time: new Date(String(row.createdAt)).toLocaleTimeString('en-LK', { timeZone: timezone, hour: '2-digit', minute: '2-digit' }),
  }))
}
function Icon({ name }: { name: string }) {
  const shapes: Record<string, string> = { Dashboard: '▦', 'Active chart': '◫', Appointments: '▣', 'Lab patients': '⚗', Patients: '♙', Vitals: '♥', Consultations: '✚', Billing: '▤', Reports: '▥', 'My account': '♙', Settings: '⚙' }
  return <span className="nav-icon" aria-hidden="true">{shapes[name] ?? '•'}</span>
}
function App() {
  const [view, setView] = useState<View>('Dashboard')
  const [patients, setPatients] = useState<Patient[]>([])
  const [doctors, setDoctors] = useState<DoctorOption[]>([])
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('All visits')
  const [dashboardDate, setDashboardDate] = useState(() => dateInTimezone('Asia/Colombo'))
  const [dashboardSummary, setDashboardSummary] = useState<DashboardSummary | null>(null)
  const [showRegistration, setShowRegistration] = useState(false)
  const [registrationIdentityType, setRegistrationIdentityType] = useState('NOID')
  const [showVitals, setShowVitals] = useState(false)
  const [showConsultation, setShowConsultation] = useState(false)
  const [consultationPreview, setConsultationPreview] = useState<ConsultationPreviewItem[] | null>(null)
  const consultationFormRef = useRef<HTMLFormElement>(null)
  const submitConfirmedConsultation = useRef(false)
  const [selected, setSelected] = useState<Patient | null>(null)
  const [notice, setNotice] = useState('')
  const [showMenu, setShowMenu] = useState(false)
  const [serverState, setServerState] = useState<'checking' | 'connected' | 'offline'>('checking')
  const [authToken, setAuthToken] = useState(() => sessionStorage.getItem('clinicos_session') ?? '')
  const [authUser, setAuthUser] = useState<AuthUser | null>(null)
  const [permissions, setPermissions] = useState<Record<string, boolean>>({})
  const [branchName, setBranchName] = useState('Branch')
  const [branchTimezone, setBranchTimezone] = useState('Asia/Colombo')
  const [authChecking, setAuthChecking] = useState(true)
  const [loginNotice, setLoginNotice] = useState('')
  const [loginBusy, setLoginBusy] = useState(false)
  const [connectionBusy, setConnectionBusy] = useState(false)
  const [discoveringBranches, setDiscoveringBranches] = useState(false)
  const [discoveredBranches, setDiscoveredBranches] = useState<Array<{ branchId: string; branchName: string; address: string }>>([])
  const [localBranchConfigured, setLocalBranchConfigured] = useState(false)
  const [localServerError, setLocalServerError] = useState('')
  const [setupBusy, setSetupBusy] = useState(false)
  const [localServerRetryBusy, setLocalServerRetryBusy] = useState(false)
  const [setupProgress, setSetupProgress] = useState('')
  const [databaseInstallBusy, setDatabaseInstallBusy] = useState(false)
  const [databaseServiceReady, setDatabaseServiceReady] = useState(false)

  useEffect(() => {
    let active = true
    window.clinicOS?.localBranchStatus().then(status => {
      if (!active) return
      setLocalBranchConfigured(status.configured)
      setLocalServerError(status.error)
      if (status.error) setLoginNotice(`The saved local branch server did not start: ${status.error}`)
    }).catch(() => {})
    return () => { active = false }
  }, [])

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
        const permissionResponse = await fetch(`${branchApi}/api/auth/permissions`, { headers: { Authorization: `Bearer ${authToken}` } })
        const permissionData = await permissionResponse.json()
        if (!permissionResponse.ok || !permissionData.permissions) throw new Error('Could not load your branch permissions')
        if (!active) return
        setAuthUser(session.user); setPermissions(permissionData.permissions)
        const [healthResponse, visitsResponse, branchResponse, doctorsResponse] = await Promise.all([
          fetch(`${branchApi}/api/health`), permissionData.permissions['visits.view'] ? fetch(`${branchApi}/api/visits`, { headers: { Authorization: `Bearer ${authToken}` } }) : Promise.resolve(new Response('[]')),
          fetch(`${branchApi}/api/branch`, { headers: { Authorization: `Bearer ${authToken}` } }),
          permissionData.permissions['patients.manage'] ? fetch(`${branchApi}/api/clinic/doctors`, { headers: { Authorization: `Bearer ${authToken}` } }) : Promise.resolve(new Response('[]')),
        ])
        if (!healthResponse.ok || !visitsResponse.ok || !branchResponse.ok || !doctorsResponse.ok) throw new Error('Branch API unavailable')
        const [visits, branch, doctorRows] = await Promise.all([visitsResponse.json(), branchResponse.json(), doctorsResponse.json()])
        if (!Array.isArray(visits)) throw new Error('Invalid branch response')
        if (!Array.isArray(doctorRows)) throw new Error('Invalid doctor list response')
        if (!active) return
        setBranchName(branch.branchName); setBranchTimezone(branch.timezone); setDoctors(doctorRows)
        setDashboardDate(dateInTimezone(branch.timezone))
        setPatients(mapVisitRows(visits, branch.timezone))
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
    if (!authToken || !authUser || authUser.role === 'admin') return
    let active = true
    const refreshPermissions = async () => {
      try {
        const response = await fetch(`${branchApi}/api/auth/permissions`, { headers: { Authorization: `Bearer ${authToken}` }, signal: AbortSignal.timeout(5000) })
        const result = await response.json()
        if (response.ok && active && result.permissions) setPermissions(result.permissions)
      } catch { /* Keep the last confirmed access list during a branch outage. */ }
    }
    const timer = window.setInterval(() => void refreshPermissions(), 10_000)
    return () => { active = false; window.clearInterval(timer) }
  }, [authToken, authUser])

  useEffect(() => {
    if (!authToken || !authUser || permissions['visits.view'] !== true) return
    let active = true
    let refreshing = false
    const refreshVisits = async () => {
      if (refreshing) return
      refreshing = true
      try {
        const visitQuery = new URLSearchParams()
        if (view === 'Dashboard') visitQuery.set('visitDate', dashboardDate)
        const queryString = visitQuery.toString()
        const visitsRequest = fetch(`${branchApi}/api/visits${queryString ? `?${queryString}` : ''}`, {
          headers: { Authorization: `Bearer ${authToken}` }, signal: AbortSignal.timeout(5000),
        })
        const summaryRequest = view === 'Dashboard' ? fetch(`${branchApi}/api/dashboard/summary?visitDate=${encodeURIComponent(dashboardDate)}`, {
          headers: { Authorization: `Bearer ${authToken}` }, signal: AbortSignal.timeout(5000),
        }) : Promise.resolve(null)
        const [response, summaryResponse] = await Promise.all([visitsRequest, summaryRequest])
        if (response.status === 401 || summaryResponse?.status === 401) {
          sessionStorage.removeItem('clinicos_session'); setAuthToken(''); setAuthUser(null)
          return
        }
        if (!response.ok || (summaryResponse && !summaryResponse.ok)) throw new Error('Branch queue unavailable')
        const rows = await response.json()
        if (!Array.isArray(rows)) throw new Error('Invalid branch queue response')
        if (!active) return
        const latest = mapVisitRows(rows, branchTimezone)
        const summary = summaryResponse ? await summaryResponse.json() : null
        setPatients(latest)
        if (summary && summary.visitDate === dashboardDate) setDashboardSummary(summary)
        setSelected(current => current ? latest.find(visit => visit.id === current.id) ?? current : null)
        setServerState('connected')
      } catch {
        if (active) setServerState('offline')
      } finally { refreshing = false }
    }
    void refreshVisits()
    const timer = window.setInterval(() => void refreshVisits(), 5000)
    return () => { active = false; window.clearInterval(timer) }
  }, [authToken, authUser, branchTimezone, view, dashboardDate, permissions])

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

  async function discoverBranchServers() {
    const discover = window.clinicOS?.discoverBranches
    if (!discover) {
      setLoginNotice('Automatic branch discovery is available in the desktop client. Enter the server address manually here.')
      return
    }
    setDiscoveringBranches(true); setDiscoveredBranches([]); setLoginNotice('Searching this network for ClinicOS branch servers…')
    try {
      const found = await discover()
      setDiscoveredBranches(found)
      setLoginNotice(found.length ? `Found ${found.length} branch server${found.length === 1 ? '' : 's'}. Select one, then check and connect.` : 'No branch servers found. Check that both computers are on the same LAN and the branch server is running.')
    } catch {
      setLoginNotice('Could not search this network. Enter the branch server address manually.')
    } finally { setDiscoveringBranches(false) }
  }

  async function setupLocalBranch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const setup = window.clinicOS?.setupLocalBranch
    if (!setup) return
    const form = new FormData(event.currentTarget)
    const payload = {
      branchName: String(form.get('branchName') ?? '').trim(),
      timezone: String(form.get('timezone') ?? '').trim(),
      databaseAdminUrl: String(form.get('databaseAdminUrl') ?? '').trim(),
      databaseName: String(form.get('databaseName') ?? '').trim(),
      databaseUser: String(form.get('databaseUser') ?? '').trim(),
      adminEmail: String(form.get('adminEmail') ?? '').trim(),
      adminName: String(form.get('adminName') ?? '').trim(),
      adminPassword: String(form.get('adminPassword') ?? ''),
    }
    setSetupBusy(true); setLoginNotice(''); setSetupProgress('Preparing local branch…')
    const unsubscribe = window.clinicOS?.onSetupProgress(message => setSetupProgress(message))
    try {
      const result = await setup(payload)
      localStorage.setItem('clinicos_branch_api_url', 'http://127.0.0.1:3001')
      setLocalBranchConfigured(true)
      setLocalServerError('')
      setLoginNotice(`Branch server “${result.branchName}” is ready. Sign in with the administrator account you created.`)
      setSetupProgress('Setup complete. You can now sign in.')
    } catch (error) {
      setLoginNotice(error instanceof Error ? error.message : 'Local branch setup could not be completed.')
      const status = await window.clinicOS?.localBranchStatus().catch(() => null)
      if (status) {
        setLocalBranchConfigured(status.configured)
        setLocalServerError(status.error)
      }
    } finally {
      unsubscribe?.()
      setSetupBusy(false)
    }
  }

  async function retryLocalBranchServer() {
    const retry = window.clinicOS?.retryLocalBranch
    if (!retry) return
    setLocalServerRetryBusy(true); setLoginNotice('Starting the saved local branch server…')
    try {
      await retry()
      setLocalServerError('')
      setLoginNotice('Local branch server is ready. Sign in with your branch administrator account.')
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Local branch server did not start.'
      setLocalServerError(message); setLoginNotice(message)
    } finally { setLocalServerRetryBusy(false) }
  }

  async function installLocalDatabase() {
    const install = window.clinicOS?.installLocalDatabase
    if (!install) return
    setDatabaseInstallBusy(true); setLoginNotice(''); setSetupProgress('Checking the local database service…')
    try {
      await install()
      setDatabaseServiceReady(true)
      setSetupProgress('Database service is ready. Enter its root connection URL below.')
    } catch (error) {
      setLoginNotice(error instanceof Error ? error.message : 'Database installation could not be completed.')
    } finally { setDatabaseInstallBusy(false) }
  }

  async function configureBranchServer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setConnectionBusy(true); setLoginNotice('')
    const form = new FormData(event.currentTarget)
    let target: URL
    try {
      target = new URL(String(form.get('branchServerUrl')).trim())
      if (!['http:', 'https:'].includes(target.protocol) || target.pathname !== '/' || target.search || target.hash) throw new Error()
    } catch {
      setLoginNotice('Enter the branch server address, for example http://192.168.1.20:3001.')
      setConnectionBusy(false)
      return
    }
    const address = target.origin
    try {
      const response = await fetch(`${address}/api/health`, { signal: AbortSignal.timeout(5000) })
      if (!response.ok) throw new Error('The address responded, but it is not a clinicOS branch server.')
      const health = await response.json()
      if (!health.ok || !health.branchId) throw new Error('The address responded, but it is not a clinicOS branch server.')
      localStorage.setItem('clinicos_branch_api_url', address)
      sessionStorage.removeItem('clinicos_session')
      window.location.reload()
    } catch (error) {
      setLoginNotice(error instanceof Error && error.name === 'TimeoutError'
        ? 'The branch server did not respond within 5 seconds. Check that it is running and both computers are on the same network.'
        : error instanceof Error ? error.message : 'Could not reach that branch server. Check the address and network.')
    } finally { setConnectionBusy(false) }
  }

  async function signOut() {
    try { if (authToken) await fetch(`${branchApi}/api/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${authToken}` } }) } catch { /* clear the local session even if the branch server is offline */ }
    sessionStorage.removeItem('clinicos_session'); setAuthToken(''); setAuthUser(null); setPatients([]); setView('Dashboard')
  }

  const visible = useMemo(() => patients.filter(p => {
    const matches = `${p.name} ${p.mrn} ${p.phone} ${p.visit}`.toLowerCase().includes(search.toLowerCase())
    const matchesDate = view !== 'Dashboard' || p.visitDate === dashboardDate
    return matches && matchesDate && (filter === 'All visits' || p.stage === filter)
  }), [patients, search, filter, view, dashboardDate])
  const dashboardPatients = patients.filter(p => p.visitDate === dashboardDate)
  const countedPatients = view === 'Dashboard' ? dashboardPatients : patients
  const summaryIsCurrent = dashboardSummary?.visitDate === dashboardDate
  const counts = {
    active: view === 'Dashboard' && summaryIsCurrent ? dashboardSummary.activeVisits : countedPatients.filter(p => p.stage !== 'Completed').length,
    vitals: view === 'Dashboard' && summaryIsCurrent ? dashboardSummary.waitingVitals : countedPatients.filter(p => p.stage === 'Waiting for vitals').length,
    doctor: view === 'Dashboard' && summaryIsCurrent ? dashboardSummary.waitingDoctor : countedPatients.filter(p => p.stage === 'Waiting for doctor').length,
    pos: view === 'Dashboard' && summaryIsCurrent ? dashboardSummary.awaitingPos : countedPatients.filter(p => p.stage === 'Awaiting POS').length,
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
        body: JSON.stringify({ firstName: form.get('firstName'), lastName: form.get('lastName'), phone, address: form.get('address'), doctorId: form.get('doctorId'), visitDate: form.get('visitDate'), identityType: form.get('identityType'), identityNumber: form.get('identityNumber'), dateOfBirth: form.get('dateOfBirth') }),
      })
      const result = await response.json()
      if (!response.ok) { setNotice(result.error ?? 'Patient could not be registered.'); return }
      const patient: Patient = {
        id: result.id, name, phone, mrn: result.mrn, visit: result.chartNumber,
        stage: 'Waiting for vitals', visitDate: result.visitDate, doctor: result.doctor,
        time: new Date().toLocaleTimeString('en-LK', { timeZone: branchTimezone, hour: '2-digit', minute: '2-digit' }), vitals: null,
      }
      setPatients(list => [patient, ...list]); setShowRegistration(false); setView('Active chart')
      setNotice(`${name} registered and saved to the branch development database.`)
    } catch {
      setServerState('offline'); setNotice('Connection was lost during registration. The branch may have saved the patient and visit; check Patients or Active chart before retrying.')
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
      const updated = { ...selected, stage: 'Waiting for doctor' as Stage, vitals: { heightCm: Number(values.heightCm), weightKg: Number(values.weightKg), bpSystolic: Number(values.bpSystolic), bpDiastolic: Number(values.bpDiastolic), pulse: Number(values.pulse), temperatureF: Number(values.temperatureF), spo2: Number(values.spo2), respiratoryRate: values.respRate ? Number(values.respRate) : null, bloodSugar: values.bloodSugar ? Number(values.bloodSugar) : null, notes: null } }
      setPatients(list => list.map(p => p.id === selected.id ? updated : p))
      setSelected(updated); setShowVitals(false)
      setNotice(`Vitals saved. ${result.doctorToken} entered the doctor queue.`)
    } catch {
      setServerState('offline'); setNotice('Connection was lost during the Vitals save. The branch may have saved it; reconnect and submit again to confirm the result. Repeated saves are handled safely.')
    }
  }
  async function saveConsultation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selected) return
    const form = new FormData(event.currentTarget)
    if (!submitConfirmedConsultation.current) {
      let items: ConsultationPreviewItem[]
      try {
        const parsed: unknown = JSON.parse(String(form.get('prescriptionItems') ?? '[]'))
        if (!Array.isArray(parsed) || parsed.some(item => !item || typeof item !== 'object' || Array.isArray(item))) throw new Error('invalid')
        items = parsed as ConsultationPreviewItem[]
      }
      catch { setNotice('Prescription list is invalid. Review the items and try again.'); return }
      setConsultationPreview(items)
      return
    }
    submitConfirmedConsultation.current = false
    setConsultationPreview(null)
    const parseObject = (keys: string[], checkbox: string) => {
      const result: Record<string, unknown> = { issued: form.get(checkbox) === 'on' }
      for (const key of keys) result[key] = String(form.get(key) ?? '').trim()
      return result.issued || Object.entries(result).some(([key, value]) => key !== 'issued' && String(value ?? '').trim() !== '') ? result : null
    }
    const prescriptionItems: unknown[] = JSON.parse(String(form.get('prescriptionItems') ?? '[]'))
    const vitals = {
      heightCm: form.get('heightCm'), weightKg: form.get('weightKg'), bpSystolic: form.get('bpSystolic'),
      bpDiastolic: form.get('bpDiastolic'), pulse: form.get('pulse'), temperatureF: form.get('temperatureF'),
      spo2: form.get('spo2'), respiratoryRate: form.get('respiratoryRate'), bloodSugar: form.get('bloodSugar'),
    }
    const payload = {
      visitReason: form.get('visitReason'), pastConditions: form.get('pastConditions'), currentMedications: form.get('currentMedications'),
      previousHospitalizations: form.get('previousHospitalizations'), allergies: form.get('allergies'), history: form.get('history'),
      examination: form.get('examination'), diagnosis: form.get('diagnosis'), treatmentPlan: form.get('treatmentPlan'),
      followUpDate: form.get('followUpDate'), prescriptionNotes: form.get('prescriptionNotes'), vitalNotes: form.get('vitalNotes'),
      vitals, isFreeConsultation: form.get('consultationCharge') === 'free',
      requiresPosConfirmation: form.get('requiresPosConfirmation') === 'on', prescriptionItems,
      medicalForWork: (() => { const document = parseObject(['restDays', 'validFrom', 'validTo', 'recipient', 'workplace', 'patientPost', 'personalAddress', 'medicalForWorkNotes'], 'issueMedicalForWork'); return document && { ...document, notes: document.medicalForWorkNotes } })(),
      referral: (() => { const document = parseObject(['referralTarget', 'referralNotes'], 'issueReferral'); return document && { ...document, referredTo: document.referralTarget, notes: document.referralNotes } })(),
    }
    try {
      const response = await fetch(`${branchApi}/api/visits/${selected.id}/consultation`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` }, body: JSON.stringify(payload),
      })
      const result = await response.json()
      if (!response.ok) { setNotice(result.error ?? 'Consultation could not be saved.'); return }
      const stage: Stage = result.status === 'AWAITING_POS' ? 'Awaiting POS' : 'Completed'
      const updated = { ...selected, stage, vitals: { heightCm: Number(vitals.heightCm), weightKg: Number(vitals.weightKg), bpSystolic: Number(vitals.bpSystolic), bpDiastolic: Number(vitals.bpDiastolic), pulse: Number(vitals.pulse), temperatureF: Number(vitals.temperatureF), spo2: Number(vitals.spo2), respiratoryRate: vitals.respiratoryRate ? Number(vitals.respiratoryRate) : null, bloodSugar: vitals.bloodSugar ? Number(vitals.bloodSugar) : null, notes: String(form.get('vitalNotes') ?? '') || null } }
      setPatients(list => list.map(p => p.id === selected.id ? updated : p))
      setSelected(updated); setShowConsultation(false)
      setNotice(stage === 'Awaiting POS' ? 'Consultation saved. Visit is waiting for POS.' : 'No-charge consultation saved and visit completed.')
    } catch {
      setServerState('offline'); setNotice('Connection was lost during the consultation save. The branch may have saved it; reconnect and submit again to confirm the result. Repeated saves are handled safely.')
    }
  }
  const viewAccess: Record<View, boolean> = authUser ? {
    Dashboard: permissions['visits.view'] === true,
    'Active chart': permissions['visits.view'] === true,
    Appointments: permissions['appointments.view'] === true,
    'Lab patients': permissions['labs.view'] === true,
    Patients: permissions['patients.view'] === true,
    Vitals: permissions['vitals.view'] === true,
    Consultations: permissions['consultations.view'] === true,
    Billing: permissions['billing.view'] === true,
    Reports: ['reports.patients', 'reports.consultations', 'reports.vitals', 'reports.labRegistrations'].some(key => permissions[key] === true) || authUser.role === 'admin',
    'My account': true,
    Settings: authUser.role === 'admin',
  } : { Dashboard: false, 'Active chart': false, Appointments: false, 'Lab patients': false, Patients: false, Vitals: false, Consultations: false, Billing: false, Reports: false, 'My account': false, Settings: false }
  useEffect(() => {
    if (!authUser || viewAccess[view]) return
    setPatients([]); setSelected(null); setShowVitals(false); setShowConsultation(false)
    const nextView = (['Dashboard', 'Active chart', 'Appointments', 'Lab patients', 'Patients', 'Vitals', 'Consultations', 'Billing', 'Reports', 'My account', 'Settings'] as View[]).find(item => viewAccess[item])
    if (nextView) setView(nextView)
  }, [permissions, authUser, view])
  const title = view === 'Dashboard' ? `Good morning, ${authUser?.fullName.split(' ')[0] ?? 'there'}` : view === 'Billing' ? 'Billing handoffs' : view
  const subtitle = view === 'Dashboard' ? 'Here is what is happening at your branch today.' : view === 'Active chart' ? 'Follow every visit from reception through consultation.' : view === 'Billing' ? 'Track consultation bills through the existing POS system.' : view === 'Appointments' ? 'Book and track patient appointments at this branch.' : `Manage ${view.toLowerCase()} at this branch.`
  if (authChecking || !authToken || !authUser) return <LoginPage onSubmit={signIn} onConfigure={configureBranchServer} onDiscover={discoverBranchServers} onSetup={setupLocalBranch} onInstallDatabase={installLocalDatabase} onRetryLocalServer={retryLocalBranchServer} discoveredBranches={discoveredBranches} discovering={discoveringBranches} busy={loginBusy || authChecking} connectionBusy={connectionBusy} setupBusy={setupBusy} databaseInstallBusy={databaseInstallBusy} localServerRetryBusy={localServerRetryBusy} databaseServiceReady={databaseServiceReady} setupProgress={setupProgress} localBranchConfigured={localBranchConfigured} localServerError={localServerError} branchApi={branchApi} notice={loginNotice || (serverState === 'offline' && authToken ? 'Branch server is offline. Reconnect to verify your session.' : '')} />
  const visibleNav = nav.map(section => ({ ...section, items: section.items.filter(item => viewAccess[item]) })).filter(section => section.items.length > 0)
  return <div className="app-shell">
    <aside className={`sidebar ${showMenu ? 'mobile-open' : ''}`}>
      <div className="brand"><div className="brand-mark">✚</div><div><strong>clinic<span>OS</span></strong><small>BRANCH WORKSPACE</small></div></div>
      <div className="branch-card"><div className="branch-dot" /><div><strong>{branchName}</strong><span>Local branch</span></div><b>⌄</b></div>
      <nav>{visibleNav.map(section => <div className="nav-section" key={section.group}><div className="nav-group">{section.group}</div>{section.items.map(item => <button className={`nav-item ${view === item ? 'active' : ''}`} key={item} onClick={() => { setView(item); setShowMenu(false) }}><Icon name={item} />{item}{item === 'Active chart' && <em>{counts.active}</em>}{item === 'Billing' && counts.pos > 0 && <em>{counts.pos}</em>}</button>)}</div>)}</nav>
      <div className="sidebar-bottom"><div className="sync-pill"><span className={serverState === 'connected' ? 'online' : ''} /> {serverState === 'connected' ? 'Branch server connected' : serverState === 'checking' ? 'Connecting to branch…' : 'Branch server offline'}</div><div className="profile"><div className="profile-avatar">{initials(authUser.fullName)}</div><div><strong>{authUser.fullName}</strong><span>{authUser.role}</span></div><button className="signout-link" onClick={signOut}>Sign out</button></div></div>
    </aside>
    <main className="main">
      <header className="topbar"><div className="crumb"><button className="mobile-menu" onClick={() => setShowMenu(v => !v)} aria-label="Toggle menu">☰</button>Workspace <span>/</span> <strong>{view}</strong></div><div className="top-actions"><span className="demo-tag">BRANCH WORKSPACE</span><span className="today">{new Date().toLocaleDateString('en-GB', { timeZone: branchTimezone, day: 'numeric', month: 'short', year: 'numeric' })}</span><button className="circle" aria-label="Notifications">♧</button><div className="top-avatar">{initials(authUser.fullName)}</div></div></header>
      <div className="content"><div className="page-heading"><div><div className="eyebrow">CLINIC OPERATIONS <span>·</span> {branchName.toUpperCase()}</div><h1>{title}</h1><p>{subtitle}</p></div>{view === 'Patients' && permissions['patients.manage'] && <button className="primary" onClick={() => setShowRegistration(true)}>＋ New patient</button>}</div>
      {notice && <div className="notice" role="status"><span>ⓘ</span>{notice}<button onClick={() => setNotice('')} aria-label="Dismiss">×</button></div>}
      {view === 'Dashboard' && <><div className="section-head dashboard-section-head"><div><h2>Live patient flow</h2><p>Summary and visits for {formatCalendarDate(dashboardDate)}.</p></div><div className="dashboard-actions"><label>Activity date<input aria-label="Dashboard activity date" type="date" value={dashboardDate} max={dateInTimezone(branchTimezone)} onChange={event => setDashboardDate(event.target.value)} /></label><button className="text-button" onClick={() => setView('Active chart')}>View active chart →</button></div></div><div className="summary-grid"><Stat label="ACTIVE VISITS" value={counts.active} detail="Patients in progress" icon="◫" tone="blue"/><Stat label="WAITING FOR VITALS" value={counts.vitals} detail="Ready for nurse" icon="♥" tone="sky"/><Stat label="WAITING FOR DOCTOR" value={counts.doctor} detail="In consultation queue" icon="✚" tone="amber"/><Stat label="AWAITING POS" value={counts.pos} detail="Consultation finished" icon="▤" tone="violet"/></div></>}
      {(view === 'Dashboard' || view === 'Active chart' || view === 'Consultations') ? <><div className="panel"><div className="panel-top"><div><h3>{view === 'Consultations' ? 'Doctor queue' : view === 'Dashboard' ? `Visits on ${formatCalendarDate(dashboardDate)}` : 'Active visits'}</h3><p>{view === 'Dashboard' && summaryIsCurrent && dashboardSummary.visitCount > 200 ? `Showing latest 200 of ${dashboardSummary.visitCount} visits for this date` : `${visible.length} visits shown at this branch`}</p></div><div className="filters"><input aria-label="Search patients" placeholder="⌕  Search name, MRN, phone..." value={search} onChange={e => setSearch(e.target.value)}/><select aria-label="Filter visits" value={filter} onChange={e => setFilter(e.target.value)}><option>All visits</option>{Object.keys(stageClass).map(s => <option key={s}>{s}</option>)}</select></div></div><div className="table-wrap"><table><thead><tr><th>PATIENT</th><th>VISIT</th><th>DOCTOR</th><th>VISIT DATE · TIME</th><th>STATUS</th><th></th></tr></thead><tbody>{visible.map(p => <tr key={p.id}><td><div className="person"><span className="avatar">{initials(p.name)}</span><div><strong>{p.name}</strong><small>{p.mrn} · {p.phone}</small></div></div></td><td>{p.visit}</td><td>{p.doctor}</td><td>{formatCalendarDate(p.visitDate)} · {p.time}</td><td><span className={`status ${stageClass[p.stage]}`}><i/>{p.stage}</span></td><td><button className="row-action" onClick={() => setSelected(p)}>Open →</button></td></tr>)}</tbody></table>{visible.length === 0 && <div className="empty">No matching visits. Try another search or filter.</div>}</div></div>{view === 'Consultations' && <ConsultationsWorkspace api={branchApi} token={authToken} timezone={branchTimezone}/>}</>  : view === 'Appointments' ? <AppointmentsWorkspace api={branchApi} token={authToken} timezone={branchTimezone} canManage={permissions['appointments.manage'] === true}/> : view === 'Lab patients' ? <LabPatientsWorkspace api={branchApi} token={authToken} timezone={branchTimezone} canRegister={permissions['labs.register'] === true}/> : view === 'Vitals' ? <VitalsWorkspace api={branchApi} token={authToken} timezone={branchTimezone} waitingCount={counts.vitals}/> : view === 'Patients' ? <PatientsWorkspace api={branchApi} token={authToken} canEdit={['receptionist', 'admin'].includes(authUser.role)} timezone={branchTimezone} doctors={doctors} onVisitCreated={visit => { setPatients(list => [visit, ...list.filter(existing => existing.id !== visit.id)]); setView('Active chart'); setNotice(visit.stage === 'Waiting for doctor' ? `${visit.name} checked in directly to the doctor queue.` : `${visit.name} checked in and added to the vitals queue.`) }}/> : view === 'Reports' ? <ReportsWorkspace api={branchApi} token={authToken} timezone={branchTimezone} role={authUser.role} permissions={permissions}/> : view === 'Billing' && ['receptionist', 'admin'].includes(authUser.role) ? <PosHandoffWorkspace api={branchApi} token={authToken} timezone={branchTimezone} onSaleConfirmed={visitId => setPatients(list => list.map(patient => patient.id === visitId ? { ...patient, stage: 'Completed' } : patient))}/> : view === 'My account' ? <MyAccountWorkspace api={branchApi} token={authToken} user={authUser} onUserUpdate={user => setAuthUser(user)}/> : view === 'Settings' && authUser.role === 'admin' ? <AdminSettings api={branchApi} token={authToken} onBranchUpdate={branch => { setBranchName(branch.branchName); setBranchTimezone(branch.timezone) }}/> : <div className="panel placeholder"><span className="placeholder-icon">▤</span><h2>{view} workspace</h2><p>{view === 'Settings' ? 'Only a branch administrator can manage settings.' : view === 'Billing' ? 'Only reception and admin can process Clinic billing handoffs.' : 'This area is planned. The first runnable slice focuses on the patient journey.'}</p></div>}
      <div className="demo-foot">Development preview · Use synthetic records while the branch workflow is being validated</div>
      </div>
    </main>
    {showRegistration && <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) setShowRegistration(false) }}><div className="dialog"><div className="dialog-head"><div><div className="eyebrow">RECEPTION</div><h2>Register a patient</h2><p>Create a patient record and reception visit.</p></div><button onClick={() => setShowRegistration(false)} aria-label="Close">×</button></div><form onSubmit={register}><div className="form-grid"><label>First name<input name="firstName" required placeholder="First name" /></label><label>Last name<input name="lastName" required placeholder="Last name" /></label><label>Phone number<input name="phone" required pattern="0[1-9][0-9]{8}" placeholder="07XXXXXXXX" maxLength={10}/></label><label>Visit date<input name="visitDate" type="date" defaultValue={dateInTimezone(branchTimezone)} max={dateInTimezone(branchTimezone)} required /></label><label>ID type<select name="identityType" value={registrationIdentityType} onChange={event => setRegistrationIdentityType(event.target.value)}><option value="NOID">No ID</option><option value="NIC">National ID (NIC)</option><option value="CLERGY">Clergy ID</option><option value="SENIOR">Senior ID</option><option value="OTHER">Other / Passport</option></select></label><label>ID number<input name="identityNumber" placeholder={registrationIdentityType === 'NOID' ? 'Generated automatically' : 'Enter ID number'} required={registrationIdentityType !== 'NOID'} disabled={registrationIdentityType === 'NOID'} maxLength={32}/></label><label>Date of birth<input name="dateOfBirth" type="date" max={dateInTimezone(branchTimezone)} required={registrationIdentityType === 'SENIOR'}/></label><label className="wide">Address<input name="address" required placeholder="Patient address" /></label><label className="wide">Assigned doctor<select name="doctorId" required defaultValue=""><option value="" disabled>{doctors.length ? 'Select an active doctor' : 'No active doctors configured'}</option>{doctors.map(doctor => <option key={doctor.id} value={doctor.id}>{doctor.fullName}</option>)}</select></label></div>{!doctors.length && <p className="dialog-note">Create an active doctor account in Settings → Staff accounts before registering patients.</p>}<div className="dialog-actions"><button type="button" className="secondary" onClick={() => setShowRegistration(false)}>Cancel</button><button className="primary" type="submit" disabled={!doctors.length}>Register & queue →</button></div></form></div></div>}
    {selected && <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) setSelected(null) }}><div className="dialog"><div className="dialog-head"><div><div className="eyebrow">VISIT {selected.visit}</div><h2>{selected.name}</h2><p>{selected.mrn} · {selected.phone}</p></div><button onClick={() => setSelected(null)} aria-label="Close">×</button></div><div className="visit-detail"><div><small>CURRENT STAGE</small><span className={`status ${stageClass[selected.stage]}`}><i/>{selected.stage}</span></div><div><small>ASSIGNED DOCTOR</small><strong>{selected.doctor}</strong></div><div><small>ARRIVAL</small><strong>{selected.time}</strong></div></div><p className="dialog-note">Development preview. Do not enter real patient information.</p><div className="dialog-actions"><button className="secondary" onClick={() => setSelected(null)}>Close</button>{selected.stage === 'Waiting for vitals' && permissions['vitals.record'] && serverState === 'connected' && <button className="primary" onClick={() => setShowVitals(true)}>Record vitals →</button>}{selected.stage === 'Waiting for doctor' && permissions['consultations.save'] && serverState === 'connected' && <button className="primary" onClick={() => setShowConsultation(true)}>Open consultation →</button>}</div></div></div>}
    {showVitals && selected && <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) setShowVitals(false) }}><div className="dialog"><div className="dialog-head"><div><div className="eyebrow">VITALS · {selected.visit}</div><h2>Record measurements</h2><p>{selected.name} · Branch development server</p></div><button onClick={() => setShowVitals(false)} aria-label="Close">×</button></div><form onSubmit={saveVitals}><div className="form-grid"><label>Height (cm)<input name="heightCm" type="number" min="0.1" step="0.1" required /></label><label>Weight (kg)<input name="weightKg" type="number" min="0.1" step="0.1" required /></label><label>Systolic BP<input name="bpSystolic" type="number" min="1" required /></label><label>Diastolic BP<input name="bpDiastolic" type="number" min="1" required /></label><label>Pulse (bpm)<input name="pulse" type="number" min="1" required /></label><label>SpO2 (%)<input name="spo2" type="number" min="1" required /></label><label>Temperature (°F)<input name="temperatureF" type="number" min="0.1" step="0.1" required /></label><label>Respiratory rate<input name="respRate" type="number" min="1" /></label><label>Blood sugar<input name="bloodSugar" type="number" min="0.1" step="0.1" /></label></div><div className="dialog-actions"><button type="button" className="secondary" onClick={() => setShowVitals(false)}>Cancel</button><button className="primary" type="submit">Save & send to doctor →</button></div></form></div></div>}
    {showConsultation && selected && <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) setShowConsultation(false) }}><div className="dialog consultation-dialog"><div className="dialog-head"><div><div className="eyebrow">DOCTOR · {selected.visit}</div><h2>Complete consultation</h2><p>{selected.name} · Visit {selected.visit}</p></div><button onClick={() => setShowConsultation(false)} aria-label="Close">×</button></div><form ref={consultationFormRef} onSubmit={saveConsultation}><div className="consultation-form">
      <section className="consultation-section"><div className="consultation-section-title"><span>01</span><div><h3>Visit and patient history</h3><p>Record the reason for today's visit and relevant background.</p></div></div><div className="form-grid consultation-grid"><label>Consultation charge<select name="consultationCharge"><option value="charged">Charge consultation</option><option value="free">Free consultation</option></select></label><label>Follow-up date<input name="followUpDate" type="date" /></label><QuickTextarea label="Visit reason" name="visitReason" options={visitReasonSuggestions} maxLength={2000} /><QuickTextarea label="Past conditions" name="pastConditions" options={conditionSuggestions} maxLength={5000} /><QuickTextarea label="Current medications" name="currentMedications" options={medicationSuggestions} maxLength={5000} /><QuickTextarea label="Previous hospitalizations" name="previousHospitalizations" options={hospitalizationSuggestions} maxLength={5000} /><QuickTextarea label="Allergies" name="allergies" options={allergySuggestions} maxLength={5000} /><QuickTextarea label="History of present illness" name="history" options={historySuggestions} maxLength={5000} rows={3} /></div></section>
      <section className="consultation-section"><div className="consultation-section-title"><span>02</span><div><h3>Examination and plan</h3><p>Document clinical findings, diagnosis, and next steps.</p></div></div><div className="form-grid consultation-grid"><QuickTextarea label="Examination" name="examination" options={examinationSuggestions} maxLength={5000} rows={3} /><label className="wide">Diagnosis<textarea name="diagnosis" rows={2} maxLength={500} /></label><QuickTextarea label="Treatment plan" name="treatmentPlan" options={planSuggestions} maxLength={5000} rows={3} /></div></section>
      <section className="consultation-section"><div className="consultation-section-title"><span>03</span><div><h3>Vitals</h3><p>Review or correct measurements before completing the consultation.</p></div></div><div className="form-grid consultation-grid"><label>Height (cm)<input name="heightCm" type="number" min="0.1" step="0.1" defaultValue={selected.vitals?.heightCm ?? ''} /></label><label>Weight (kg)<input name="weightKg" type="number" min="0.1" step="0.1" defaultValue={selected.vitals?.weightKg ?? ''} /></label><label>Systolic BP<input name="bpSystolic" type="number" min="1" step="1" defaultValue={selected.vitals?.bpSystolic ?? ''} /></label><label>Diastolic BP<input name="bpDiastolic" type="number" min="1" step="1" defaultValue={selected.vitals?.bpDiastolic ?? ''} /></label><label>Pulse (bpm)<input name="pulse" type="number" min="1" step="1" defaultValue={selected.vitals?.pulse ?? ''} /></label><label>Temperature (°F)<input name="temperatureF" type="number" min="0.1" step="0.1" defaultValue={selected.vitals?.temperatureF ?? ''} /></label><label>SpO2 (%)<input name="spo2" type="number" min="1" max="100" step="1" defaultValue={selected.vitals?.spo2 ?? ''} /></label><label>Respiratory rate<input name="respiratoryRate" type="number" min="1" step="1" defaultValue={selected.vitals?.respiratoryRate ?? ''} /></label><label>Blood sugar<input name="bloodSugar" type="number" min="0.1" step="0.1" defaultValue={selected.vitals?.bloodSugar ?? ''} /></label><label className="wide">Vitals notes<textarea name="vitalNotes" rows={2} maxLength={5000} defaultValue={selected.vitals?.notes ?? ''} /></label></div></section>
      <section className="consultation-section"><div className="consultation-section-title"><span>04</span><div><h3>Prescription and POS handoff</h3><p>Choose from medicines synced from Billing or enter a custom item. The selected product ID is passed to POS.</p></div></div><PrescriptionBuilder api={branchApi} token={authToken} /><label className="wide consultation-notes">Prescription notes<textarea name="prescriptionNotes" rows={2} maxLength={5000} /></label><label className="check-label consultation-pos"><input name="requiresPosConfirmation" type="checkbox" defaultChecked /> Send this visit to billing/POS for confirmation</label><p className="consultation-hint">Required when prescription or service items need billing. Clear this only for a no-charge visit with no billable items.</p></section>
      <section className="consultation-section"><div className="consultation-section-title"><span>05</span><div><h3>Optional documents</h3><p>Complete only when issuing a work certificate or referral.</p></div></div><div className="document-block"><label className="check-label"><input name="issueMedicalForWork" type="checkbox" /> Issue medical certificate for work</label><div className="form-grid consultation-grid document-fields"><label>Rest days<input name="restDays" type="number" min="0" max="365" step="1" /></label><label>Valid from<input name="validFrom" type="date" /></label><label>Valid to<input name="validTo" type="date" /></label><label>Recipient<input name="recipient" maxLength={240} /></label><label>Workplace<input name="workplace" maxLength={240} /></label><label>Patient's post<input name="patientPost" maxLength={160} /></label><label className="wide">Personal address<input name="personalAddress" maxLength={500} /></label><label className="wide">Certificate notes<textarea name="medicalForWorkNotes" rows={2} maxLength={5000} /></label></div></div><div className="document-block"><label className="check-label"><input name="issueReferral" type="checkbox" /> Issue referral</label><div className="form-grid consultation-grid document-fields"><label>Refer to<input name="referralTarget" maxLength={240} /></label><label className="wide">Referral notes<textarea name="referralNotes" rows={2} maxLength={5000} /></label></div></div></section>
      </div><div className="dialog-actions consultation-actions"><button type="button" className="secondary" onClick={() => setShowConsultation(false)}>Cancel</button><button className="primary" type="submit">Review and save →</button></div></form></div></div>}
    {consultationPreview !== null && <ConsultationConfirmationDialog items={consultationPreview} onEdit={() => setConsultationPreview(null)} onConfirm={() => {
      submitConfirmedConsultation.current = true
      setConsultationPreview(null)
      requestAnimationFrame(() => consultationFormRef.current?.requestSubmit())
    }} />}
  </div>
}
function LoginPage({onSubmit,onConfigure,onDiscover,onSetup,onInstallDatabase,onRetryLocalServer,discoveredBranches,discovering,busy,connectionBusy,setupBusy,databaseInstallBusy,localServerRetryBusy,databaseServiceReady,setupProgress,localBranchConfigured,localServerError,branchApi,notice}:{onSubmit:(event:FormEvent<HTMLFormElement>)=>void;onConfigure:(event:FormEvent<HTMLFormElement>)=>void;onDiscover:()=>void;onSetup:(event:FormEvent<HTMLFormElement>)=>void;onInstallDatabase:()=>void;onRetryLocalServer:()=>void;discoveredBranches:Array<{branchId:string;branchName:string;address:string}>;discovering:boolean;busy:boolean;connectionBusy:boolean;setupBusy:boolean;databaseInstallBusy:boolean;localServerRetryBusy:boolean;databaseServiceReady:boolean;setupProgress:string;localBranchConfigured:boolean;localServerError:string;branchApi:string;notice:string}){
  const [selectedAddress,setSelectedAddress]=useState(branchApi)
  return <main className="login-shell"><section className="login-card"><div className="brand-mark login-mark">✚</div><div className="login-eyebrow">CLINIC BRANCH WORKSPACE</div><h1>{busy ? 'Checking your session' : 'Welcome back'}</h1><p>{busy ? 'Connecting securely to the branch server…' : 'Sign in with your branch staff account.'}</p>{notice && <div className="login-notice" role="status">{notice}</div>}<form onSubmit={onSubmit}><label>Email address<input name="email" type="email" autoComplete="username" required maxLength={254} /></label><label>Password<input name="password" type="password" autoComplete="current-password" required maxLength={200} /></label><button className="primary login-submit" disabled={busy} type="submit">{busy ? 'Please wait…' : 'Sign in'}</button></form>
    {window.clinicOS?.desktop && localBranchConfigured && localServerError && <details className="login-server-config" open><summary>Local branch server needs attention</summary><p>{localServerError}</p><button className="secondary login-submit" type="button" onClick={onRetryLocalServer} disabled={localServerRetryBusy}>{localServerRetryBusy?'Starting local server…':'Retry local server startup'}</button></details>}
    {window.clinicOS?.desktop && !localBranchConfigured && <details className="login-server-config" open><summary>Set up this computer as a branch server</summary><p>Use this computer as your local clinic server. Install MariaDB as a Windows service, then create a fresh ClinicOS database and administrator.</p><small className="setup-platform-note">To allow branch computers to connect, keep the server computer on the clinic LAN and set its Windows network profile to Private. ClinicOS opens client and discovery access only for that private subnet.</small><button className="secondary login-submit" type="button" onClick={onInstallDatabase} disabled={databaseInstallBusy || window.clinicOS.platform !== 'win32'}>{databaseInstallBusy?'Opening database installer…':databaseServiceReady?'Check database service again':'Install or check database service'}</button>{window.clinicOS.platform!=='win32'&&<small className="setup-platform-note">The guided database installer is currently available on Windows. An existing local MySQL/MariaDB service can still be configured below.</small>}<form onSubmit={onSetup}><label>Branch name<input name="branchName" required maxLength={160} defaultValue="Clinic branch" /></label><label>Time zone<input name="timezone" required defaultValue="Asia/Colombo" /></label><label>Local database administrator URL<input name="databaseAdminUrl" type="password" autoComplete="off" placeholder="mysql://root:password@127.0.0.1:3306/mysql" required /></label><div className="form-grid setup-db-grid"><label>New database name<input name="databaseName" required defaultValue="clinicos_branch" pattern="[A-Za-z][A-Za-z0-9_]{0,62}" /></label><label>Local app account<input name="databaseUser" required defaultValue="clinicos_app" pattern="[A-Za-z][A-Za-z0-9_]{0,31}" /></label></div><div className="setup-divider"/><label>Administrator name<input name="adminName" required maxLength={160} defaultValue="Branch Administrator" /></label><label>Administrator email<input name="adminEmail" type="email" autoComplete="username" required maxLength={254} /></label><label>Administrator password<input name="adminPassword" type="password" autoComplete="new-password" required minLength={12} maxLength={200} /></label><button className="primary login-submit" type="submit" disabled={setupBusy}>{setupBusy?'Setting up local branch…':'Set up branch server'}</button>{setupProgress && <div className="setup-progress" role="status">{setupProgress}</div>}</form></details>}
    <details className="login-server-config"><summary>Connect this computer to a branch server</summary><p>Find a server on this local network or enter its address.</p>{window.clinicOS?.desktop && <><button className="secondary login-submit" type="button" onClick={onDiscover} disabled={discovering}>{discovering?'Searching local network…':'Find branch servers on this network'}</button>{discoveredBranches.length>0&&<div className="discovered-branches" aria-label="Discovered branch servers">{discoveredBranches.map(server=><button type="button" className={`discovered-branch${selectedAddress===server.address?' selected':''}`} key={server.branchId} onClick={()=>setSelectedAddress(server.address)}><strong>{server.branchName}</strong><span>{server.address}</span></button>)}</div>}</>}<form onSubmit={onConfigure}><label>Branch server address<input name="branchServerUrl" type="url" value={selectedAddress} onChange={event=>setSelectedAddress(event.target.value)} placeholder="http://192.168.1.20:3001" required /></label><button className="secondary login-submit" type="submit" disabled={connectionBusy}>{connectionBusy ? 'Checking server…' : 'Check and connect'}</button></form></details><small>Use an account created by your branch administrator.</small></section></main>
}
function Stat({label,value,detail,icon,tone}:{label:string;value:number;detail:string;icon:string;tone:string}){return <div className="stat"><div className={`stat-icon ${tone}`}>{icon}</div><div className="stat-label">{label}</div><div className="stat-value">{value}<span>↗</span></div><div className="stat-detail">{detail}</div></div>}
export default App
