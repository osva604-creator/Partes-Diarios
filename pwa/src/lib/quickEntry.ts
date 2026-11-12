export type QuickEntryCatalogs = {
  farms: { id: string; name: string }[]
  lots: { id: string; farm_id: string; lot_code: string; lot_name: string; selectable: boolean }[]
  operations: { operation_code: string; name: string }[]
  personnel: { employee_code: string; full_name: string }[]
  machines: { machine_code: string; brand: string; model: string }[]
  inputs: { input_code: string; description: string; unit: string }[]
  fronts: { id: string; name: string }[]
}

export type QuickEntryResult = {
  date: string
  serviceOrder: string
  farmId: string
  lotId: string
  operationCode: string
  frontId: string
  people: string[]
  machines: Record<string, string>
  quantity: string
  notes: string
  inputs: { input_code: string; dose: string; quantity: string; unit: string; quantity_manual: boolean }[]
  notices: string[]
  recognized: number
}

const numberWords: Record<string, number> = {
  CERO: 0, UN: 1, UNO: 1, UNA: 1, DOS: 2, TRES: 3, CUATRO: 4, CINCO: 5,
  SEIS: 6, SIETE: 7, OCHO: 8, NUEVE: 9, DIEZ: 10, ONCE: 11, DOCE: 12,
  TRECE: 13, CATORCE: 14, QUINCE: 15, DIECISEIS: 16, DIECISIETE: 17,
  DIECIOCHO: 18, DIECINUEVE: 19, VEINTE: 20, VEINTIUNO: 21, VEINTIDOS: 22,
  VEINTITRES: 23, VEINTICUATRO: 24, VEINTICINCO: 25, VEINTISEIS: 26,
  VEINTISIETE: 27, VEINTIOCHO: 28, VEINTINUEVE: 29, TREINTA: 30, CUARENTA: 40,
  CINCUENTA: 50, SESENTA: 60, SETENTA: 70, OCHENTA: 80, NOVENTA: 90,
  CIEN: 100, CIENTO: 100, DOSCIENTOS: 200, TRESCIENTOS: 300,
  CUATROCIENTOS: 400, QUINIENTOS: 500, SEISCIENTOS: 600,
  SETECIENTOS: 700, OCHOCIENTOS: 800, NOVECIENTOS: 900,
}

const fold = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/gi, ' ').trim().toLocaleUpperCase()
const unique = <T,>(values: T[]) => values.length === 1 ? values[0] : undefined

function similarity(left: string, right: string) {
  if (left === right) return 100
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index)
  for (let i = 1; i <= left.length; i += 1) {
    let diagonal = previous[0]
    previous[0] = i
    for (let j = 1; j <= right.length; j += 1) {
      const old = previous[j]
      previous[j] = Math.min(previous[j] + 1, previous[j - 1] + 1, diagonal + (left[i - 1] === right[j - 1] ? 0 : 1))
      diagonal = old
    }
  }
  return 100 * (1 - previous[right.length] / Math.max(left.length, right.length, 1))
}

function parseNumber(source: string) {
  const value = source.trim()
  if (/^\d+(?:[.,]\d+)*$/.test(value)) {
    if (value.includes(',') && value.includes('.')) return Number(value.replace(/\./g, '').replace(',', '.'))
    if (/^\d{1,3}(?:\.\d{3})+$/.test(value)) return Number(value.replace(/\./g, ''))
    return Number(value.replace(',', '.'))
  }
  let total = 0
  let current = 0
  for (const token of fold(value).split(' ')) {
    if (token === 'MIL') { total += (current || 1) * 1000; current = 0 }
    else if (token !== 'Y' && token in numberWords) current += numberWords[token]
  }
  return total + current
}

function matchByName<T extends { name?: string; full_name?: string; description?: string; brand?: string }>(text: string, rows: T[], field: 'name' | 'full_name' | 'description' | 'brand') {
  const words = text.split(' ').filter(Boolean)
  const ranked = rows.map((row) => {
    const label = fold(String(row[field] ?? ''))
    if (label.length < 4) return { row, score: 0 }
    if ((` ${text} `).includes(` ${label} `)) return { row, score: 100 }
    const labelWords = label.split(' ').filter((word) => word.length > 2)
    const score = labelWords.length ? labelWords.reduce((sum, word) => sum + Math.max(0, ...words.map((candidate) => similarity(word, candidate))), 0) / labelWords.length : 0
    return { row, score }
  }).filter((item) => item.score >= 90).sort((a, b) => b.score - a.score)
  if (!ranked.length || (ranked.length > 1 && ranked[0].score - ranked[1].score < 3)) return undefined
  return ranked[0].row
}

