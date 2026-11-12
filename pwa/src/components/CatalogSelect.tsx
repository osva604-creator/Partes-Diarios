import { useId, useState } from 'react'
import { ChevronDown, X } from 'lucide-react'

type Option = { value: string; label: string }
export function CatalogSelect({ label, options, values = [], multiple = false, placeholder, disabled = false, help, autoFocus = false, onChange }: {
  label: string; options: Option[]; values?: string[]; multiple?: boolean; placeholder: string; disabled?: boolean; help?: string; autoFocus?: boolean; onChange: (values: string[]) => void
}) {
  const id = useId()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const normalized = query.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase()
  const available = options.filter((option) => !values.includes(option.value) && option.label.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase().includes(normalized))
  function choose(value: string) {
    onChange(multiple ? [...values, value] : [value])
    setQuery(''); setActive(0); setOpen(multiple)
  }
  return <div className="catalog-select" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false) }}>
    <label htmlFor={id}>{label}{help && <span className="field-help" title={help} aria-hidden="true">?</span>}</label>
    <div className={`catalog-select-control ${disabled ? 'is-disabled' : ''}`}>
      {multiple && values.map((value) => <span className="task-chip" key={value}>{options.find((option) => option.value === value)?.label ?? value}<button type="button" disabled={disabled} aria-label={`Quitar ${options.find((option) => option.value === value)?.label ?? value}`} onClick={() => onChange(values.filter((code) => code !== value))}><X size={12} /></button></span>)}
      <input id={id} role="combobox" autoFocus={autoFocus} autoComplete="off" aria-description={help} aria-expanded={open} aria-controls={`${id}-options`} aria-autocomplete="list" aria-activedescendant={open && available[active] ? `${id}-${active}` : undefined} disabled={disabled} value={query} placeholder={values.length && multiple ? '' : placeholder} onFocus={() => setOpen(true)} onChange={(event) => { setQuery(event.target.value); setActive(0); setOpen(true) }} onKeyDown={(event) => {
        if (event.key === 'Escape' && open) { event.preventDefault(); setOpen(false) }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setOpen(true); setActive((index) => Math.max(0, Math.min(available.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))) }
        if (event.key === 'Enter') { event.preventDefault(); if (open && available[active]) choose(available[active].value); else setOpen(true) }
        if (event.key === 'Backspace' && !query && multiple && values.length) onChange(values.slice(0, -1))
      }} />
      <button type="button" className="catalog-select-toggle" disabled={disabled} aria-label={`Abrir ${label.toLowerCase()}`} onClick={() => { setOpen((current) => !current); setActive(0) }}><ChevronDown size={15} /></button>
    </div>
    {open && !disabled && <div className="catalog-select-options" role="listbox" id={`${id}-options`} aria-label={label} aria-multiselectable={multiple || undefined}>
      {available.length ? available.map((option, index) => <button type="button" role="option" aria-selected={index === active} id={`${id}-${index}`} className={index === active ? 'is-active' : ''} key={option.value} onMouseDown={(event) => event.preventDefault()} onMouseEnter={() => setActive(index)} onClick={() => choose(option.value)}>{option.label}</button>) : <span>No hay opciones disponibles.</span>}
    </div>}
  </div>
}
