import { useEffect, useState, type FormEvent } from 'react'

type Appointment = {
  appointmentId: string; patientId: string; doctorId: string; visitId: string | null; startAt: string; endAt: string;
  status: 'BOOKED' | 'CONFIRMED' | 'ARRIVED' | 'CANCELLED' | 'COMPLETED' | 'NO_SHOW';
  reminderChannel: 'SMS' | 'WHATSAPP'; notes: string | null; mrn: string; firstName: string; lastName: string;
  phone: string; doctor: string; reminderStatus: string | null
}
type PatientOption = { id: string; mrn: string; firstName: string; lastName: string; phone: string }
type DoctorOption = { id: string; fullName: string }
function branchToday(timezone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date())
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}
function formatTime(value: string, timezone: string) { return new Date(value).toLocaleTimeString('en-LK', { timeZone: timezone, hour: '2-digit', minute: '2-digit' }) }
function formatDate(value: string) { const [year, month, day] = value.slice(0, 10).split('-'); return `${day}/${month}/${year}` }
function appointmentDate(value: string, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(value))
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

export default function AppointmentsWorkspace({ api, token, timezone, canManage }: { api: string; token: string; timezone: string; canManage: boolean }) {
  const [date, setDate] = useState(() => branchToday(timezone))
  const [query, setQuery] = useState('')
  const [appointments, setAppointments] = useState<Appointment[]>([])
  const [patients, setPatients] = useState<PatientOption[]>([])
  const [doctors, setDoctors] = useState<DoctorOption[]>([])
  const [todayCount, setTodayCount] = useState(0)
  const [upcomingCount, setUpcomingCount] = useState(0)
  const [showBooking, setShowBooking] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')

  async function loadSchedule() {
    setLoading(true)
    try {
      const response = await fetch(`${api}/api/appointments?date=${encodeURIComponent(date)}&q=${encodeURIComponent(query)}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Appointment schedule could not be loaded.')
      setAppointments(result.appointments); setTodayCount(result.todayCount); setUpcomingCount(result.upcomingCount)
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Appointment schedule could not be loaded.') }
    finally { setLoading(false) }
  }

  useEffect(() => { void loadSchedule() }, [api, token, date, query])
  useEffect(() => {
    if (!canManage) return
    let active = true
    Promise.all([
      fetch(`${api}/api/patients`, { headers: { Authorization: `Bearer ${token}` } }).then(async response => { const body = await response.json(); if (!response.ok) throw new Error(body.error ?? 'Patients could not be loaded.'); return body }),
      fetch(`${api}/api/clinic/doctors`, { headers: { Authorization: `Bearer ${token}` } }).then(async response => { const body = await response.json(); if (!response.ok) throw new Error(body.error ?? 'Doctors could not be loaded.'); return body }),
    ]).then(([patientRows, doctorRows]) => { if (active) { setPatients(patientRows); setDoctors(doctorRows) } })
      .catch(error => { if (active) setNotice(error instanceof Error ? error.message : 'Booking options could not be loaded.') })
    return () => { active = false }
  }, [api, token, canManage])

  async function book(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setNotice('')
    const form = new FormData(event.currentTarget)
    const localStart = `${form.get('appointmentDate')}T${form.get('startTime')}`
    const localEnd = `${form.get('appointmentDate')}T${form.get('endTime')}`
    try {
      const response = await fetch(`${api}/api/appointments`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ patientId: form.get('patientId'), doctorId: form.get('doctorId'), startAt: new Date(localStart).toISOString(), endAt: new Date(localEnd).toISOString(), reminderChannel: form.get('reminderChannel'), notes: form.get('notes') }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Appointment could not be booked.')
      setDate(appointmentDate(result.startAt, timezone)); setShowBooking(false); setNotice(result.reminderStatus ? 'Appointment booked. Reminder is queued for delivery.' : 'Appointment booked. No phone number is saved, so no reminder was queued.')
      await loadSchedule()
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Appointment could not be booked.') }
    finally { setSaving(false) }
  }

  async function updateStatus(appointment: Appointment, status: 'CONFIRMED' | 'CANCELLED' | 'NO_SHOW') {
    setSaving(true); setNotice('')
    try {
      const response = await fetch(`${api}/api/appointments/${appointment.appointmentId}/status`, {
        method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ status }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Appointment status could not be updated.')
      setNotice(`Appointment marked ${status.toLowerCase().replace('_', ' ')}.`); await loadSchedule()
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Appointment status could not be updated.') }
    finally { setSaving(false) }
  }

  async function checkIn(appointment: Appointment) {
    setSaving(true); setNotice('')
    const visitDate = appointmentDate(appointment.startAt, timezone)
    try {
      const response = await fetch(`${api}/api/patients/${appointment.patientId}/check-in`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ appointmentId: appointment.appointmentId, visitDate }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Patient could not be checked in.')
      setNotice(`${appointment.firstName} ${appointment.lastName} checked in to the vitals queue.`); await loadSchedule()
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Patient could not be checked in.') }
    finally { setSaving(false) }
  }

  return <section className="appointments-workspace">
    <div className="summary-grid appointment-summary"><div className="stat"><div className="stat-icon sky">◷</div><div className="stat-label">TODAY'S APPOINTMENTS</div><div className="stat-value">{todayCount}</div><div className="stat-detail">All non-cancelled appointments today</div></div><div className="stat"><div className="stat-icon violet">▦</div><div className="stat-label">UPCOMING</div><div className="stat-value">{upcomingCount}</div><div className="stat-detail">Booked after today</div></div><div className="stat appointment-reminder-stat"><div className="stat-icon amber">✉</div><div className="stat-label">REMINDERS</div><div className="stat-value">Queued</div><div className="stat-detail">SMS/WhatsApp provider connection is not configured</div></div></div>
    <div className="panel appointment-board"><div className="panel-top"><div><h3>Appointment schedule</h3><p>Patients and clinicians at this branch.</p></div><div className="appointment-controls"><label>Schedule date<input type="date" aria-label="Schedule date" value={date} onChange={event => setDate(event.target.value)} /></label><input aria-label="Search appointments" placeholder="Search patient, MRN, doctor…" value={query} onChange={event => setQuery(event.target.value)} />{canManage && <button className="primary" type="button" onClick={() => setShowBooking(current => !current)}>{showBooking ? 'Close booking' : '＋ Book appointment'}</button>}</div></div>
      {notice && <div className="settings-notice" role="status">{notice}</div>}
      {showBooking && canManage && <form className="appointment-booking" onSubmit={book}><div className="appointment-booking-head"><div><h3>Book appointment</h3><p>Choose the patient, doctor and branch local time slot.</p></div></div><div className="appointment-booking-grid"><label>Patient<select name="patientId" required defaultValue=""><option value="" disabled>Select patient</option>{patients.map(patient => <option key={patient.id} value={patient.id}>{patient.firstName} {patient.lastName} · {patient.mrn}</option>)}</select></label><label>Doctor<select name="doctorId" required defaultValue=""><option value="" disabled>Select doctor</option>{doctors.map(doctor => <option key={doctor.id} value={doctor.id}>{doctor.fullName}</option>)}</select></label><label>Date<input name="appointmentDate" type="date" min={branchToday(timezone)} required defaultValue={date < branchToday(timezone) ? branchToday(timezone) : date} /></label><label>Start<input name="startTime" type="time" required /></label><label>End<input name="endTime" type="time" required /></label><label>Reminder channel<select name="reminderChannel" defaultValue="SMS"><option value="SMS">SMS</option><option value="WHATSAPP">WhatsApp</option></select></label><label className="appointment-notes-field">Notes<textarea name="notes" rows={2} maxLength={2000} placeholder="Arrival notes or preparation instructions" /></label></div><div className="appointment-booking-actions"><span>Reminder will be queued locally. Delivery needs a configured provider.</span><button className="primary" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save appointment'}</button></div></form>}
      <div className="table-wrap"><table className="appointment-table"><thead><tr><th>TIME</th><th>PATIENT</th><th>DOCTOR</th><th>STATUS</th><th>REMINDER</th><th></th></tr></thead><tbody>{appointments.map(appointment => { const eligible = ['BOOKED', 'CONFIRMED'].includes(appointment.status); const canCheckIn = date === branchToday(timezone) && eligible; const canMarkNoShow = date === branchToday(timezone) && eligible && Date.now() >= new Date(appointment.startAt).getTime(); return <tr key={appointment.appointmentId}><td><strong>{formatTime(appointment.startAt, timezone)} – {formatTime(appointment.endAt, timezone)}</strong></td><td><div className="appointment-patient"><strong>{appointment.firstName} {appointment.lastName}</strong><small>{appointment.mrn} · {appointment.phone}</small></div></td><td>{appointment.doctor}</td><td><span className={`status ${appointment.status === 'CANCELLED' || appointment.status === 'NO_SHOW' ? 'amber' : appointment.status === 'COMPLETED' ? 'green' : appointment.status === 'ARRIVED' ? 'sky' : 'violet'}`}>{appointment.status.replaceAll('_', ' ')}</span></td><td>{appointment.reminderStatus === 'PENDING' ? `${appointment.reminderChannel} queued` : '—'}</td><td><div className="appointment-row-actions">{canManage && appointment.status === 'BOOKED' && <button type="button" className="row-action" disabled={saving} onClick={() => void updateStatus(appointment, 'CONFIRMED')}>Confirm</button>}{canManage && eligible && <>{canCheckIn && <button type="button" className="row-action" disabled={saving} onClick={() => void checkIn(appointment)}>Check in</button>}{canMarkNoShow && <button type="button" className="appointment-cancel" disabled={saving} onClick={() => void updateStatus(appointment, 'NO_SHOW')}>No show</button>}{<button type="button" className="appointment-cancel" disabled={saving} onClick={() => void updateStatus(appointment, 'CANCELLED')}>Cancel</button>}</>}</div></td></tr> })}</tbody></table>{!loading && appointments.length === 0 && <div className="empty">No appointments on {formatDate(date)}.</div>}{loading && <div className="empty">Loading schedule…</div>}</div>
    </div>
  </section>
}
