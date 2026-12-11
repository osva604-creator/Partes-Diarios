import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib'
import { doseBasisLabel } from './parity'

type Row = Record<string, any>

const PAGE = { width: 841.89, height: 595.28 }
const mm = (value: number) => value * 72 / 25.4
const GREEN = rgb(0.322, 0.404, 0.278)
const PALE = rgb(0.914, 0.933, 0.898)
const PALE_ALT = rgb(0.957, 0.965, 0.945)
const GRID = rgb(0.682, 0.722, 0.667)
const TEXT = rgb(0.149, 0.196, 0.165)
const MUTED = rgb(0.408, 0.443, 0.408)
const WHITE = rgb(1, 1, 1)
const LEFT = mm(7)
const RIGHT = PAGE.width - mm(7)
const BOTTOM = mm(9)

function safeText(value: unknown) {
  return String(value ?? '').normalize('NFC')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/[\u00b7\u2022]/g, '|')
    .replace(/[^\u0000-\u00ff]/g, '?')
}

function wrapText(value: unknown, font: PDFFont, size: number, maxWidth: number) {
  const source = safeText(value).replace(/\s+/g, ' ').trim()
  if (!source) return ['']
  const lines: string[] = []
  let line = ''
  for (const word of source.split(' ')) {
    const candidate = line ? `${line} ${word}` : word
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth || !line) {
      if (font.widthOfTextAtSize(candidate, size) <= maxWidth) line = candidate
      else {
        let part = ''
        for (const char of word) {
          const next = part + char
          if (font.widthOfTextAtSize(next, size) > maxWidth && part) { lines.push(part); part = char }
          else part = next
        }
        line = part
      }
    } else { lines.push(line); line = word }
  }
  if (line) lines.push(line)
  return lines.length ? lines : ['']
}

function drawHeader(page: PDFPage, report: Row, pageNo: number, regular: PDFFont, bold: PDFFont) {
  page.drawRectangle({ x: 0, y: PAGE.height - mm(14), width: PAGE.width, height: mm(14), color: GREEN })
  page.drawText('PARTE DIARIO', { x: LEFT, y: PAGE.height - mm(8.5), size: 13, font: bold, color: WHITE })
  page.drawText(`ID ${safeText(report.report_code)}`, { x: RIGHT - bold.widthOfTextAtSize(`ID ${safeText(report.report_code)}`, 9), y: PAGE.height - mm(7), size: 9, font: bold, color: WHITE })
  const date = new Date(`${report.report_date}T12:00:00`).toLocaleDateString('es-AR')
  const right = `Fecha ${date} | Pagina ${pageNo}`
  page.drawText(safeText(right), { x: RIGHT - regular.widthOfTextAtSize(safeText(right), 8), y: PAGE.height - mm(11), size: 8, font: regular, color: WHITE })
  page.drawLine({ start: { x: LEFT, y: mm(7) }, end: { x: RIGHT, y: mm(7) }, thickness: 0.5, color: GRID })
  page.drawText('Generado por Asistente Parte Diario', { x: LEFT, y: mm(4), size: 6.5, font: regular, color: MUTED })
}

function drawCellText(page: PDFPage, value: unknown, x: number, top: number, width: number, height: number, font: PDFFont, size: number, color = TEXT, padding = 3, center = false) {
  const lines = wrapText(value, font, size, Math.max(2, width - padding * 2))
  const leading = size + 1.4
  const maxLines = Math.max(1, Math.floor((height - padding * 2) / leading))
  const visible = lines.slice(0, maxLines)
  if (lines.length > maxLines && visible.length) visible[visible.length - 1] = `${visible.at(-1)?.slice(0, Math.max(0, visible.at(-1)!.length - 2))}..`
  const start = top - padding - size
  visible.forEach((line, index) => {
    const lineWidth = font.widthOfTextAtSize(line, size)
    page.drawText(line, { x: center ? x + Math.max(padding, (width - lineWidth) / 2) : x + padding, y: start - index * leading, size, font, color })
  })
}

function drawGridRow(page: PDFPage, values: unknown[], widths: number[], x: number, top: number, height: number, font: PDFFont, size: number, fill: ReturnType<typeof rgb>, options: { color?: ReturnType<typeof rgb>; bold?: boolean; center?: boolean[]; padding?: number; highlight?: number[] } = {}) {
  const color = options.color ?? TEXT
  const face = options.bold ? font : font
  page.drawRectangle({ x, y: top - height, width: widths.reduce((a, b) => a + b, 0), height, color: fill, borderColor: GRID, borderWidth: 0.35 })
  let at = x
  values.forEach((value, index) => {
    if (options.highlight?.includes(index)) page.drawRectangle({ x: at, y: top - height, width: widths[index], height, color: PALE })
    if (index > 0) page.drawLine({ start: { x: at, y: top }, end: { x: at, y: top - height }, thickness: 0.35, color: GRID })
    drawCellText(page, value, at, top, widths[index], height, face, size, color, options.padding ?? 3, Boolean(options.center?.[index]))
    at += widths[index]
  })
  return top - height
}

