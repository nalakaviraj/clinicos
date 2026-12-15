import { useEffect, useState } from 'react'

type VitalRecord = {
  vitalId: string; visitDate: string; recordedAt: string; chartNumber: string; mrn: string; firstName: string; lastName: string;
  phone: string; doctor: string; heightCm: number; weightKg: number; bpSystolic: number; bpDiastolic: number;
  pulse: number; temperatureC: number; spo2: number; respiratoryRate: number | null; bloodSugar: number | null
}

function branchToday(timezone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date())
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}
function displayDate(value: string) { const [year, month, day] = value.slice(0, 10).split('-'); return `${day}/${month}/${year}` }

export default function VitalsWorkspace({ api, token, timezone, waitingCount }: { api: string; token: string; timezone: string; waitingCount: number }) {
  const [records, setRecords] = useState<VitalRecord[]>([])
  const [query, setQuery] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState(() => branchToday(timezone))
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    let active = true
    const timer = setTimeout(async () => {
      setLoading(true); setNotice('')
      const params = new URLSearchParams({ q: query, from, to })
      try {
        const response = await fetch(`${api}/api/vitals?${params}`, { headers: { Authorization: `Bearer ${token}` } })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error ?? 'Vitals history could not be loaded.')
        if (active) setRecords(result)
      } catch (error) { if (active) setNotice(error instanceof Error ? error.message : 'Vitals history could not be loaded.') }
      finally { if (active) setLoading(false) }
    }, 150)
    return () => { active = false; clearTimeout(timer) }
  }, [api, token, query, from, to])

  useEffect(() => {
    let active = true
    let refreshing = false
    const refresh = async () => {
      if (refreshing) return
      refreshing = true
      const params = new URLSearchParams({ q: query, from, to })
      try {
        const response = await fetch(`${api}/api/vitals?${params}`, {
          headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000),
        })
        const result = await response.json()
        if (response.ok && active && Array.isArray(result)) setRecords(result)
      } catch { /* Preserve the latest loaded measurements while the branch is unavailable. */ }
      finally { refreshing = false }
    }
    const timer = window.setInterval(() => void refresh(), 5000)
    return () => { active = false; window.clearInterval(timer) }
  }, [api, token, query, from, to])

  return <section className="panel vitals-workspace">
    <div className="vitals-overview"><div className="vitals-summary queue-summary"><span>WAITING FOR VITALS</span><strong>{waitingCount}</strong><small>Visits ready for measurements</small></div><div className="vitals-summary"><span>RECORDED IN RANGE</span><strong>{records.length}{loading ? '…' : ''}</strong><small>Most recent 200 records</small></div></div>
    <div className="panel-top vitals-filters"><div><h3>Vitals history</h3><p>Measurements grouped by patient visit date.</p></div><div className="vitals-filter-controls"><input aria-label="Search vitals" placeholder="Search patient, MRN, visit…" value={query} onChange={event => setQuery(event.target.value)} /><label>From<input aria-label="From date" type="date" value={from} max={to || branchToday(timezone)} onChange={event => setFrom(event.target.value)} /></label><label>To<input aria-label="To date" type="date" value={to} min={from || undefined} max={branchToday(timezone)} onChange={event => setTo(event.target.value)} /></label></div></div>
    {notice && <div className="settings-notice" role="status">{notice}</div>}
    <div className="table-wrap"><table className="vitals-table"><thead><tr><th>VISIT</th><th>HEIGHT</th><th>WEIGHT</th><th>BLOOD PRESSURE</th><th>PULSE</th><th>TEMP</th><th>SpO2</th><th>RESP. RATE</th><th>BLOOD SUGAR</th><th>RECORDED</th></tr></thead><tbody>{records.map(record => <tr key={record.vitalId}><td><strong>{record.firstName} {record.lastName}</strong><small>{record.mrn} · {record.chartNumber} · {displayDate(record.visitDate)}</small></td><td>{record.heightCm} cm</td><td>{record.weightKg} kg</td><td>{record.bpSystolic}/{record.bpDiastolic}</td><td>{record.pulse} bpm</td><td>{record.temperatureC} °C</td><td>{record.spo2}%</td><td>{record.respiratoryRate ?? '—'}</td><td>{record.bloodSugar ?? '—'}</td><td>{new Date(record.recordedAt).toLocaleTimeString('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit' })}</td></tr>)}</tbody></table>{!loading && records.length === 0 && <div className="empty">No vitals recorded in this date range.</div>}</div>
  </section>
}
