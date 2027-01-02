export type ConsultationPreviewItem = {
  medicationName?: string
  dose?: string
  frequency?: string
  durationDays?: number | string
  quantity?: number | string
  instructions?: string
  servicePrice?: number | null
}

export default function ConsultationConfirmationDialog({
  items,
  onEdit,
  onConfirm,
}: {
  items: ConsultationPreviewItem[]
  onEdit: () => void
  onConfirm: () => void
}) {
  return <div className="overlay prescription-confirm-overlay"><section className="dialog prescription-confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="prescription-confirm-title">
    <div className="dialog-head"><div><div className="eyebrow">FINAL REVIEW</div><h2 id="prescription-confirm-title">Confirm consultation</h2><p>Check the prescription and treatment items before saving.</p></div><button type="button" onClick={onEdit} aria-label="Return to consultation">×</button></div>
    <div className="prescription-confirm-body">
      {items.length === 0 ? <p className="prescription-empty">No prescription or treatment items. Review the consultation, then save.</p> : items.map((item, index) => <article className="prescription-confirm-item" key={`${item.medicationName ?? 'item'}-${index}`}>
        <div className="prescription-confirm-title"><strong>{index + 1}. {item.medicationName || 'Unnamed item'}</strong>{item.servicePrice != null && <span>Rs {Number(item.servicePrice).toFixed(2)}</span>}</div>
        <p>{[item.dose, item.frequency, item.durationDays ? `${item.durationDays} day${Number(item.durationDays) === 1 ? '' : 's'}` : '', item.quantity ? `Qty ${item.quantity}` : ''].filter(Boolean).join(' · ') || 'Directions not completed'}</p>
        <small>{String(item.instructions ?? '').trim() || 'No additional directions'}</small>
      </article>)}
    </div>
    <div className="dialog-actions"><button className="secondary" type="button" onClick={onEdit}>Edit consultation</button><button className="primary" type="button" onClick={onConfirm}>Confirm and save</button></div>
  </section></div>
}
