import { test, expect } from '@playwright/test'
import fs from 'node:fs/promises'
import { PDFDocument, PDFName } from 'pdf-lib'

const userId = '11111111-1111-4111-8111-111111111111'
const lot = { id: 'lot1', farm_id: 'farm1', lot_code: '0101', lot_name: 'SÁNCHEZ', crop: 'CAÑA', variety: '', net_area: 92, gross_area: 100, furrows: 200, selectable: true, agronomic_data_available: true, suggested_cost_center_id: 'center1' }
const operations = [
  { operation_code: '3410', name: 'PULVRIZ TERREST TOTAL(HA)', unit: 'Ha', unit_description: 'HECTAREAS', task_type: 'Mecanizada', machine_groups: ['FUMIGADORAS'], allows_inputs: true, source_data: { Unidad_avance: 'AREA N' } },
  { operation_code: '1512', name: 'RASTRAR RASTRA 32 DISCOS', unit: 'Ha', unit_description: 'HECTAREAS', task_type: 'Mecanizada', machine_groups: ['TRACTORES'], allows_inputs: false, source_data: { Unidad_avance: 'AREA B' } },
  { operation_code: '5000', name: 'TAREA POR HORAS', unit: 'Hs', unit_description: 'HORAS', task_type: 'Manual', machine_groups: [], allows_inputs: false, source_data: {} },
]
const people = [{ employee_code: '1', full_name: 'PERSONA UNO' }, { employee_code: '2', full_name: 'PERSONA DOS' }, { employee_code: '3', full_name: 'PERSONA TRES' }]
const machines = [{ machine_code: '10', operational_group: 'FUMIGADORAS', brand: 'Marca', model: 'Pulverizadora' }, { machine_code: '20', operational_group: 'TRACTORES', brand: 'Marca', model: 'Tractor' }]
const inputs = [{ input_code: 'input1', description: '2,4 D', unit: 'TN' }, { input_code: 'input2', description: 'ABAMECTINA', unit: 'L' }]
const members = ['3410', '1512'].flatMap((code) => people.slice(0, 2).map((person) => ({ front_id: 'front1', operation_code: code, personnel_code: person.employee_code, machine_code: code === '3410' ? '10' : '20', person_hours: 12 })))