function asDate(parts: string[], today: Date) {
  let year: number, month: number, day: number
  if (parts[0].length === 4) [year, month, day] = parts.map(Number)
  else { day = Number(parts[0]); month = Number(parts[1]); year = Number(parts[2] || today.getFullYear()); if (year < 100) year += 2000 }
  const date = new Date(year, month - 1, day, 12)
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return ''
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

export function parseQuickEntry(raw: string, catalogs: QuickEntryCatalogs, today = new Date()): QuickEntryResult {
  const text = fold(raw)
  const plain = raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  const notices: string[] = []
  const serviceOrder = plain.match(/\b(?:OS|ORDEN\s+DE\s+SERVICIO)\s*[:#-]?\s*([A-Z0-9][A-Z0-9/.-]{0,39})/i)?.[1] ?? ''
  let date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  const dateMatch = raw.match(/\b(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/.\-]\d{1,2}(?:[/.\-]\d{2,4})?)\b/)
  if (dateMatch) {
    const parsed = asDate(dateMatch[1].split(/[/.\-]/), today)
    if (parsed) date = parsed
    else notices.push('La fecha escrita no es válida; revisala antes de guardar.')
  } else if (text.split(' ').includes('AYER') || text.split(' ').includes('ANTEAYER')) {
    const offset = text.split(' ').includes('ANTEAYER') ? 2 : 1
    const relative = new Date(today.getFullYear(), today.getMonth(), today.getDate() - offset, 12)
    date = `${relative.getFullYear()}-${String(relative.getMonth() + 1).padStart(2, '0')}-${String(relative.getDate()).padStart(2, '0')}`
  }

  const farm = matchByName(text, catalogs.farms, 'name')
  const lotCode = plain.match(/\bLOTE\s*(?:N(?:RO|UM(?:ERO)?)?\.?\s*)?[:#-]?\s*(\d{1,6})/i)?.[1]
  const possibleLots = catalogs.lots.filter((lot) => lot.selectable && (!farm || lot.farm_id === farm.id) && (
    (lotCode && lot.lot_code.replace(/^0+/, '') === lotCode.replace(/^0+/, '')) ||
    (lot.lot_name.trim().length > 2 && text.includes(fold(lot.lot_name)))
  ))
  const lot = unique(possibleLots)
  if (possibleLots.length > 1 && !lot) notices.push('El lote coincide con más de una ubicación; seleccioná finca y lote manualmente.')

  const taskCode = plain.match(/\b(?:TAREA|OPERACION)\s*[:#-]?\s*(\d{2,})/i)?.[1]
  const operationMatches = taskCode
    ? catalogs.operations.filter((item) => item.operation_code === taskCode)
    : [matchByName(text, catalogs.operations, 'name')].filter((item): item is QuickEntryCatalogs['operations'][number] => Boolean(item))
  const operation = unique(operationMatches)
  const front = matchByName(text, catalogs.fronts, 'name')

  const explicitCodes = [...plain.matchAll(/\bLEGAJOS?\s*[:#-]?\s*((?:\d+\s*(?:(?:,|Y|E)\s*)?)+)/gi)]
    .flatMap((match) => [...match[1].matchAll(/\d+/g)].map((part) => part[0]))
  const people = explicitCodes.length
    ? catalogs.personnel.filter((person) => explicitCodes.includes(person.employee_code)).map((person) => person.employee_code)
    : catalogs.personnel.filter((person) => person.full_name.trim().length > 4 && text.includes(fold(person.full_name))).map((person) => person.employee_code)
  for (const code of explicitCodes) if (!catalogs.personnel.some((person) => person.employee_code === code)) notices.push(`El legajo ${code} no aparece en el personal activo.`)

  const machineMarker = plain.match(/\b(?:MAQUINA|MAQUINARIA|EQUIPO|VEHICULO|TRACTOR)\s*[:#-]?\s*(\d{2,})/i)?.[1]
  let machine = machineMarker
    ? unique(catalogs.machines.filter((item) => item.machine_code === machineMarker || item.machine_code.endsWith(machineMarker)))
    : undefined
  if (!machine && !machineMarker) {
    const machineMatches = catalogs.machines.filter((item) => [item.brand, item.model].some((label) => label.trim().length > 2 && text.includes(fold(label))))
    machine = unique(machineMatches)
  }
  const machines = machine && people.length === 1 ? { [people[0]]: machine.machine_code } : {}
  if (machine && people.length > 1) notices.push('Se reconoció una máquina, pero hay varias personas; asignala a cada una en el formulario.')
  if (machineMarker && !machine) notices.push(`No pude resolver la máquina ${machineMarker} sin ambigüedad.`)

  const numericOrWords = `(?:\\d+(?:[.,]\\d+)*|(?:${Object.keys(numberWords).join('|')}|MIL|Y)(?:\\s+(?:${Object.keys(numberWords).join('|')}|MIL|Y)){0,7})`
  const unitPattern = '(?:HECTAREAS?|HA|SURCOS?|SC|TONELADAS?|TN|HORAS?|HS|H|JORNALES?|JN)'
  const unitMatch = plain.toUpperCase().match(new RegExp(`(?<![\\w/-])(${numericOrWords})\\s*(${unitPattern})\\b`, 'i'))
  const explicitQuantity = plain.match(new RegExp(`\\b(?:CANTIDAD(?:\\s+TOTAL)?|HIZO|REALIZO)\\s*[:=]?\\s*(${numericOrWords})(?=\\W|$)`, 'i'))?.[1]
  const quantityValue = explicitQuantity ? parseNumber(explicitQuantity) : unitMatch ? parseNumber(unitMatch[1]) : 0
  const quantity = Number.isFinite(quantityValue) && quantityValue > 0 ? String(quantityValue) : ''

  const inputCode = plain.match(/\b(?:INSUMO|PRODUCTO)\s*[:#-]?\s*(\d{2,})/i)?.[1]
  const input = inputCode ? unique(catalogs.inputs.filter((item) => item.input_code === inputCode)) : matchByName(text, catalogs.inputs, 'description')
  const doseText = plain.match(new RegExp(`\\bDOSIS(?:\\s+DE)?\\s*[:=]?\\s*(${numericOrWords})`, 'i'))?.[1]
  const consumption = plain.match(new RegExp(`\\b(?:CONSUMO|CANTIDAD\\s+(?:DE\\s+)?INSUMO)(?:\\s+DE)?\\s*[:=]?\\s*(${numericOrWords})\\s*(LITROS?|LTS?|LT|L|KILOGRAMOS?|KILOS?|KGS?|KG|GRAMOS?|GR|G|TONELADAS?|TN|UNIDADES?|UN)\\b`, 'i'))
  const parsedDose = doseText ? parseNumber(doseText) : 0
  const parsedConsumption = consumption ? parseNumber(consumption[1]) : 0
  const inputUnit = (value: string) => ({ L: 'L', LT: 'L', LTS: 'L', LITRO: 'L', LITROS: 'L', G: 'GR', GR: 'GR', GRAMO: 'GR', GRAMOS: 'GR', KG: 'KG', KGS: 'KG', KILO: 'KG', KILOS: 'KG', KILOGRAMO: 'KG', KILOGRAMOS: 'KG', TN: 'TN', TONELADA: 'TN', TONELADAS: 'TN', UN: 'UN', UNIDAD: 'UN', UNIDADES: 'UN' } as Record<string, string>)[value] || value
  const sourceUnit = consumption ? inputUnit(consumption[2].toUpperCase()) : input?.unit || ''
  const targetUnit = inputUnit(input?.unit.toUpperCase() || '')
  const massFactor: Record<string, number> = { GR: 0.001, KG: 1, TN: 1000 }
  let storedConsumption = parsedConsumption
  let storedUnit = targetUnit || sourceUnit
  if (consumption && input && sourceUnit !== targetUnit) {
    if (massFactor[sourceUnit] != null && massFactor[targetUnit] != null) storedConsumption = parsedConsumption * massFactor[sourceUnit] / massFactor[targetUnit]
    else { storedUnit = sourceUnit; notices.push(`El consumo esta en ${sourceUnit} y el insumo usa ${targetUnit || 'otra unidad'}; revisa la conversion.`) }
  }
  const inputLines = input ? [{
    input_code: input.input_code,
    dose: Number.isFinite(parsedDose) ? String(parsedDose) : '0',
    quantity: Number.isFinite(storedConsumption) && storedConsumption > 0 ? String(storedConsumption) : '',
    unit: storedUnit,
    quantity_manual: Boolean(storedConsumption),
  }] : []
  if (consumption && !input) notices.push('Se detectó consumo, pero no se identificó un insumo; agregalo manualmente.')

  const noteMatch = raw.match(/\bOBSERVACIONES?\s*[:=]?\s*(.+)$/i)
  const notes = noteMatch?.[1]?.trim() || raw.trim()
  return { date, serviceOrder, farmId: farm?.id ?? '', lotId: lot?.id ?? '', operationCode: operation?.operation_code ?? '', frontId: front?.id ?? '', people: [...new Set(people)], machines, quantity, notes, inputs: inputLines, notices, recognized: [farm, lot, operation].filter(Boolean).length }
}