function drawTaskBand(page: PDFPage, task: Row, index: number, width: number, top: number, regular: PDFFont, bold: PDFFont) {
  const crop = task.crop || task.catalog_snapshot?.lot?.crop || task.lots?.crop || '-'
  const farm = task.lots?.farms?.name || task.catalog_snapshot?.farm?.name || task.catalog_snapshot?.lot?.farm_name || '-'
  const lot = task.lots?.lot_code || task.lot_id || '-'
  const operation = task.operations?.name || task.operation_code || '-'
  const quantity = `${task.quantity ?? '-'} ${task.work_cycles?.unit || task.operations?.unit || ''}`.trim()
  const target = task.work_cycles?.target_available === false ? 'Sin dato' : task.work_cycles?.target_quantity ?? 'Sin dato'
  const selective = Number(task.selective_area ?? 0) > 0 ? ` | Manchoneo/selectivo ${Number(task.selective_area).toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} Ha` : ''
  const title = `T${index + 1} | ${task.operation_code || ''} - ${operation} | ${farm} / lote ${lot} | ${quantity}${selective} | Ciclo ${task.work_cycles?.cycle_no ?? '-'} | Objetivo ${target}`
  const widths = [mm(9), mm(18), mm(15), mm(30), width - mm(72)]
  const height = Math.max(mm(7), wrapText(title, bold, 7.8, widths[4] - 8).length * 9 + 5)
  const labels = ['OS', safeText(task.report_service_order ?? ''), 'CULTIVO', crop, title]
  let x = LEFT
  widths.forEach((cellWidth, cell) => {
    const bg = cell === 0 || cell === 2 ? PALE : cell === 4 ? GREEN : WHITE
    const fg = cell === 4 ? WHITE : TEXT
    page.drawRectangle({ x, y: top - height, width: cellWidth, height, color: bg, borderColor: GRID, borderWidth: 0.35 })
    drawCellText(page, labels[cell], x, top, cellWidth, height, cell === 0 || cell === 2 || cell === 4 ? bold : regular, cell === 4 ? 7.6 : 6.7, fg, 3, false)
    x += cellWidth
  })
  return top - height
}

function drawStaffHeading(page: PDFPage, x: number, top: number, widths: number[], bold: PDFFont) {
  const total = widths.reduce((a, b) => a + b, 0)
  const groupHeight = 17
  const headHeight = 21
  page.drawRectangle({ x, y: top - groupHeight, width: total, height: groupHeight, color: GREEN, borderColor: GRID, borderWidth: 0.35 })
  const personalWidth = widths.slice(0, 5).reduce((a, b) => a + b, 0)
  page.drawText('PERSONAL', { x: x + 3, y: top - groupHeight + 4, size: 6.7, font: bold, color: WHITE })
  page.drawText('VEHICULO / MAQUINA', { x: x + personalWidth + 3, y: top - groupHeight + 4, size: 6.7, font: bold, color: WHITE })
  const headings = ['Legajo', 'Apellido y nombre', 'Hs persona', 'Cant. tarea', 'U.M.', 'ID vehiculo', 'Marca', 'U.M. veh.', 'H/Km inicio', 'H/Km fin', 'Dif.']
  return drawGridRow(page, headings, widths, x, top - groupHeight, headHeight, bold, 6.2, rgb(0.443, 0.506, 0.416), { color: WHITE, padding: 2 })
}

function usesPersonHours(unit: string) {
  return !['JN', 'JORNAL', 'JORNALES', 'HS', 'H', 'HR', 'HRS', 'HORA', 'HORAS'].includes(unit.trim().toUpperCase().replaceAll('.', ''))
}

function vehicleUnit(machine: Row | undefined) {
  const direct = machine?.unit || machine?.unit_description
  if (direct) return String(direct).toUpperCase()
  const group = String(machine?.operational_group || '').toUpperCase()
  return ['CAMIONETA', 'CAMION', 'UTILITARIO', 'VEHICULO'].some((word) => group.includes(word)) ? 'KM' : 'HS'
}

