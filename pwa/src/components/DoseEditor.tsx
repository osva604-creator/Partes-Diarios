import { FlaskConical, Leaf, Trash2 } from 'lucide-react'
import { CatalogSelect } from './CatalogSelect'
import { defaultDoseBasis, doseBasisLabel, doseBasisOptions, inputSnapshot } from '../lib/parity'
import type { DoseLot, DoseOperation, InputDraft } from '../lib/parity'

type InputItem = { input_code: string; description: string; unit: string }
export function DoseEditor({ lot, operation, operations, inputs, lines, declared, frequent, selectiveArea = 0, onChange }: {
  lot: DoseLot; operation: DoseOperation; operations: { unit: string; unit_description?: string }[]; inputs: InputItem[]; lines: InputDraft[]; declared: number; frequent: string[]; selectiveArea?: number; onChange: (lines: InputDraft[]) => void
}) {
  const units = [...new Set(operations.map((item) => item.unit))]
  const descriptions = Object.fromEntries(operations.map((item) => [item.unit, item.unit_description || item.unit]))
  const suggested = defaultDoseBasis(lot, operation, units)
  const amount = (value: number, digits = 3) => new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value)
  function add(code: string) {
    const item = inputs.find((input) => input.input_code === code)
    if (item && !lines.some((line) => line.input_code === code)) onChange([...lines, { input_code: code, dose: '', quantity: '', unit: item.unit, dose_basis: suggested }])
  }
  function patch(index: number, values: Partial<InputDraft>) { onChange(lines.map((line, row) => row === index ? { ...line, ...values } : line)) }
  return <section className="form-section input-dose-section">
    <h2><FlaskConical size={18} /> Insumos y dosis</h2>
    <CatalogSelect label="Buscar insumos" placeholder="Escribí el nombre o código del insumo…" options={inputs.filter((item) => !lines.some((line) => line.input_code === item.input_code)).map((item) => ({ value: item.input_code, label: `${item.description} · ${item.input_code} · ${item.unit || '-'}` }))} onChange={(values) => add(values[0])} />
    <div className="frequent-inputs"><small>Productos frecuentes</small><div>{frequent.map((code) => { const item = inputs.find((input) => input.input_code === code); return item && <button type="button" className="secondary-button" key={code} disabled={lines.some((line) => line.input_code === code)} onClick={() => add(code)}><Leaf size={13} /> {item.description}</button> })}</div></div>
    {lines.length > 0 && <small className="helper-text">Insumos agregados</small>}
    {lines.map((line, index) => {
      const snapshot = inputSnapshot(line, lot, declared, operation.unit, suggested, selectiveArea)
      const item = inputs.find((input) => input.input_code === line.input_code)
      const basis = line.dose_basis || suggested
      return <div className="input-dose-card" key={line.input_code}>
        <div className="input-dose-row">
          <div><b>{item?.description ?? line.input_code}</b><small>Código {line.input_code} · Unidad {line.unit || '-'}</small></div>
          <label>Calcular dosis por<select value={basis} onChange={(event) => patch(index, { dose_basis: event.target.value, quantity: '', quantity_manual: false })}>{doseBasisOptions(lot, units, basis).map((unit) => <option key={unit} value={unit}>{doseBasisLabel(unit, descriptions)}</option>)}</select></label>
          <label>Dosis teórica<input type="number" min="0" step="0.001" value={line.dose} placeholder="Ingresá la dosis" onChange={(event) => patch(index, { dose: event.target.value, quantity: '', quantity_manual: false })} /></label>
          <label>Cantidad ({line.unit || 'unidad'})<input type="number" min="0" step="0.1" value={line.quantity_manual ? line.quantity : snapshot.quantity || ''} placeholder="Ingresá la cantidad" onChange={(event) => patch(index, { quantity: event.target.value, quantity_manual: true })} /></label>
          <div className="dose-result"><small>Dosis real</small><b>{snapshot.actual_dose == null ? '—' : amount(snapshot.actual_dose)}</b></div>
          <button type="button" className="text-button" onClick={() => onChange(lines.filter((_, row) => row !== index))}><Trash2 size={14} /> Quitar</button>
        </div>
        {snapshot.dose_basis_quantity == null && <p className="helper-text">Sin dato del lote para esta unidad: no se puede calcular la dosis real ni sugerir la cantidad. Podés elegir otra unidad o cargar la cantidad aplicada.</p>}
      </div>
    })}
  </section>
}
