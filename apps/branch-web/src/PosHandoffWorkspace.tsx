import { useEffect, useMemo, useState, type FormEvent } from 'react'

type HandoffItem = { externalProductId: number | string | null; serviceId: string | null; medicationName: string; dose: string; frequency: string; durationDays: number; quantity: number; instructions: string | null; servicePrice: number | string | null }
type Handoff = { visitId: string; chartNumber: string; mrn: string; firstName: string; lastName: string; phone: string; doctor: string; consultationId: string; diagnosis: string | null; visitReason: string | null; isFreeConsultation: boolean; prescriptionNotes: string | null; handedOffAt: string; prescriptionItems: HandoffItem[] }

export default function PosHandoffWorkspace({ api, token, timezone, onSaleConfirmed }: { api: string; token: string; timezone: string; onSaleConfirmed: (visitId: string) => void }) {
  const [handoffs, setHandoffs] = useState<Handoff[]>([])
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [busyVisit, setBusyVisit] = useState<string | null>(null)
  const [notice, setNotice] = useState('')

  async function load(showRefresh = false, silent = false) {
    if (showRefresh) setRefreshing(true)
    else if (!silent) setLoading(true)
    try {
      const response = await fetch(`${api}/api/pos/handoffs`, { headers: { Authorization: `Bearer ${token}` } })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Billing queue could not be loaded.')
      setHandoffs(result)
      setNotice('')
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Billing queue could not be loaded.') }
    finally { if (!silent) setLoading(false); setRefreshing(false) }
  }

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => void load(false, true), 5000)
    return () => window.clearInterval(timer)
  }, [api, token])

  async function confirmSale(event: FormEvent<HTMLFormElement>, visitId: string) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const saleId = String(form.get('saleId') ?? '').trim()
    if (!saleId) return
    setBusyVisit(visitId); setNotice('')
    try {
      const response = await fetch(`${api}/api/visits/${visitId}/pos-sale`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ saleId }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'POS sale could not be linked.')
      setHandoffs(items => items.filter(item => item.visitId !== visitId))
      onSaleConfirmed(visitId)
      setNotice(`Sale ${result.saleId} linked. Visit ${handoffs.find(item => item.visitId === visitId)?.chartNumber ?? ''} is complete.`)
    } catch (error) { setNotice(error instanceof Error ? error.message : 'POS sale could not be linked.') }
    finally { setBusyVisit(null) }
  }

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return handoffs.filter(item => !needle || `${item.firstName} ${item.lastName} ${item.mrn} ${item.chartNumber} ${item.phone} ${item.diagnosis ?? ''}`.toLowerCase().includes(needle))
  }, [handoffs, query])

  return <section className="pos-handoff-workspace">
    <div className="panel pos-queue-panel"><div className="panel-top"><div><h3>Billing handoff queue</h3><p>{handoffs.length} visits waiting for POS confirmation</p></div><div className="filters"><input aria-label="Search billing queue" placeholder="Search patient, MRN, chart…" value={query} onChange={event => setQuery(event.target.value)} /><button className="secondary" type="button" disabled={refreshing} onClick={() => void load(true)}>{refreshing ? 'Refreshing…' : 'Refresh queue'}</button></div></div>
      {notice && <div className="settings-notice" role="status">{notice}</div>}
      {loading ? <div className="settings-loading">Loading the local branch queue…</div> : visible.length === 0 ? <div className="empty">{handoffs.length === 0 ? 'No visits are waiting for POS.' : 'No queue entries match this search.'}</div> : <div className="pos-handoff-list">{visible.map(item => <article className="pos-handoff-card" key={item.visitId}>
        <div className="pos-handoff-head"><div><div className="eyebrow">{item.chartNumber} · {item.mrn}</div><h3>{item.firstName} {item.lastName}</h3><p>{item.phone} · {item.doctor}</p></div><div className="pos-handoff-timestamp"><span>HANDOFF</span><strong>{new Date(item.handedOffAt).toLocaleString('en-LK', { timeZone: timezone, dateStyle: 'medium', timeStyle: 'short' })}</strong></div></div>
        <div className="pos-handoff-summary"><div><span>VISIT REASON</span><strong>{item.visitReason || 'Not recorded'}</strong></div><div><span>DIAGNOSIS</span><strong>{item.diagnosis || 'Not recorded'}</strong></div><div><span>CONSULTATION</span><strong>{item.isFreeConsultation ? 'Free' : 'Chargeable'}</strong></div></div>
        <div className="pos-handoff-lines"><h4>Prescription and service items <small>{item.prescriptionItems.length}</small></h4>{item.prescriptionItems.length === 0 ? <p>No item lines. Check the consultation notes for any charge.</p> : item.prescriptionItems.map((line, index) => <div className="pos-handoff-line" key={`${item.consultationId}-${index}`}><div><strong>{line.medicationName}</strong><small>{line.dose} · {line.frequency} · {line.durationDays} days{line.instructions ? ` · ${line.instructions}` : ''}</small>{line.externalProductId !== null && <small className="pos-product-id">Billing product #{line.externalProductId}</small>}</div><div className="pos-handoff-qty"><span>QTY</span><strong>{line.quantity}</strong>{line.servicePrice !== null && <small>Service Rs {Number(line.servicePrice).toFixed(2)} × {line.quantity} = Rs {(Math.round(Number(line.servicePrice) * 100) * Number(line.quantity) / 100).toFixed(2)}</small>}</div></div>)}</div>
        {item.prescriptionNotes && <div className="pos-prescription-notes"><strong>Prescription notes</strong><p>{item.prescriptionNotes}</p></div>}
        <div className="pos-handoff-action"><div><strong>Complete sale in Billing/POS first</strong><span>Enter the committed sale or transaction ID to close this visit.</span></div><form onSubmit={event => void confirmSale(event, item.visitId)}><input name="saleId" placeholder="POS sale ID" maxLength={100} required aria-label={`POS sale ID for ${item.chartNumber}`} /><button className="primary" type="submit" disabled={busyVisit === item.visitId}>{busyVisit === item.visitId ? 'Linking…' : 'Link sale'}</button></form></div>
      </article>)}</div>}
    </div>
    <p className="pos-handoff-footnote">This queue does not create sales, take payment, or change stock. Those remain in Billing/POS; this workspace records the confirmed sale against the Clinic visit.</p>
  </section>
}
