import { useEffect, useState, type FormEvent } from 'react'

type LabRegistration = { id: string; patientId: string | null; fullName: string; identityNumber: string | null; phone: string; age: number; address: string; testName: string; laboratoryName: string; registeredAt: string }
type Match = { source: 'clinic' | 'lab'; patientId: string | null; mrn: string | null; fullName: string; identityNumber: string | null; phone: string; age: number | null; address: string; registeredAt: string | null }
type Laboratory = { id: string; name: string }

function localTime(value: string, timezone: string) {
  return new Date(value).toLocaleString('en-LK', { timeZone: timezone, dateStyle: 'medium', timeStyle: 'short' })
}

export default function LabPatientsWorkspace({ api, token, timezone, canRegister }: { api: string; token: string; timezone: string; canRegister: boolean }) {
  const [rows, setRows] = useState<LabRegistration[]>([])
  const [laboratories, setLaboratories] = useState<Laboratory[]>([])
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [showForm, setShowForm] = useState(false)
  const [notice, setNotice] = useState('')
  const [match, setMatch] = useState<Match | null>(null)
  const [linkedPatientId, setLinkedPatientId] = useState('')
  const [formKey, setFormKey] = useState(0)

  async function load() {
    setLoading(true)
    try {
      const headers = { Authorization: `Bearer ${token}` }
      const [registrationResponse, labResponse] = await Promise.all([
        fetch(`${api}/api/lab-registrations?q=${encodeURIComponent(query)}`, { headers }),
        fetch(`${api}/api/laboratories`, { headers }),
      ])
      const registrationResult = await registrationResponse.json()
      const labResult = await labResponse.json()
      if (!registrationResponse.ok || !labResponse.ok) throw new Error(registrationResult.error ?? labResult.error ?? 'Lab registrations could not be loaded.')
      setRows(registrationResult)
      setLaboratories(labResult.filter((lab: { isActive: boolean }) => lab.isActive))
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Lab registrations could not be loaded.') }
    finally { setLoading(false) }
  }

  useEffect(() => {
    let active = true
    const timer = window.setTimeout(async () => {
      try {
        const headers = { Authorization: `Bearer ${token}` }
        const [registrationResponse, labResponse] = await Promise.all([
          fetch(`${api}/api/lab-registrations?q=${encodeURIComponent(query)}`, { headers }),
          fetch(`${api}/api/laboratories`, { headers }),
        ])
        const registrationResult = await registrationResponse.json()
        const labResult = await labResponse.json()
        if (!registrationResponse.ok || !labResponse.ok) throw new Error(registrationResult.error ?? labResult.error ?? 'Lab registrations could not be loaded.')
        if (active) { setRows(registrationResult); setLaboratories(labResult.filter((lab: { isActive: boolean }) => lab.isActive)) }
      } catch (error) { if (active) setNotice(error instanceof Error ? error.message : 'Lab registrations could not be loaded.') }
      finally { if (active) setLoading(false) }
    }, 120)
    return () => { active = false; window.clearTimeout(timer) }
  }, [api, token, query])

  async function checkMatch(form: HTMLFormElement) {
    const data = new FormData(form)
    const identityNumber = String(data.get('identityNumber') ?? '').trim()
    const phone = String(data.get('phone') ?? '').trim()
    if (!identityNumber && !phone) return
    setNotice('Checking existing clinic and lab records…')
    try {
      const params = new URLSearchParams({ identityNumber, phone })
      const response = await fetch(`${api}/api/lab-registrations/match?${params}`, { headers: { Authorization: `Bearer ${token}` } })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Existing records could not be checked.')
      setMatch(result)
      setLinkedPatientId('')
      setNotice(result ? '' : 'No match found. Continue with a new lab-only registration.')
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Existing records could not be checked.') }
  }

  function useMatch(form: HTMLFormElement) {
    if (!match) return
    const write = (name: string, value: string) => { const field = form.elements.namedItem(name) as HTMLInputElement | null; if (field) field.value = value }
    write('fullName', match.fullName)
    write('identityNumber', match.identityNumber ?? '')
    write('phone', match.phone)
    if (match.age !== null) write('age', String(match.age))
    const address = form.elements.namedItem('address') as HTMLTextAreaElement | null
    if (address) address.value = match.address
    setLinkedPatientId(match.patientId ?? '')
    setNotice(match.source === 'clinic' ? `Clinic patient selected${match.mrn ? ` · ${match.mrn}` : ''}.` : 'Previous lab registration details selected.')
    setMatch(null)
  }

  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setNotice('')
    const form = event.currentTarget
    const data = new FormData(form)
    const payload = Object.fromEntries(data.entries())
    try {
      const response = await fetch(`${api}/api/lab-registrations`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, patientId: linkedPatientId || null, age: Number(payload.age) }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Lab patient could not be registered.')
      form.reset(); setLinkedPatientId(''); setMatch(null); setShowForm(false); setNotice(`${result.fullName} was added to the lab register.`)
      await load()
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Lab patient could not be registered.') }
    finally { setSaving(false) }
  }

  return <div className="lab-workspace">
    {notice && <div className="settings-notice" role="status">{notice}<button onClick={() => setNotice('')} aria-label="Dismiss">×</button></div>}
    <div className="section-head"><div><h2>Lab patient register</h2><p>Lab registrations stay separate from clinic visits and do not create a consultation token.</p></div>{canRegister && <button className="primary" type="button" onClick={() => { setShowForm(value => !value); setNotice(''); setMatch(null); setLinkedPatientId(''); setFormKey(value => value + 1) }}>{showForm ? 'Close registration' : '+ Register lab patient'}</button>}</div>
    {showForm && canRegister && <section className="panel lab-registration-panel"><div className="settings-intro"><div><h2>New lab patient</h2><p>Enter the requested test and preferred laboratory. Age must be a whole number from 0 to 120.</p></div></div><form key={formKey} className="settings-form-grid lab-registration-form" onSubmit={register}>
      <label>Patient name<input name="fullName" required maxLength={191} autoComplete="name" /></label>
      <label>ID card <small>Optional</small><input name="identityNumber" maxLength={191} onBlur={event => void checkMatch(event.currentTarget.form!)} onChange={() => { setMatch(null); setLinkedPatientId('') }} /></label>
      <label>Phone<input name="phone" required inputMode="tel" placeholder="0XXXXXXXXX" pattern="0[1-9][0-9]{8}" maxLength={10} autoComplete="tel" onBlur={event => void checkMatch(event.currentTarget.form!)} onChange={() => { setMatch(null); setLinkedPatientId('') }} /></label>
      <label>Age<input name="age" type="number" min="0" max="120" step="1" required /></label>
      <label>Preferred laboratory<select name="laboratoryId" required defaultValue=""><option value="">Select an active laboratory</option>{laboratories.map(lab => <option key={lab.id} value={lab.id}>{lab.name}</option>)}</select></label>
      <label>Requested test<input name="testName" required maxLength={191} placeholder="Enter requested laboratory test" /></label>
      <label className="wide">Address<textarea name="address" rows={2} required maxLength={191} autoComplete="street-address" /></label>
      <input type="hidden" name="patientId" value={linkedPatientId} readOnly />
      {match && <div className="lab-match-card wide"><div><strong>{match.source === 'clinic' ? 'Existing clinic patient found' : 'Previous lab registration found'}</strong><p>{match.fullName}{match.mrn ? ` · MRN ${match.mrn}` : ''} · {match.phone}{match.registeredAt ? ` · Last registered ${localTime(match.registeredAt, timezone)}` : ''}</p><small>Use existing details to link this registration. Phone matches should be confirmed to avoid linking the wrong person.</small></div><div className="lab-match-actions"><button type="button" className="secondary" onClick={event => useMatch(event.currentTarget.form!)}>Use existing details</button><button type="button" className="text-button" onClick={() => setMatch(null)}>Keep entered details</button></div></div>}
      {laboratories.length === 0 && <p className="wide empty">No active laboratories. Ask an administrator to add one in Settings.</p>}
      <div className="settings-actions wide"><button className="primary" type="submit" disabled={saving || laboratories.length === 0}>{saving ? 'Registering…' : 'Register lab patient'}</button></div>
    </form></section>}
    <div className="panel"><div className="panel-top"><div><h3>Registrations</h3><p>{rows.length} recent lab registrations</p></div><div className="filters"><input aria-label="Search lab registrations" placeholder="Search name, ID, phone, test…" value={query} onChange={event => setQuery(event.target.value)} /><button className="secondary" type="button" onClick={() => void load()}>Refresh</button></div></div><div className="table-wrap"><table><thead><tr><th>PATIENT</th><th>TEST</th><th>LABORATORY</th><th>REGISTERED</th></tr></thead><tbody>{rows.map(row => <tr key={row.id}><td><div className="person"><div><strong>{row.fullName}</strong><small>{row.identityNumber ? `${row.identityNumber} · ` : ''}${row.phone} · Age {row.age}</small></div></div></td><td>{row.testName}</td><td>{row.laboratoryName}</td><td>{localTime(row.registeredAt, timezone)}</td></tr>)}</tbody></table>{loading ? <div className="empty">Loading lab registrations…</div> : rows.length === 0 && <div className="empty">No lab registrations match this search.</div>}</div></div>
  </div>
}
