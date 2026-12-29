import { useEffect, useState } from 'react'

type ConsultationRow = {
  consultationId: string; visitId: string; patientId: string; firstName: string; lastName: string; mrn: string; chartNumber: string;
  visitDate: string; status: string; doctor: string; diagnosis: string | null; followUpDate: string | null;
  isFreeConsultation: boolean; requiresPosConfirmation: boolean; createdAt: string
}

function branchToday(timezone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date())
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}
function monthStart(value: string) { return `${value.slice(0, 7)}-01` }
function displayDate(value: string) { const [year, month, day] = value.slice(0, 10).split('-'); return `${day}/${month}/${year}` }

export default function ConsultationsWorkspace({ api, token, timezone }: { api: string; token: string; timezone: string }) {
  const today = branchToday(timezone)
  const [query, setQuery] = useState('')
  const [from, setFrom] = useState(() => monthStart(today))
  const [to, setTo] = useState(today)
  const [rows, setRows] = useState<ConsultationRow[]>([])
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    let active = true
    let refreshing = false
    const refresh = async () => {
      if (refreshing) return
      refreshing = true
      const params = new URLSearchParams({ q: query, from, to })
      try {
        const response = await fetch(`${api}/api/consultations?${params}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error ?? 'Consultations could not be loaded.')
        if (active) { setRows(result); setNotice('') }
      } catch (error) { if (active) setNotice(error instanceof Error ? error.message : 'Consultations could not be loaded.') }
      finally { if (active) { setLoading(false); refreshing = false } }
    }
    setLoading(true); void refresh()
    const timer = window.setInterval(() => void refresh(), 5000)
    return () => { active = false; window.clearInterval(timer) }
  }, [api, token, query, from, to])

  return <section className="panel consultation-history">
    <div className="panel-top consultation-history-head"><div><h3>Consultation history</h3><p>{loading ? 'Loading records…' : `${rows.length} consultations · latest 200 in range`}</p></div><div className="consultation-history-controls"><input aria-label="Search consultations" placeholder="Search patient, MRN, chart, diagnosis…" value={query} onChange={event => setQuery(event.target.value)} /><label>From<input aria-label="Consultations from date" type="date" value={from} max={to || today} onChange={event => setFrom(event.target.value)} /></label><label>To<input aria-label="Consultations to date" type="date" value={to} min={from || undefined} max={today} onChange={event => setTo(event.target.value)} /></label></div></div>
    {notice && <div className="settings-notice" role="status">{notice}</div>}
    <div className="table-wrap"><table className="consultation-history-table"><thead><tr><th>PATIENT</th><th>VISIT</th><th>DATE</th><th>DOCTOR</th><th>DIAGNOSIS</th><th>OUTCOME</th></tr></thead><tbody>{rows.map(row => <tr key={row.consultationId}><td><strong>{row.firstName} {row.lastName}</strong><small>{row.mrn}</small></td><td>{row.chartNumber}</td><td>{displayDate(row.visitDate)}</td><td>{row.doctor}</td><td>{row.diagnosis || '—'}</td><td><span className={`status ${row.status === 'COMPLETED' ? 'green' : row.status === 'AWAITING_POS' ? 'violet' : 'sky'}`}>{row.status === 'AWAITING_POS' ? 'Awaiting POS' : row.status.replaceAll('_', ' ')}</span></td></tr>)}</tbody></table>{!loading && !notice && rows.length === 0 && <div className="empty">No consultations match this date range and search.</div>}</div>
  </section>
}
