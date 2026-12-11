export type DoseLot = { gross_area: number | null; net_area: number | null; furrows: number | null }
export type DoseOperation = { unit: string; source_data?: { Unidad_avance?: string } }
export type InputDraft = { input_code: string; dose: string; quantity: string; unit: string; dose_basis?: string; quantity_manual?: boolean }
export const DOSE_CONTRACT_VERSION = 2
export type CycleContext = {
  open_cycle: { id: string; cycle_no: number; unit: string; target_quantity: number; target_available: boolean; allocation_mode: string } | null
  accumulated: number; target_quantity: number | null; completed_open_cycle: boolean; next_cycle_no: number
}

export const normalizeUnit = (value: string) => value.trim().toUpperCase()
export const advanceSource = (operation: DoseOperation) => operation.source_data?.Unidad_avance?.trim() || operation.unit

export function taskDisplayLabel(operation: { operation_code: string; name: string; task_type: string } | undefined, fallback = '') {
  if (!operation) return fallback
  const type = operation.task_type.trim().toLowerCase()
  const suffix = type.startsWith('mecan') ? 'Mec.' : type.startsWith('man') ? 'Man.' : operation.task_type
  return `${operation.operation_code} — ${operation.name}${suffix ? ` (${suffix})` : ''}`
}

export function inventoryTarget(lot: DoseLot, operation: DoseOperation): number | null {
  const source = normalizeUnit(advanceSource(operation))
  const unit = normalizeUnit(operation.unit)
  const value = unit === 'SC' && source === 'SURCOS' ? lot.furrows
    : unit === 'HA' && source === 'AREA B' ? lot.gross_area
      : unit === 'HA' && source === 'AREA N' ? lot.net_area : null
  return value != null && value > 0 ? Number(value) : null
}

export function doseBasisLabel(basis: string, descriptions: Record<string, string> = {}) {
  return ({ 'AREA B': 'Ha Brutas', 'AREA N': 'Ha Netas', SURCOS: 'Surcos' } as Record<string, string>)[basis] || (descriptions[basis] ? `${basis} — ${descriptions[basis]}` : basis || 'Base no registrada')
}

export function doseBasisOptions(lot: DoseLot, units: string[], selected = '') {
  const special = [lot.gross_area && lot.gross_area > 0 ? 'AREA B' : '', lot.net_area && lot.net_area > 0 ? 'AREA N' : '', lot.furrows && lot.furrows > 0 ? 'SURCOS' : ''].filter(Boolean)
  return [...new Set([...special, ...units, ...(selected ? [selected] : [])])]
}

export function defaultDoseBasis(lot: DoseLot, operation: DoseOperation, units: string[]) {
  const options = doseBasisOptions(lot, units)
  const suggested = advanceSource(operation)
  return options.includes(suggested) ? suggested : options.find((unit) => normalizeUnit(unit) === normalizeUnit(operation.unit)) || options[0] || operation.unit
}

export function doseBasisQuantity(basis: string, lot: DoseLot, declared: number, taskUnit: string, selectiveArea = 0, contractVersion = DOSE_CONTRACT_VERSION): number | null {
  const special = ({ 'AREA B': lot.gross_area, 'AREA N': lot.net_area, SURCOS: lot.furrows } as Record<string, number | null>)[basis]
  if (contractVersion < 2) {
    if (['AREA B', 'AREA N', 'SURCOS'].includes(basis)) return special != null && special > 0 ? Number(special) : null
    return normalizeUnit(basis) === normalizeUnit(taskUnit) && Number.isFinite(declared) && declared > 0 ? declared : null
  }
  if ((basis === 'AREA B' || basis === 'AREA N') && Number(selectiveArea) > 0) return Number(selectiveArea)
  const basisUnit = basis === 'AREA B' || basis === 'AREA N' ? 'HA' : basis === 'SURCOS' ? 'SC' : basis
  if (normalizeUnit(basisUnit) === normalizeUnit(taskUnit)) {
    return Number.isFinite(declared) && declared > 0 ? declared : null
  }
  if (['AREA B', 'AREA N', 'SURCOS'].includes(basis)) return special != null && special > 0 ? Number(special) : null
  return null
}

export function calculateInputTotal(basis: number, dose: number, unit: string) {
  return basis * dose / (normalizeUnit(unit) === 'TN' ? 1000 : 1)
}

export function calculateActualInputDose(quantity: number, basis: number, unit: string) {
  return quantity * (normalizeUnit(unit) === 'TN' ? 1000 : 1) / basis
}

export function inputSnapshot(line: InputDraft, lot: DoseLot, declared: number, taskUnit: string, defaultBasis: string, selectiveArea = 0, contractVersion = DOSE_CONTRACT_VERSION) {
  const basis = line.dose_basis || defaultBasis
  const basisQuantity = doseBasisQuantity(basis, lot, declared, taskUnit, selectiveArea, contractVersion)
  const theoretical = basisQuantity != null && Number(line.dose) > 0 ? calculateInputTotal(basisQuantity, Number(line.dose), line.unit) : null
  const quantity = line.quantity_manual ? Number(line.quantity || 0) : theoretical ?? Number(line.quantity || 0)
  const storedQuantity = Math.round(quantity * 1000) / 1000
  return { input_code: line.input_code, dose: Number(line.dose || 0), quantity: storedQuantity, unit: line.unit, dose_basis: basis, dose_basis_quantity: basisQuantity, actual_dose: basisQuantity != null && basisQuantity > 0 ? calculateActualInputDose(storedQuantity, basisQuantity, line.unit) : null, dose_contract_version: contractVersion }
}

export function validateSelectiveArea(value: number | string) {
  const area = Number(value)
  return Number.isFinite(area) && area >= 0 && Math.abs(area * 10 - Math.round(area * 10)) < 1e-8
}

export function selectiveDoseWarning(selectiveArea: number, declared: number) {
  return selectiveArea > declared + 0.01
}

export function supportsSelectiveArea(operation: DoseOperation) {
  const source = normalizeUnit(operation.source_data?.Unidad_avance || '')
  return normalizeUnit(operation.unit) === 'HA' || source === 'AREA B' || source === 'AREA N'
}

export function cycleProjection(context: CycleContext | null, declared: number) {
  const accumulated = context?.completed_open_cycle ? 0 : Number(context?.accumulated || 0)
  const target = Number(context?.target_quantity || 0)
  const projected = accumulated + (Number.isFinite(declared) ? declared : 0)
  return { accumulated, target, projected, remaining: Math.max(0, target - projected), percent: target > 0 ? Math.max(0, Math.min(100, projected / target * 100)) : null, exceeds: target > 0 && projected > target + 0.01 }
}
