import { useRef, useState } from 'react'

export default function QuickTextarea({ label, name, options, maxLength, rows = 2 }: { label: string; name: string; options: readonly string[]; maxLength: number; rows?: number }) {
  const textarea = useRef<HTMLTextAreaElement>(null)
  const [value, setValue] = useState('')
  const selected = value.split(/[\n,]+/).map(item => item.trim().toLowerCase()).filter(Boolean)

  function add(option: string) {
    const current = textarea.current?.value ?? ''
    const tokens = current.split(/[\n,]+/).map(item => item.trim().toLowerCase()).filter(Boolean)
    if (tokens.includes(option.toLowerCase())) return
    const next = current.trim() ? `${current.trim().replace(/,$/, '')}, ${option}` : option
    if (next.length > maxLength) return
    if (textarea.current) {
      textarea.current.value = next
      textarea.current.focus()
    }
    setValue(next)
  }

  return <label className="wide quick-textarea"><span>{label}</span><div className="quick-picks"><span>Quick add</span>{options.map(option => <button type="button" key={option} aria-pressed={selected.includes(option.toLowerCase())} onClick={() => add(option)}>{option}</button>)}</div><textarea ref={textarea} name={name} rows={rows} maxLength={maxLength} onChange={event => setValue(event.currentTarget.value)} /></label>
}
