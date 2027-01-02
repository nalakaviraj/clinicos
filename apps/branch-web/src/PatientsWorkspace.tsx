import { useEffect, useState, type FormEvent } from 'react'

type PatientRow = { id: string; mrn: string; firstName: string; lastName: string; phone: string; doctor: string; identityType: string; identityNumber: string; dateOfBirth: string | null; gender: string | null; version: number; visitCount: number; lastVisitAt: string | null }
type PatientRecord = PatientRow & { branchId: string; address: string; createdAt: string }
type ChartVisit = {
  visitId: string; chartNumber: string; status: string; visitDate: string; createdAt: string; diagnosis: string | null; history: string | null;
  examination: string | null; treatmentPlan: string | null; followUpDate: string | null; prescriptionNotes: string | null;
  heightCm: number | null; weightKg: number | null; bpSystolic: number | null; bpDiastolic: number | null;
  pulse: number | null; temperatureC: number | null; spo2: number | null; respiratoryRate: number | null; bloodSugar: number | null;
  prescriptionItems: { medicationName: string; dose: string; frequency: string; durationDays: number; quantity: number; instructions: string | null }[]
}
type Chart = { patient: PatientRecord; visits: ChartVisit[] }

function formatCalendarDate(value: string) { const [year, month, day] = value.slice(0, 10).split('-'); return `${day}/${month}/${year}` }
function branchToday(timezone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date())
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

