import { ArrowLeft, UserPlus, Users } from 'lucide-react'

export type AllocationDraft = { attendance: string; quantity: string; replacement_code: string; person_hours: string; machine_start_time: string; machine_end_time: string }
type Person = { employee_code: string; full_name: string }
type Machine = { machine_code: string; brand: string; model: string; operational_group: string }
export function StaffEditor({ people, machines, details, assignedMachines, selectedRows, shared, unit, personHours, defaultHours, inputs, total, busy, caption, emptyMessage, children, onRows, onDetail, onMachine, onBack, onRedistribute, onRemove, onReplace, onAdd, onHours }: {
  people: Person[]; machines: Machine[]; details: Record<string, AllocationDraft>; assignedMachines: Record<string, string>; selectedRows: string[]; shared: boolean; unit: string; personHours: boolean; defaultHours: string; inputs: number; total: number; busy: boolean; caption: string; emptyMessage?: string; children?: React.ReactNode
  onRows: (rows: string[]) => void; onDetail: (code: string, key: keyof AllocationDraft, value: string) => void; onMachine: (code: string, machine: string) => void; onBack: () => void; onRedistribute: () => void; onRemove: () => void; onReplace: () => void; onAdd: () => void; onHours: () => void
}) {
  return <section className="staff-editor-section">
    <div className="page-intro"><h2>Paso 3 · Personal y vehículos</h2><p>Confirmá quiénes trabajaron, sus cantidades y los datos de las máquinas.</p></div>
    <button className="secondary-button staff-back-button" type="button" onClick={onBack}><ArrowLeft size={15} /> Volver a tarea</button>
    <h2 className="staff-panel-title"><Users size={18} /> Personal y vehículos</h2>
    {caption && <p className="helper-text">{caption}</p>}{children}
    {!people.length ? <div className="notice info">{emptyMessage || 'Seleccioná el personal o un frente para completar el parte.'}</div> : <>
      <div className="allocation-grid-wrap"><table className="allocation-grid reference-allocation-grid"><thead><tr>
        <th>✓</th><th>Legajo</th><th>Empleado</th><th>Estado</th>{personHours && <th>Horas persona</th>}<th>Cantidad</th><th>Vehículo / máquina</th><th>H-Km inicio</th><th>H-Km fin</th>
      </tr></thead><tbody>{people.map((person) => {
        const code = person.employee_code
        const detail = details[code] ?? { attendance: 'Presente', quantity: '', replacement_code: '', person_hours: defaultHours, machine_start_time: '', machine_end_time: '' }
        const machine = assignedMachines[code] || ''
        return <tr key={code} className={selectedRows.includes(code) ? 'is-selected' : ''}>
          <td data-label="Seleccionar"><input type="checkbox" aria-label={`Seleccionar ${person.full_name}`} checked={selectedRows.includes(code)} onChange={(event) => onRows(event.target.checked ? [...selectedRows, code] : selectedRows.filter((row) => row !== code))} /></td>
          <td data-label="Legajo">{code}</td><td data-label="Empleado">{person.full_name}</td>
          <td data-label="Estado"><select aria-label={`Estado de ${person.full_name}`} value={detail.attendance} onChange={(event) => onDetail(code, 'attendance', event.target.value)}><option>Presente</option><option>Ausente</option><option>Cantidad fija</option></select></td>
          {personHours && <td data-label="Horas persona"><input aria-label={`Horas de ${person.full_name}`} type="number" min="0" max="48" step="0.5" value={detail.person_hours} onChange={(event) => onDetail(code, 'person_hours', event.target.value)} /></td>}
          <td data-label="Cantidad"><input aria-label={`Cantidad de tarea de ${person.full_name}`} type="number" min="0" step={unit.toUpperCase() === 'SC' ? '1' : '0.001'} value={detail.attendance === 'Ausente' ? '0' : detail.quantity} disabled={detail.attendance === 'Ausente'} onChange={(event) => onDetail(code, 'quantity', event.target.value)} /></td>
          <td data-label="Vehículo / máquina"><select aria-label={`Vehículo de ${person.full_name}`} value={machine} disabled={!machines.length} onChange={(event) => onMachine(code, event.target.value)}><option value="">Sin vehículo</option>{machines.map((item) => <option key={item.machine_code} value={item.machine_code}>{item.machine_code} — {item.operational_group} — {item.brand} {item.model}</option>)}</select></td>
          <td data-label="H-Km inicio"><input aria-label={`Medidor inicial de ${person.full_name}`} type="number" min="0" step="1" disabled={!machine} value={detail.machine_start_time} onChange={(event) => onDetail(code, 'machine_start_time', event.target.value)} /></td>
          <td data-label="H-Km fin"><input aria-label={`Medidor final de ${person.full_name}`} type="number" min="0" step="1" disabled={!machine} value={detail.machine_end_time} onChange={(event) => onDetail(code, 'machine_end_time', event.target.value)} /></td>
        </tr>
      })}</tbody></table></div>
      <div className="staff-summary"><div><small>Total distribuido</small><strong>{new Intl.NumberFormat('es-AR', { maximumFractionDigits: 3 }).format(total)} {unit}</strong></div><div><small>Insumos del parte</small><strong>{inputs ? `${inputs} producto(s)` : 'Sin insumo'}</strong></div></div>
      {shared && <p className="helper-text">Editá la cantidad de quien hizo menos y usá “Redistribuir saldo”; esa cantidad quedará fija.</p>}
    </>}
    <div className="form-actions staff-actions">
      {shared && <button type="button" className="secondary-button" disabled={!people.length} onClick={onRedistribute}>Redistribuir saldo</button>}
      <button type="button" className="secondary-button" disabled={!selectedRows.length} onClick={onRemove}>Quitar seleccionados</button>
      <button type="button" className="secondary-button" disabled={selectedRows.length !== 1} onClick={onReplace}>Reemplazar seleccionado</button>
      <button type="button" className="secondary-button" onClick={onAdd}><UserPlus size={14} /> Agregar persona y vehículo</button>
      {personHours && <button type="button" className="secondary-button" disabled={!people.length} onClick={onHours}>Aplicar {Number(defaultHours)} h a todos</button>}
      <button type="submit" className="primary-button" disabled={busy || !people.length}>{busy ? 'Preparando…' : 'Confirmar tarea'}</button>
    </div>
  </section>
}