async function setup(page) {
  const state = { payload: null, report: null, cycles: [], failures: [], contextOverrides: {} }
  page.on('pageerror', (error) => state.failures.push(error.message))
  await page.addInitScript(({ userId }) => {
    const payload = btoa(JSON.stringify({ sub: userId, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 86400 }))
    localStorage.setItem('sb-dfwslamasfoscxlyzryr-auth-token', JSON.stringify({ access_token: `e30.${payload}.signature`, refresh_token: 'fixture', expires_at: Math.floor(Date.now() / 1000) + 86400, expires_in: 86400, token_type: 'bearer', user: { id: userId, email: 'fixture@example.invalid' } }))
  }, { userId })
  await page.route('**/auth/v1/**', (route) => route.fulfill({ json: { id: userId, email: 'fixture@example.invalid' } }))
  await page.route('**/rest/v1/**', async (route) => {
    const url = new URL(route.request().url())
    const table = url.pathname.split('/').at(-1)
    const body = route.request().postDataJSON()
    let data
    if (url.pathname.includes('/rpc/')) {
      if (table === 'get_work_cycle_context') data = { open_cycle: body.p_operation_code === '3410' ? { id: 'previous', cycle_no: 1, unit: 'Ha', target_quantity: 92, target_available: true, allocation_mode: 'Total a repartir' } : null, accumulated: body.p_operation_code === '3410' ? 92 : 0, completed_open_cycle: body.p_operation_code === '3410', next_cycle_no: body.p_operation_code === '3410' ? 2 : 1, target_quantity: body.p_operation_code === '3410' ? 92 : body.p_operation_code === '1512' ? 100 : null }
      else if (table === 'get_machine_meter_values') data = [{ machine_code: '10', last_meter: 120 }, { machine_code: '20', last_meter: 450 }]
      else if (table === 'get_work_cycle_totals') data = state.cycles
      else if (table === 'create_daily_report') {
        state.payload = body
        state.report = { id: 'report1', report_code: 'pd-parity-000001', report_date: body.p_report_date, document_status: 'Borrador', created_by: userId, pdf_version: 1, report_tasks: body.p_tasks.map((task, index) => ({ ...task, id: `task${index}`, line_no: index + 1, work_cycle_id: `cycle${index}`, lots: lot, operations: operations.find((operation) => operation.operation_code === task.operation_code), work_cycles: { cycle_no: task.start_new_cycle ? 2 : 1, unit: task.unit, target_quantity: task.target_quantity, target_available: task.target_available, allocation_mode: task.allocation_mode, status: 'Abierto' }, allocations: task.allocations.map((row) => ({ ...row, id: row.personnel_code, personnel: people.find((person) => person.employee_code === row.personnel_code) })), part_inputs: task.inputs.map((row) => { const unit = row.dose_basis === 'AREA B' || row.dose_basis === 'AREA N' ? 'HA' : row.dose_basis === 'SURCOS' ? 'SC' : row.dose_basis; const basis = ['AREA B', 'AREA N'].includes(row.dose_basis) && task.selective_area > 0 ? task.selective_area : unit.toUpperCase() === task.unit.toUpperCase() ? task.declared_quantity : row.dose_basis === 'AREA B' ? lot.gross_area : row.dose_basis === 'AREA N' ? lot.net_area : row.dose_basis === 'SURCOS' ? lot.furrows : null; return { ...row, dose_basis_quantity: basis, actual_dose: basis > 0 ? Number(row.quantity) * (row.unit === 'TN' ? 1000 : 1) / basis : null, id: row.input_code, inputs: inputs.find((input) => input.input_code === row.input_code) } }) })) }
        state.cycles = state.report.report_tasks.map((task) => ({ cycle_id: task.work_cycle_id, accumulated: task.quantity }))
        data = [{ report_id: 'report1', report_code: state.report.report_code, report_sequence: 1, replayed: false }]
      } else if (table === 'review_daily_report') { state.report.document_status = 'Revisado'; data = 1 }
      else if (table === 'close_work_cycle') { state.report.report_tasks.forEach((task) => { if (task.work_cycle_id === body.p_cycle_id) task.work_cycles.status = 'Cerrado' }); data = null }
      else throw new Error(`Unhandled RPC ${table}`)
    } else {
      const catalog = { farms: [{ id: 'farm1', name: 'LOS RALOS' }], lots: [lot], operations, personnel: people, machines, inputs, fronts: [{ id: 'front1', name: 'pulverización', created_by: userId, active: true }, { id: 'manual1', name: 'Carga manual', created_by: userId, active: true }], cost_centers: [{ cost_center_id: 'center1', name: 'CAÑA' }], operation_groups: [{ group_code: 'group1', name: 'TAREAS' }], cost_center_operation_groups: [{ cost_center_id: 'center1', group_code: 'group1' }], operation_group_operations: operations.map((operation) => ({ group_code: 'group1', operation_code: operation.operation_code })), operation_inputs: [], user_preferences: [], profiles: { role: 'administrador' }, daily_reports: state.report ? [state.report] : [] }
      data = table === 'front_task_members' ? members.filter((row) => !url.searchParams.has('operation_code') || row.operation_code === url.searchParams.get('operation_code').slice(3)) : catalog[table]
      if (data === undefined) throw new Error(`Unhandled table ${table}`)
    }
    if (table === 'get_work_cycle_context') data = { ...data, ...state.contextOverrides[body.p_operation_code] }
    await route.fulfill({ json: data, headers: { 'access-control-allow-origin': '*' } })
  })
  await page.goto('/')
  await page.getByRole('tab', { name: 'Nuevo parte', exact: true }).click()
  await page.getByRole('combobox', { name: 'Finca', exact: true }).selectOption('farm1')
  await page.getByRole('combobox', { name: 'Lote', exact: true }).selectOption('lot1')
  await page.getByRole('button', { name: 'Continuar a tarea', exact: true }).click()
  return state
}