export default function PatientsWorkspace({ api, token, canEdit, timezone, doctors, onVisitCreated }: { api: string; token: string; canEdit: boolean; timezone: string; doctors: { id: string; fullName: string }[]; onVisitCreated: (visit: { id: string; name: string; mrn: string; phone: string; visit: string; visitDate: string; stage: 'Waiting for vitals' | 'Waiting for doctor'; doctor: string; time: string; vitals: null }) => void }) {
  const [query, setQuery] = useState('')
  const [registeredFrom, setRegisteredFrom] = useState('')
  const [registeredTo, setRegisteredTo] = useState('')
  const [patients, setPatients] = useState<PatientRow[]>([])
  const [loading, setLoading] = useState(true)
  const [chart, setChart] = useState<Chart | null>(null)
  const [chartBusy, setChartBusy] = useState(false)
  const [editing, setEditing] = useState(false)
  const [notice, setNotice] = useState('')
  const [checkInId, setCheckInId] = useState('')
  const [checkInTarget, setCheckInTarget] = useState<PatientRow | null>(null)
  const [checkInDate, setCheckInDate] = useState('')
  const [skipVitals, setSkipVitals] = useState(false)

  function patientSearchUrl() {
    const params = new URLSearchParams({ q: query })
    if (registeredFrom) params.set('from', registeredFrom)
    if (registeredTo) params.set('to', registeredTo)
    return `${api}/api/patients?${params}`
  }

  useEffect(() => {
    let active = true
    const timer = setTimeout(async () => {
      setLoading(true); setNotice('')
      try {
        const response = await fetch(patientSearchUrl(), { headers: { Authorization: `Bearer ${token}` } })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error ?? 'Patient records could not be loaded.')
        if (active) setPatients(result)
      } catch (error) { if (active) setNotice(error instanceof Error ? error.message : 'Patient records could not be loaded.') }
      finally { if (active) setLoading(false) }
    }, 180)
    return () => { active = false; clearTimeout(timer) }
  }, [api, token, query, registeredFrom, registeredTo])

  useEffect(() => {
    let active = true
    let refreshing = false
    const refresh = async () => {
      if (refreshing) return
      refreshing = true
      try {
        const response = await fetch(patientSearchUrl(), {
          headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000),
        })
        const result = await response.json()
        if (response.ok && active && Array.isArray(result)) setPatients(result)
      } catch { /* Keep the last branch data visible while this station reconnects. */ }
      finally { refreshing = false }
    }
    const timer = window.setInterval(() => void refresh(), 5000)
    return () => { active = false; window.clearInterval(timer) }
  }, [api, token, query, registeredFrom, registeredTo])

  async function openChart(patientId: string) {
    setChartBusy(true); setNotice('')
    try {
      const response = await fetch(`${api}/api/patients/${patientId}/chart`, { headers: { Authorization: `Bearer ${token}` } })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Patient chart could not be loaded.')
      setChart(result); setEditing(false)
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Patient chart could not be loaded.') }
    finally { setChartBusy(false) }
  }

  async function savePatient(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!chart) return
    const form = new FormData(event.currentTarget)
    const payload = Object.fromEntries(form.entries())
    try {
      const response = await fetch(`${api}/api/patients/${chart.patient.id}`, {
        method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Patient details could not be saved.')
      setNotice('Patient details updated and change recorded.')
      setEditing(false)
      await openChart(chart.patient.id)
      setPatients(items => items.map(item => item.id === result.patient.id ? { ...item, ...result.patient } : item))
    } catch (error) {
      setNotice(error instanceof TypeError
        ? 'Connection was lost while saving patient details. The change may have saved; reconnect, close this chart, then reopen it to verify before editing again.'
        : error instanceof Error ? error.message : 'Patient details could not be saved.')
    }
  }

  function beginCheckIn(patient: PatientRow, shouldSkipVitals: boolean) {
    setCheckInDate(branchToday(timezone))
    setSkipVitals(shouldSkipVitals)
    setCheckInTarget(patient)
    setNotice('')
  }

  async function checkIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!checkInTarget || !checkInDate) return
    const patient = checkInTarget
    setNotice(''); setCheckInId(patient.id)
    try {
      const response = await fetch(`${api}/api/patients/${patient.id}/check-in`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ visitDate: checkInDate, skipVitals }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Patient could not be checked in.')
      onVisitCreated({
        id: result.id, name: `${patient.firstName} ${patient.lastName}`, mrn: patient.mrn, phone: patient.phone,
        visit: result.chartNumber, visitDate: result.visitDate, stage: result.status === 'WAITING_DOCTOR' ? 'Waiting for doctor' : 'Waiting for vitals', doctor: patient.doctor,
        time: new Date().toLocaleTimeString('en-LK', { timeZone: timezone, hour: '2-digit', minute: '2-digit' }), vitals: null,
      })
    } catch (error) {
      if (error instanceof TypeError) {
        setCheckInTarget(null)
        setNotice('Connection was lost during check-in. The visit may already be open; check Active chart before retrying. The branch blocks duplicate active visits.')
      } else setNotice(error instanceof Error ? error.message : 'Patient could not be checked in.')
    }
    finally { setCheckInId('') }
  }

  return <>
    <div className="panel patient-directory"><div className="panel-top"><div><h3>Patient records</h3><p>{loading ? 'Searching…' : `${patients.length} patients shown`}</p></div><div className="patient-controls"><input className="patient-search" aria-label="Search patient records" placeholder="Search name, MRN, ID, or phone" value={query} onChange={event => setQuery(event.target.value)} /><label>Registered from<input aria-label="Registered from" type="date" max={branchToday(timezone)} value={registeredFrom} onChange={event => setRegisteredFrom(event.target.value)} /></label><label>Registered to<input aria-label="Registered to" type="date" max={branchToday(timezone)} value={registeredTo} onChange={event => setRegisteredTo(event.target.value)} /></label></div></div>
      {notice && !chart && <div className="settings-notice" role="status">{notice}<button onClick={() => setNotice('')} aria-label="Dismiss">×</button></div>}
      <div className="table-wrap"><table><thead><tr><th>PATIENT</th><th>MRN</th><th>PATIENT ID</th><th>PHONE</th><th>VISITS</th><th>LAST VISIT</th><th>ACTIONS</th></tr></thead><tbody>{patients.map(patient => <tr key={patient.id}><td><strong>{patient.firstName} {patient.lastName}</strong></td><td>{patient.mrn}</td><td>{patient.identityType === 'NOID' ? '—' : patient.identityNumber}</td><td>{patient.phone}</td><td>{patient.visitCount}</td><td>{patient.lastVisitAt ? formatCalendarDate(patient.lastVisitAt) : '—'}</td><td><button className="row-action" onClick={() => void openChart(patient.id)}>{chartBusy ? 'Loading…' : 'Open chart'}</button>{canEdit && <><button className="row-action" disabled={Boolean(checkInId)} onClick={() => beginCheckIn(patient, false)}> · Check in</button><button className="row-action" disabled={Boolean(checkInId)} onClick={() => beginCheckIn(patient, true)}> · Send to doctor (skip vitals) →</button></>}</td></tr>)}</tbody></table>{!loading && patients.length === 0 && <div className="empty">No patient records match this search.</div>}</div>
    </div>
    {checkInTarget && <div className="overlay" onMouseDown={event => { if (event.target === event.currentTarget && !checkInId) setCheckInTarget(null) }}><div className="dialog"><div className="dialog-head"><div><div className="eyebrow">NEW CLINIC VISIT · {checkInTarget.mrn}</div><h2>Check in {checkInTarget.firstName} {checkInTarget.lastName}</h2><p>{skipVitals ? 'This visit will go directly to the doctor queue.' : 'This visit will enter the Vitals queue.'}</p></div><button type="button" onClick={() => !checkInId && setCheckInTarget(null)} aria-label="Close">×</button></div><form onSubmit={checkIn}><div className="settings-form-grid chart-edit-grid"><label>Visit date<input type="date" value={checkInDate} max={branchToday(timezone)} onChange={event => setCheckInDate(event.target.value)} required /><small>Choose today or a previous branch-local date.</small></label></div><div className="dialog-actions"><button type="button" className="secondary" disabled={Boolean(checkInId)} onClick={() => setCheckInTarget(null)}>Cancel</button><button type="submit" className="primary" disabled={Boolean(checkInId)}>{checkInId ? 'Checking in…' : 'Confirm check-in'}</button></div></form></div></div>}
    {chart && <div className="overlay" onMouseDown={event => { if (event.target === event.currentTarget) { setChart(null); setEditing(false) } }}><div className="dialog patient-chart-dialog"><div className="dialog-head"><div><div className="eyebrow">PATIENT CHART · {chart.patient.mrn}</div><h2>{chart.patient.firstName} {chart.patient.lastName}</h2><p>{chart.patient.phone} · {chart.visits.length} visits recorded</p></div><button onClick={() => { setChart(null); setEditing(false) }} aria-label="Close">×</button></div>
      {notice && <div className="settings-notice" role="status">{notice}<button onClick={() => setNotice('')} aria-label="Dismiss">×</button></div>}
      <div className="chart-body">{editing ? <form onSubmit={savePatient}><div className="settings-form-grid chart-edit-grid"><label>First name<input name="firstName" defaultValue={chart.patient.firstName} required maxLength={100} /></label><label>Last name<input name="lastName" defaultValue={chart.patient.lastName} required maxLength={100} /></label><label>Phone<input name="phone" defaultValue={chart.patient.phone} required pattern="0[1-9][0-9]{8}" maxLength={10} /></label><label>Assigned clinician<select name="doctorId" defaultValue={doctors.find(doctor => doctor.fullName === chart.patient.doctor)?.id ?? ''} required><option value="">Select active clinician</option>{doctors.map(doctor => <option key={doctor.id} value={doctor.id}>{doctor.fullName}</option>)}</select></label><label>ID type<select name="identityType" defaultValue={chart.patient.identityType}><option value="NOID">No ID</option><option value="NIC">National ID (NIC)</option><option value="CLERGY">Clergy ID</option><option value="SENIOR">Senior ID</option><option value="OTHER">Other / Passport</option></select></label><label>ID number<input name="identityNumber" defaultValue={chart.patient.identityNumber} required maxLength={32} /></label><label>Date of birth<input name="dateOfBirth" type="date" defaultValue={chart.patient.dateOfBirth?.slice(0, 10) ?? ''} /></label><label className="wide">Address<input name="address" defaultValue={chart.patient.address} required maxLength={500} /></label><input type="hidden" name="expectedVersion" value={chart.patient.version} /></div><div className="dialog-actions"><button type="button" className="secondary" onClick={() => setEditing(false)}>Cancel</button><button type="submit" className="primary">Save patient</button></div></form> : <>
        <div className="chart-overview"><div><small>ADDRESS</small><strong>{chart.patient.address}</strong></div><div><small>ASSIGNED DOCTOR</small><strong>{chart.patient.doctor}</strong></div><div><small>PATIENT ID</small><strong>{chart.patient.identityType === 'NOID' ? 'No ID recorded' : `${chart.patient.identityType}: ${chart.patient.identityNumber}`}</strong></div><div><small>DATE OF BIRTH</small><strong>{chart.patient.dateOfBirth ? formatCalendarDate(chart.patient.dateOfBirth) : 'Not recorded'}</strong></div><div><small>REGISTERED</small><strong>{new Date(chart.patient.createdAt).toLocaleDateString('en-GB', { timeZone: timezone })}</strong></div></div>
        {canEdit && <div className="chart-toolbar"><button className="secondary" onClick={() => { setNotice(''); setEditing(true) }}>Edit patient details</button></div>}
        <div className="chart-history"><h3>Visit history</h3>{chart.visits.length === 0 ? <div className="empty">No visits recorded.</div> : chart.visits.map(visit => <article className="chart-visit" key={visit.visitId}><div className="chart-visit-head"><div><strong>{formatCalendarDate(visit.visitDate)} · recorded {new Date(visit.createdAt).toLocaleTimeString('en-GB', { timeZone: timezone, timeStyle: 'short' })}</strong><small>{visit.chartNumber} · {visit.status.replaceAll('_', ' ')}</small></div>{visit.diagnosis && <span className="chart-diagnosis">{visit.diagnosis}</span>}</div>
          {(visit.heightCm || visit.weightKg || visit.bpSystolic || visit.pulse || visit.temperatureC || visit.spo2) && <div className="chart-vitals"><span>Height {visit.heightCm ?? '—'} cm</span><span>Weight {visit.weightKg ?? '—'} kg</span><span>BP {visit.bpSystolic ?? '—'}/{visit.bpDiastolic ?? '—'}</span><span>Pulse {visit.pulse ?? '—'}</span><span>Temp {visit.temperatureC ?? '—'} °C</span><span>SpO2 {visit.spo2 ?? '—'}%</span></div>}
          {visit.history && <div className="chart-text"><b>History</b><p>{visit.history}</p></div>}{visit.examination && <div className="chart-text"><b>Examination</b><p>{visit.examination}</p></div>}{visit.treatmentPlan && <div className="chart-text"><b>Treatment plan</b><p>{visit.treatmentPlan}</p></div>}{visit.prescriptionNotes && <div className="chart-text"><b>Prescription notes</b><p>{visit.prescriptionNotes}</p></div>}
          {visit.prescriptionItems.length > 0 && <div className="chart-prescriptions"><b>Prescribed items</b>{visit.prescriptionItems.map((item, index) => <p key={`${visit.visitId}-${index}`}>{item.medicationName} · {item.dose} · {item.frequency} · {item.durationDays} days · Qty {item.quantity}{item.instructions ? ` · ${item.instructions}` : ''}</p>)}</div>}
        </article>)}</div>
      </>}</div></div></div>}
  </>
}
