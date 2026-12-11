import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inventoryTarget, defaultDoseBasis, doseBasisQuantity, inputSnapshot, cycleProjection, selectiveDoseWarning, validateSelectiveArea } from '../src/lib/parity.ts'

const lot = { gross_area: 100, net_area: 92, furrows: 200 }
test('each operation uses its configured inventory reference, without falling back to another area', () => {
  assert.equal(inventoryTarget(lot, { unit: 'Ha', source_data: { Unidad_avance: 'AREA N' } }), 92)
  assert.equal(inventoryTarget(lot, { unit: 'Ha', source_data: { Unidad_avance: 'AREA B' } }), 100)
  assert.equal(inventoryTarget(lot, { unit: 'sc', source_data: { Unidad_avance: 'SURCOS' } }), 200)
  assert.equal(inventoryTarget({ ...lot, net_area: null }, { unit: 'Ha', source_data: { Unidad_avance: 'AREA N' } }), null)
})
test('dose snapshots use declared quantity for equivalent units and convert kilograms to tonnes', () => {
  const line = { input_code: '1', unit: 'TN', dose: '2', quantity: '', dose_basis: 'AREA N' }
  const snapshot = inputSnapshot(line, lot, 10, 'Ha', 'Ha')
  assert.equal(snapshot.dose_basis_quantity, 10)
  assert.equal(snapshot.quantity, 0.02)
  assert.equal(snapshot.actual_dose, 2)
  const manual = inputSnapshot({ ...line, quantity: '0.2', quantity_manual: true }, lot, 10, 'Ha', 'Ha')
  assert.equal(manual.quantity, 0.2)
  assert.ok(Math.abs(manual.actual_dose! - 20) < 1e-10)
})
test('missing inventory keeps an unknown basis and a manually entered consumption', () => {
  const snapshot = inputSnapshot({ input_code: '1', unit: 'L', dose: '2', quantity: '8', quantity_manual: true, dose_basis: 'AREA N' }, { ...lot, net_area: null }, 10, 'Ha', 'Ha')
  assert.equal(snapshot.dose_basis_quantity, 10)
  assert.equal(snapshot.actual_dose, 0.8)
  assert.equal(snapshot.quantity, 8)
})
test('individual tasks use the declared amount as dose basis, not the sum of personnel allocations', () => {
  assert.equal(doseBasisQuantity('Hs', lot, 8, 'Hs'), 8)
  assert.equal(doseBasisQuantity('TN', lot, 8, 'Hs'), null)
  assert.equal(defaultDoseBasis(lot, { unit: 'Ha', source_data: { Unidad_avance: 'AREA B' } }, ['Ha']), 'AREA B')
})
test('dose contract uses task quantity for equivalent units, inventory for different units, and selective area when present', () => {
  const netAreaTask = inputSnapshot({ input_code: 'I', unit: 'L', dose: '2', quantity: '', dose_basis: 'AREA N' }, lot, 10, 'Ha', 'AREA N')
  assert.equal(netAreaTask.dose_basis_quantity, 10)
  assert.equal(netAreaTask.quantity, 20)
  const selective = inputSnapshot({ input_code: 'I', unit: 'L', dose: '2', quantity: '', dose_basis: 'AREA N' }, lot, 10, 'Ha', 'AREA N', 3)
  assert.equal(selective.dose_basis_quantity, 3)
  assert.equal(selective.quantity, 6)
  const actual = inputSnapshot({ input_code: 'I', unit: 'L', dose: '2', quantity: '7', quantity_manual: true, dose_basis: 'AREA N' }, lot, 10, 'Ha', 'AREA N', 3)
  assert.equal(actual.quantity, 7)
  assert.ok(Math.abs(actual.actual_dose! - 7 / 3) < 1e-10)
  assert.equal(doseBasisQuantity('SURCOS', lot, 25, 'Ha'), 200)
  assert.equal(doseBasisQuantity('SURCOS', lot, 25, 'SC'), 25)
  assert.equal(doseBasisQuantity('AREA N', lot, 8, 'Hs'), 92)
  assert.equal(doseBasisQuantity('AREA N', lot, 10, 'Ha', 0, 1), 92)
  assert.equal(doseBasisQuantity('AREA N', lot, 10, 'Ha', 3, 1), 92)
  assert.equal(validateSelectiveArea('3.1'), true)
  assert.equal(validateSelectiveArea('3.15'), false)
  assert.equal(validateSelectiveArea('-0.1'), false)
  assert.equal(selectiveDoseWarning(10.01, 10), false)
  assert.equal(selectiveDoseWarning(10.02, 10), true)
})
test('a completed pass starts its projection from zero while an excess still produces a warning', () => {
  const context = { open_cycle: { id: 'old', cycle_no: 1, unit: 'Ha', target_quantity: 92, target_available: true, allocation_mode: 'Total a repartir' }, accumulated: 95, target_quantity: 92, completed_open_cycle: true, next_cycle_no: 2 }
  assert.deepEqual(cycleProjection(context, 10), { accumulated: 0, target: 92, projected: 10, remaining: 82, percent: 10 / 92 * 100, exceeds: false })
  assert.equal(cycleProjection({ ...context, completed_open_cycle: false }, 10).exceeds, true)
  assert.equal(cycleProjection({ ...context, target_quantity: null, completed_open_cycle: false }, 10).percent, null)
})