function drawNotes(page: PDFPage, notes: string, y: number, regular: PDFFont, bold: PDFFont, size: number) {
  const lines = wrapText(notes, regular, size, RIGHT - LEFT - 8)
  const height = Math.max(18, lines.length * (size + 2) + 6)
  page.drawRectangle({ x: LEFT, y: y - height, width: RIGHT - LEFT, height, color: WHITE, borderColor: GRID, borderWidth: 0.35 })
  page.drawRectangle({ x: LEFT, y: y - height, width: mm(27), height, color: PALE, borderColor: GRID, borderWidth: 0.35 })
  drawCellText(page, 'Observaciones', LEFT, y, mm(27), height, bold, 6.8, TEXT, 4)
  drawCellText(page, notes, LEFT + mm(27), y, RIGHT - LEFT - mm(27), height, regular, size, TEXT, 4)
  return y - height
}

export async function buildDailyReportPdf(report: Row, exchangeJson: string) {
  if (!['Revisado', 'Enviado'].includes(report.document_status)) throw new Error('El PDF solo se genera para un parte revisado o enviado.')
  const doc = await PDFDocument.create()
  const regular = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  let pageNo = 0
  let page!: PDFPage
  let y = 0
  const newPage = () => {
    page = doc.addPage([PAGE.width, PAGE.height])
    pageNo += 1
    drawHeader(page, report, pageNo, regular, bold)
    y = PAGE.height - mm(18)
  }
  newPage()

  const tasks: Row[] = report.report_tasks ?? []
  const fronts = [...new Set(tasks.map((task) => task.fronts?.name).filter(Boolean))]
  const locations = [...new Set(tasks.map((task) => {
    const farm = task.lots?.farms?.name || task.catalog_snapshot?.farm?.name || '-'
    const lot = task.lots?.lot_code || task.lot_id || '-'
    return `${farm} ${lot}`
  }))]
  const meta = ['Frente', fronts.join(', ') || 'Manual', 'Ubicaciones', locations.join('; ')]
  const metaWidths = [mm(20), mm(102), mm(24), RIGHT - LEFT - mm(146)]
  const metaHeight = Math.max(mm(8), ...meta.map((value, index) => wrapText(value, regular, 7.5, metaWidths[index] - 6).length * 9 + 6))
  y = drawGridRow(page, meta, metaWidths, LEFT, y, metaHeight, regular, 7.5, WHITE, { padding: 3, highlight: [0, 2] })
  y -= mm(2.5)

  const staffWidths = [18, 62, 18, 22, 13, 24, 45, 18, 24, 24, 14].map(mm)
  const tableWidth = staffWidths.reduce((a, b) => a + b, 0)
  const inputWidths = [104, 20, 38, 32, 24, 30, 22].map(mm)

  for (const [index, task] of tasks.entries()) {
    const bandHeight = mm(8)
    if (y - bandHeight - 38 < BOTTOM) newPage()
    task.report_service_order = report.service_order || ''
    y = drawTaskBand(page, task, index, tableWidth, y, regular, bold)
    const context = task.cost_center_context || {}
    const chosen = context.selected || {}
    const suggested = context.suggested || {}
    const centerValues = ['Centro de costo', `${chosen.id || '-'} ${chosen.name || ''}`.trim(), 'Sugerido', `${suggested.id || '-'} ${suggested.name || ''}`.trim()]
    y = drawGridRow(page, centerValues, [mm(33), mm(103), mm(21), tableWidth - mm(157)], LEFT, y, 19, regular, 6.8, WHITE, { padding: 3, highlight: [0, 2] })

    const staff = task.allocations ?? []
    const taskUnit = task.work_cycles?.unit || task.operations?.unit || ''
    const staffHeaderHeight = 38
    if (y - staffHeaderHeight < BOTTOM) newPage()
    y = drawStaffHeading(page, LEFT, y, staffWidths, bold)
    for (let rowIndex = 0; rowIndex < staff.length; rowIndex += 1) {
      const allocation = staff[rowIndex]
      const machine = allocation.machines || {}
      const start = allocation.machine_start_time
      const end = allocation.machine_end_time
      const difference = start != null && end != null ? Number(end) - Number(start) : '-'
      const person = allocation.personnel?.full_name || allocation.personnel_code || '-'
      const replacement = allocation.replacement_code ? `${person} (Reemplazo: ${allocation.replacement_code})` : person
      const values = [
        allocation.personnel_code || '-', replacement,
        usesPersonHours(taskUnit) ? allocation.person_hours ?? '-' : '-',
        allocation.quantity ?? 0, taskUnit,
        allocation.machine_code || '-', [machine.brand, machine.model].filter(Boolean).join(' ') || '-',
        allocation.machine_code ? vehicleUnit(machine) : '-', start ?? '-', end ?? '-', difference,
      ]
      const lineCounts = values.map((value, cell) => wrapText(value, regular, 6.5, staffWidths[cell] - 5).length)
      const rowHeight = Math.max(17, Math.min(36, Math.max(...lineCounts) * 8 + 5))
      if (y - rowHeight < BOTTOM) { newPage(); y = drawTaskBand(page, task, index, tableWidth, y, regular, bold); y = drawStaffHeading(page, LEFT, y, staffWidths, bold) }
      y = drawGridRow(page, values, staffWidths, LEFT, y, rowHeight, regular, 6.5, rowIndex % 2 ? PALE_ALT : WHITE, { center: [false, false, true, true, true, true, false, true, true, true, true], padding: 2.5 })
    }

    const inputs = task.part_inputs ?? []
    if (inputs.length) {
      y -= 3
      const title = `Insumos de T${index + 1}`
      if (y - 20 < BOTTOM) newPage()
      y = drawGridRow(page, [title], [Math.min(mm(170), tableWidth)], LEFT, y, 16, bold, 7.2, PALE, { padding: 4 })
      const headers = ['Producto', 'Dosis teorica', 'Base de dosis', 'Base / cantidad', 'Consumo', 'U.M.', 'Dosis real']
      const inputWidthScale = tableWidth / inputWidths.reduce((a, b) => a + b, 0)
      const widths = inputWidths.map((width) => width * inputWidthScale)
      y = drawGridRow(page, headers, widths, LEFT, y, 19, bold, 6.4, rgb(0.443, 0.506, 0.416), { color: WHITE, padding: 2 })
      for (const [rowIndex, input] of inputs.entries()) {
        const values = [input.inputs?.description || input.input_code, input.dose ?? 0, doseBasisLabel(input.dose_basis || ''), input.dose_basis_quantity ?? '-', input.quantity ?? 0, input.unit || '-', input.actual_dose == null ? '-' : Number(input.actual_dose).toLocaleString('es-AR', { maximumFractionDigits: 3 })]
        const rowHeight = Math.max(17, Math.min(34, Math.max(...values.map((value, cell) => wrapText(value, regular, 6.5, widths[cell] - 5).length)) * 8 + 5))
        if (y - rowHeight < BOTTOM) {
          newPage()
          y = drawGridRow(page, [title], [Math.min(mm(170), tableWidth)], LEFT, y, 16, bold, 7.2, PALE, { padding: 4 })
          y = drawGridRow(page, headers, widths, LEFT, y, 19, bold, 6.4, rgb(0.443, 0.506, 0.416), { color: WHITE, padding: 2 })
        }
        y = drawGridRow(page, values, widths, LEFT, y, rowHeight, regular, 6.5, rowIndex % 2 ? PALE_ALT : WHITE, { center: [false, true, false, true, true, true, true], padding: 2.5 })
      }
    }
    const notes = String(task.notes || '').trim()
    if (notes) {
      y -= 2
      const lines = wrapText(notes, regular, 7, RIGHT - LEFT - mm(27) - 8)
      const noteHeight = Math.max(18, lines.length * 9 + 6)
      if (y - noteHeight < BOTTOM) newPage()
      y = drawNotes(page, notes, y, regular, bold, 7)
    }
    y -= mm(2.3)
  }

  const signatureHeight = mm(9)
  if (y - signatureHeight < BOTTOM) newPage()
  const labels = ['Observaciones', '', 'Firma responsable', '']
  drawGridRow(page, labels, [mm(24), mm(141), mm(30), RIGHT - LEFT - mm(195)], LEFT, y, signatureHeight, regular, 7.2, WHITE, { padding: 3 })
  page.drawLine({ start: { x: LEFT + mm(25), y: y - signatureHeight + 2 }, end: { x: LEFT + mm(163), y: y - signatureHeight + 2 }, thickness: 0.4, color: GRID })
  page.drawLine({ start: { x: LEFT + mm(196), y: y - signatureHeight + 2 }, end: { x: RIGHT, y: y - signatureHeight + 2 }, thickness: 0.4, color: GRID })

  await doc.attach(new TextEncoder().encode(exchangeJson), 'parte_diario_v1.json', { mimeType: 'application/json', description: 'Datos estructurados del parte, esquema asistente-parte-diario v1' })
  const bytes = await doc.save()
  if (bytes.byteLength > 30 * 1024 * 1024) throw new Error('El PDF supera el limite de 30 MB.')
  return new File([bytes], `${report.report_code}.pdf`, { type: 'application/pdf' })
}