test('reference sequence: dose basis, task queue, redistribution, add/remove staff, review, JSON and PDF', async ({ page }, testInfo) => {
  const state = await setup(page)
  await page.getByRole('combobox', { name: 'Frente', exact: true }).selectOption('front1')
  await expect(page.getByText('La pasada 1 ya alcanzó', { exact: false })).toBeVisible()
  await page.getByLabel('Cantidad realizada en este parte (Ha)', { exact: true }).fill('10')
  await page.getByLabel('Manchoneo/selectivo (Ha)', { exact: false }).fill('3')
  await page.getByRole('button', { name: '2,4 D', exact: true }).click()
  await expect(page.getByRole('combobox', { name: 'Calcular dosis por', exact: true })).toHaveValue('AREA N')
  await page.getByLabel('Dosis teórica', { exact: true }).fill('2')
  await expect(page.getByLabel('Cantidad (TN)', { exact: true })).toHaveValue('0.006')
  await page.getByLabel('Cantidad (TN)', { exact: true }).fill('0.2')
  await expect(page.locator('.dose-result b')).toHaveText('66.667')
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.screenshot({ path: testInfo.outputPath('step2-dose.png'), fullPage: true })
  await page.getByRole('button', { name: 'Continuar a personal y vehículos' }).click()
  await expect(page.getByLabel('Medidor inicial de PERSONA UNO')).toHaveValue('120')
  await page.getByLabel('Medidor final de PERSONA UNO').fill('130')
  await page.getByLabel('Medidor final de PERSONA DOS').fill('130')
  await page.getByLabel('Cantidad de tarea de PERSONA UNO').fill('3')
  await page.getByRole('button', { name: 'Confirmar tarea', exact: true }).click()
  await expect(page.getByText('La distribución no coincide', { exact: false })).toBeVisible()
  await page.getByRole('button', { name: 'Redistribuir saldo', exact: true }).click()
  await expect(page.getByLabel('Cantidad de tarea de PERSONA DOS')).toHaveValue('7')
  await expect(page.locator('.staff-actions button')).toHaveText(['Redistribuir saldo', 'Quitar seleccionados', 'Reemplazar seleccionado', 'Agregar persona y vehículo', 'Aplicar 12 h a todos', 'Confirmar tarea'])
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.screenshot({ path: testInfo.outputPath('step3-staff.png'), fullPage: true })
  await page.getByRole('button', { name: 'Confirmar tarea', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Paso 2 · Tarea', exact: true })).toBeVisible()
  await page.getByLabel('Cantidad realizada en este parte (Ha)').fill('20')
  await page.getByRole('button', { name: 'Continuar a personal y vehículos' }).click()
  await page.getByLabel('Medidor final de PERSONA UNO').fill('460')
  await page.getByLabel('Medidor final de PERSONA DOS').fill('460')
  await page.getByLabel('Seleccionar PERSONA UNO', { exact: true }).check()
  await page.getByRole('button', { name: 'Quitar seleccionados', exact: true }).click()
  await expect(page.getByLabel('Cantidad de tarea de PERSONA DOS')).toHaveValue('20')
  await page.getByRole('button', { name: 'Agregar persona y vehículo', exact: true }).click()
  await page.getByRole('combobox', { name: 'Personal', exact: true }).fill('TRES')
  await page.getByRole('option', { name: 'PERSONA TRES — 3' }).click()
  await page.getByRole('combobox', { name: 'Vehículo / máquina', exact: true }).selectOption('20')
  await page.getByRole('button', { name: 'Agregar al parte' }).click()
  await page.getByLabel('Medidor final de PERSONA TRES').fill('460')
  await expect(page.getByLabel('Cantidad de tarea de PERSONA DOS')).toHaveValue('10')
  await page.getByRole('button', { name: 'Confirmar tarea', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Paso 4 · Revisar y guardar' })).toBeVisible()
  await expect(page.locator('.review-actions button')).toHaveText(['Guardar parte completo', 'Quitar tarea seleccionada', 'Descartar borrador'])
  await expect(page.getByRole('button', { name: 'Agregar otra tarea', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Guardar parte completo', exact: true }).click()
  await expect(page.getByRole('button', { name: 'pd-parity-000001', exact: true })).toBeVisible()
  expect(state.payload.p_tasks[0]).toMatchObject({ start_new_cycle: true, previous_cycle_id: 'previous', declared_quantity: 10, selective_area: 3, dose_contract_version: 2 })
  expect(state.payload.p_tasks[0].inputs[0]).toMatchObject({ dose_basis: 'AREA N', quantity: 0.2, dose_contract_version: 2 })
  expect(state.payload.p_tasks[0].inputs[0]).not.toHaveProperty('dose_basis_quantity')
  await page.getByRole('button', { name: 'pd-parity-000001', exact: true }).click()
  const jsonDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Exportar JSON', exact: true }).click()
  const json = JSON.parse(await fs.readFile(await (await jsonDownload).path(), 'utf8'))
  expect(json.tasks[0].inputs[0].dose_basis_quantity).toBe(3)
  page.on('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: 'Guardar revisión', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Descargar PDF con JSON adjunto' })).toBeEnabled()
  const pdfDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Descargar PDF con JSON adjunto' }).click()
  const pdfPath = await (await pdfDownload).path()
  await fs.copyFile(pdfPath, testInfo.outputPath('report-preview.pdf'))
  const pdf = await PDFDocument.load(await fs.readFile(pdfPath))
  expect(pdf.getPageCount()).toBeGreaterThan(0)
  expect(pdf.catalog.get(PDFName.of('Names'))).toBeDefined()
  expect(state.failures).toEqual([])
})

test('manual hours task and mobile controls preserve the reference steps without duplicate notes', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const state = await setup(page)
  await page.getByRole('tab', { name: 'Carga manual', exact: true }).click()
  await page.getByRole('combobox', { name: 'Grupo de tarea', exact: true }).selectOption('group1')
  await page.getByRole('combobox', { name: 'Tarea', exact: true }).selectOption('5000')
  await page.getByLabel('Cantidad por persona (Hs)').fill('8')
  await expect(page.getByLabel('Observaciones', { exact: true })).toHaveCount(1)
  await page.getByRole('button', { name: 'Continuar a personal y vehículos' }).click()
  await page.getByRole('combobox', { name: 'Personas del parte', exact: true }).fill('UNO')
  await page.getByRole('option', { name: 'PERSONA UNO — 1' }).click()
  await page.getByRole('combobox', { name: 'Personas del parte', exact: true }).fill('DOS')
  await page.getByRole('option', { name: 'PERSONA DOS — 2' }).click()
  await expect(page.getByRole('columnheader', { name: 'Horas persona' })).toHaveCount(0)
  await expect(page.getByLabel('Cantidad de tarea de PERSONA UNO')).toHaveValue('8')
  const dimensions = await page.evaluate(() => ({ document: document.documentElement.scrollWidth, viewport: innerWidth }))
  expect(dimensions.document).toBeLessThanOrEqual(dimensions.viewport)
  await page.getByRole('combobox', { name: 'Personas del parte', exact: true }).press('Escape')
  const navigation = await page.locator('.sidebar nav .nav-link, .sidebar-footer > .config-link').evaluateAll((buttons) => buttons.map((button) => { const rect = button.getBoundingClientRect(); return { left: rect.left, right: rect.right } }))
  for (let index = 1; index < navigation.length; index++) expect(navigation[index].left).toBeGreaterThanOrEqual(navigation[index - 1].right - 1)
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.screenshot({ path: testInfo.outputPath('mobile-staff.png'), fullPage: true })
  expect(state.failures).toEqual([])
})

test('an existing partial cycle projects the accumulated total and permits an acknowledged excess', async ({ page }) => {
  const state = await setup(page)
  state.contextOverrides['3410'] = { accumulated: 30, completed_open_cycle: false }
  await page.getByRole('combobox', { name: 'Frente', exact: true }).selectOption('front1')
  await page.getByLabel('Cantidad realizada en este parte (Ha)').fill('10')
  await expect(page.locator('.lot-progress-metrics > div').nth(2)).toContainText('40.0 Ha')
  await page.getByLabel('Cantidad realizada en este parte (Ha)').fill('93')
  await expect(page.getByText('Podés guardar igualmente.', { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Continuar a personal y vehículos' })).toBeEnabled()
})
