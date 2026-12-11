import { useEffect, useRef, useState } from 'react'

type Medicine = { externalProductId: number; name: string; genericName: string | null; sku: string | null; unit: string | null; sellingPrice: number; availableStock: number }
type Line = { id: number; externalProductId: number | null; medicationName: string; dose: string; frequency: string; durationDays: string; quantity: string; instructions: string; servicePrice: string }
const emptyLine = (id: number): Line => ({ id, externalProductId: null, medicationName: '', dose: '', frequency: '', durationDays: '', quantity: '', instructions: '', servicePrice: '' })

export default function PrescriptionBuilder({ api, token }: { api: string; token: string }) {
  const sequence = useRef(1)
  const [lines, setLines] = useState<Line[]>([])
  const [searchLineId, setSearchLineId] = useState<number | null>(null)
  const [searchText, setSearchText] = useState('')
  const [medicines, setMedicines] = useState<Medicine[]>([])
  const [searching, setSearching] = useState(false)
  const update = (id: number, field: keyof Omit<Line, 'id' | 'externalProductId'>, value: string) => setLines(current => current.map(line => line.id === id ? { ...line, [field]: value } : line))

  useEffect(() => {
    if (searchText.trim().length < 2 || searchLineId === null) { setMedicines([]); return }
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      setSearching(true)
      try {
        const response = await fetch(`${api}/api/medicines?q=${encodeURIComponent(searchText.trim())}`, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal })
        if (response.ok) setMedicines(await response.json())
        else setMedicines([])
      } catch { if (!controller.signal.aborted) setMedicines([]) }
      finally { if (!controller.signal.aborted) setSearching(false) }
    }, 250)
    return () => { clearTimeout(timer); controller.abort() }
  }, [api, token, searchLineId, searchText])

  function selectMedicine(lineId: number, medicine: Medicine) {
    setLines(current => current.map(line => line.id === lineId ? { ...line, externalProductId: medicine.externalProductId, medicationName: medicine.name, servicePrice: '' } : line))
    setSearchLineId(null); setSearchText(''); setMedicines([])
  }
  const serializable = lines.filter(line => Object.entries(line).some(([key, value]) => key !== 'id' && String(value).trim() !== '')).map(({ id, ...line }) => ({
    ...line,
    durationDays: line.durationDays === '' ? '' : Number(line.durationDays),
    quantity: line.quantity === '' ? '' : Number(line.quantity),
    servicePrice: line.servicePrice === '' ? null : Number(line.servicePrice),
  }))

  return <section className="prescription-builder">
    <input type="hidden" name="prescriptionItems" value={JSON.stringify(serializable)} />
    <div className="prescription-builder-head"><div><strong>Prescription and treatment items</strong><span>Add each medicine or priced service as a separate line. Frequency is required.</span></div><button type="button" className="secondary" onClick={() => setLines(current => [...current, emptyLine(sequence.current++)])}>＋ Add item</button></div>
    {lines.length === 0 && <p className="prescription-empty">No items added. A consultation without items can still be sent to POS when a bill is required.</p>}
    {lines.map((line, index) => <div className="prescription-line" key={line.id}><div className="prescription-line-head"><strong>Item {index + 1}</strong><button type="button" onClick={() => setLines(current => current.filter(item => item.id !== line.id))}>Remove</button></div><div className="settings-form-grid"><label className="wide">Medicine name<div className="medicine-lookup"><input value={line.medicationName} onFocus={() => { setSearchLineId(line.id); setSearchText(line.medicationName) }} onChange={event => { const value = event.target.value; setLines(current => current.map(item => item.id === line.id ? { ...item, medicationName: value, externalProductId: null, servicePrice: '' } : item)); setSearchLineId(line.id); setSearchText(value) }} maxLength={180} autoComplete="off" placeholder="Search synced Billing medicines or type a custom name" />{searchLineId === line.id && searchText.trim().length >= 2 && <div className="medicine-suggestions" role="listbox">{searching && <div className="medicine-search-message">Searching local catalogue…</div>}{!searching && medicines.length === 0 && <div className="medicine-search-message">No synced medicine matches. You can keep the custom name.</div>}{medicines.map(medicine => <button type="button" role="option" key={medicine.externalProductId} onMouseDown={event => event.preventDefault()} onClick={() => selectMedicine(line.id, medicine)}><span><strong>{medicine.name}</strong><small>{[medicine.genericName, medicine.sku, medicine.unit].filter(Boolean).join(' · ')}</small></span><span className="medicine-stock"><strong>Rs {Number(medicine.sellingPrice).toFixed(2)}</strong><small>{Number(medicine.availableStock).toLocaleString()} in stock</small></span></button>)}</div>}</div>{line.externalProductId !== null && <small className="catalogue-selected">Billing catalogue item · product #{line.externalProductId}</small>}</label><label>Dose<input value={line.dose} onChange={event => update(line.id, 'dose', event.target.value)} maxLength={120} placeholder="e.g. 500 mg" /></label><label>Frequency<input value={line.frequency} onChange={event => update(line.id, 'frequency', event.target.value)} maxLength={120} placeholder="e.g. twice daily" /></label><label>Duration (days)<input type="number" min="1" max="65535" step="1" value={line.durationDays} onChange={event => update(line.id, 'durationDays', event.target.value)} /></label><label>Quantity<input type="number" min="1" max="65535" step="1" value={line.quantity} onChange={event => update(line.id, 'quantity', event.target.value)} /></label><label className="wide">Directions<input value={line.instructions} onChange={event => update(line.id, 'instructions', event.target.value)} maxLength={500} placeholder="e.g. after meals" /></label>{line.externalProductId === null && <label className="wide">Custom service price (optional)<input type="number" min="0.01" max="1000000" step="0.01" value={line.servicePrice} onChange={event => update(line.id, 'servicePrice', event.target.value)} placeholder="For a custom treatment or service line" /></label>}</div></div>)}
  </section>
}
