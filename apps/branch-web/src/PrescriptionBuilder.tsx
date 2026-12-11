import { useRef, useState } from 'react'

type Line = { id: number; medicationName: string; dose: string; frequency: string; durationDays: string; quantity: string; instructions: string; servicePrice: string }
const emptyLine = (id: number): Line => ({ id, medicationName: '', dose: '', frequency: '', durationDays: '', quantity: '', instructions: '', servicePrice: '' })

export default function PrescriptionBuilder() {
  const sequence = useRef(1)
  const [lines, setLines] = useState<Line[]>([])
  const update = (id: number, field: keyof Omit<Line, 'id'>, value: string) => setLines(current => current.map(line => line.id === id ? { ...line, [field]: value } : line))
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
    {lines.map((line, index) => <div className="prescription-line" key={line.id}><div className="prescription-line-head"><strong>Item {index + 1}</strong><button type="button" onClick={() => setLines(current => current.filter(item => item.id !== line.id))}>Remove</button></div><div className="settings-form-grid"><label className="wide">Medicine or service name<input value={line.medicationName} onChange={event => update(line.id, 'medicationName', event.target.value)} maxLength={180} /></label><label>Dose<input value={line.dose} onChange={event => update(line.id, 'dose', event.target.value)} maxLength={120} placeholder="e.g. 500 mg" /></label><label>Frequency<input value={line.frequency} onChange={event => update(line.id, 'frequency', event.target.value)} maxLength={120} placeholder="e.g. twice daily" /></label><label>Duration (days)<input type="number" min="1" max="65535" step="1" value={line.durationDays} onChange={event => update(line.id, 'durationDays', event.target.value)} /></label><label>Quantity<input type="number" min="1" max="65535" step="1" value={line.quantity} onChange={event => update(line.id, 'quantity', event.target.value)} /></label><label className="wide">Directions<input value={line.instructions} onChange={event => update(line.id, 'instructions', event.target.value)} maxLength={500} placeholder="e.g. after meals" /></label><label className="wide">Custom service charge (optional)<input type="number" min="0.01" max="1000000" step="0.01" value={line.servicePrice} onChange={event => update(line.id, 'servicePrice', event.target.value)} placeholder="Leave blank for a medicine item" /></label></div></div>)}
  </section>
}
