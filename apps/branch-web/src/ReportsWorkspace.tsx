import { useEffect, useState } from 'react'

type ReportKind = 'Patients' | 'Consultations' | 'Vitals' | 'Activity log'
type ReportRow = Record<string, string | number | boolean | null>

function branchToday(timezone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date())
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}
function firstOfMonth(date: string) { return `${date.slice(0, 7)}-01` }
function displayDate(value: unknown) {
  if (!value) return '—'
  const date = value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return String(value)
  const [year, month, day] = date.split('-')
  return `${day}/${month}/${year}`
}
function csvValue(value: unknown) {
  const text = String(value ?? '')
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
  return `"${safe.replaceAll('"', '""')}"`
}

const definitions: Record<Exclude<ReportKind, 'Activity log'>, { endpoint: string; columns: { label: string; key: string; format?: (value: unknown) => string }[] }> = {
  Patients: { endpoint: '/api/reports/patients', columns: [
    { label: 'PATIENT', key: 'patientName' }, { label: 'MRN', key: 'mrn' }, { label: 'PHONE', key: 'phone' },
    { label: 'CLINICIAN', key: 'doctor' }, { label: 'VISITS', key: 'visitCount' }, { label: 'LAST VISIT', key: 'lastVisitDate', format: displayDate },
  ] },
  Consultations: { endpoint: '/api/reports/consultations', columns: [
    { label: 'PATIENT', key: 'patientName' }, { label: 'MRN', key: 'mrn' }, { label: 'VISIT', key: 'chartNumber' },
    { label: 'DATE', key: 'visitDate', format: displayDate }, { label: 'CLINICIAN', key: 'doctor' },
    { label: 'DIAGNOSIS', key: 'diagnosis' }, { label: 'STATUS', key: 'status' },
    { label: 'FOLLOW-UP', key: 'followUpDate', format: displayDate },
  ] },
  Vitals: { endpoint: '/api/vitals', columns: [
    { label: 'PATIENT', key: 'patientName' }, { label: 'MRN', key: 'mrn' }, { label: 'VISIT', key: 'chartNumber' },
    { label: 'DATE', key: 'visitDate', format: displayDate }, { label: 'BLOOD PRESSURE', key: 'bloodPressure' },
    { label: 'PULSE', key: 'pulse' }, { label: 'TEMP °C', key: 'temperatureC' }, { label: 'SpO₂', key: 'spo2' },
  ] },
}

export default function ReportsWorkspace({ api, token, timezone }: { api: string; token: string; timezone: string }) {
  const today = branchToday(timezone)
  const [kind, setKind] = useState<ReportKind>('Patients')
  const [query, setQuery] = useState('')
  const [from, setFrom] = useState(firstOfMonth(today))
  const [to, setTo] = useState(today)
  const [rows, setRows] = useState<ReportRow[]>([])
  const [loading, setLoading] = useState(false)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    if (kind === 'Activity log') { setRows([]); setLoading(false); setNotice(''); return }
    let active = true
    const timer = window.setTimeout(async () => {
      setLoading(true); setNotice('')
      const params = new URLSearchParams({ q: query, from, to })
      try {
        const response = await fetch(`${api}${definitions[kind].endpoint}?${params}`, {
          headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000),
        })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error ?? 'Report could not be loaded.')
        if (active) setRows(Array.isArray(result) ? result.map((row: ReportRow) => ({ ...row, patientName: `${row.firstName ?? ''} ${row.lastName ?? ''}`.trim(), bloodPressure: `${row.bpSystolic ?? '—'}/${row.bpDiastolic ?? '—'}` })) : [])
      } catch (error) { if (active) setNotice(error instanceof Error ? error.message : 'Report could not be loaded.') }
      finally { if (active) setLoading(false) }
    }, 200)
    return () => { active = false; window.clearTimeout(timer) }
  }, [api, token, kind, query, from, to])

  function exportCsv() {
    if (kind === 'Activity log') return
    const columns = definitions[kind].columns
    const csv = [columns.map(column => csvValue(column.label)).join(','), ...rows.map(row => columns.map(column => csvValue(column.format ? column.format(row[column.key]) : row[column.key])).join(','))].join('\r\n')
    const url = URL.createObjectURL(new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url; link.download = `clinicos-${kind.toLowerCase().replaceAll(' ', '-')}-${from}-to-${to}.csv`; link.click()
    URL.revokeObjectURL(url)
  }

  const reportColumns = kind === 'Activity log' ? [] : definitions[kind].columns
  return <section className="panel reports-workspace">
    <div className="report-tabs" role="tablist" aria-label="Report type">{(['Patients', 'Consultations', 'Vitals', 'Activity log'] as const).map(item => <button key={item} className={kind === item ? 'selected' : ''} role="tab" aria-selected={kind === item} onClick={() => setKind(item)}>{item}</button>)}</div>
    {kind === 'Activity log' ? <div className="report-coming-soon"><span>◷</span><h2>Activity log is not ready yet</h2><p>The system does not yet capture all staff actions in one audit trail. Patient profile edits are stored separately but are not included in this report.</p></div> : <>
      <div className="panel-top report-filters"><div><h3>{kind} report</h3><p>{kind === 'Patients' ? 'Patients with visits in the selected date range.' : `Branch ${kind.toLowerCase()} recorded within the selected visit dates.`} Latest 200 rows.</p></div><div className="report-controls"><input aria-label="Search report" placeholder="Search name, MRN, visit…" value={query} onChange={event => setQuery(event.target.value)} /><label>From<input aria-label="Report from date" type="date" value={from} max={to || today} onChange={event => setFrom(event.target.value)} /></label><label>To<input aria-label="Report to date" type="date" value={to} min={from || undefined} max={today} onChange={event => setTo(event.target.value)} /></label><button className="secondary" type="button" onClick={exportCsv} disabled={!rows.length}>Export CSV</button></div></div>
      {notice && <div className="settings-notice" role="status">{notice}</div>}
      <div className="report-result-count">{loading ? 'Loading report…' : `${rows.length} records`}</div>
      <div className="table-wrap"><table className="report-table"><thead><tr>{reportColumns.map(column => <th key={column.key}>{column.label}</th>)}</tr></thead><tbody>{rows.map((row, index) => <tr key={String(row.patientId ?? row.consultationId ?? row.vitalId ?? index)}>{reportColumns.map(column => <td key={column.key}>{column.format ? column.format(row[column.key]) : row[column.key] == null || row[column.key] === '' ? '—' : String(row[column.key])}</td>)}</tr>)}</tbody></table>{!loading && !notice && rows.length === 0 && <div className="empty">No {kind.toLowerCase()} found for this date range.</div>}</div>
    </>}
  </section>
}
