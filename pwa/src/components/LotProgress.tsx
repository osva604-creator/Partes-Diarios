import type { cycleProjection } from '../lib/parity'

export function LotProgress({ projection, unit, shared }: { projection: ReturnType<typeof cycleProjection>; unit: string; shared: boolean }) {
  const amount = (value: number) => `${new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(value)} ${unit}`
  return <div className="lot-progress-panel">
    <b>{shared ? 'Avance del lote' : 'Acumulado de la tarea'}</b>
    {shared && projection.percent != null && <><small>{Math.round(projection.percent)}% del objetivo</small><div className="lot-progress-track"><span style={{ width: `${projection.percent}%` }} /></div></>}
    <div className={`lot-progress-metrics ${shared ? '' : 'two'}`}>
      {shared && <div><small>Objetivo <span title="Referencia disponible del lote; si falta, se muestra Sin dato." className="field-help">?</span></small><strong>{projection.target > 0 ? amount(projection.target) : 'Sin dato'}</strong></div>}
      <div><small>Ya cargado <span title="Partes anteriores de esta tarea en el lote." className="field-help">?</span></small><strong>{amount(projection.accumulated)}</strong></div>
      <div><small>{shared ? 'Con este parte' : 'Total al guardar'}</small><strong>{amount(projection.projected)}</strong></div>
      {shared && <div><small>Quedará pendiente</small><strong>{projection.target > 0 ? amount(projection.remaining) : 'Sin objetivo'}</strong></div>}
    </div>
  </div>
}
