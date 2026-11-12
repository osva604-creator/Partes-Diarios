import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inventoryTarget, defaultDoseBasis, doseBasisQuantity, inputSnapshot, cycleProjection } from '../src/lib/parity.ts'

const lot = { gross_area: 100, net_area: 92, furrows: 200 }
test('each operation uses its configured inventory reference, without falling back to another area', () => {
  assert.equal(inventoryTarget(lot, { unit: 'Ha', source_data: { Unidad_avance: 'AREA N' } }), 92)
  assert.equal(inventoryTarget(lot, { unit: 'Ha', source_data: { Unidad_avance: 'AREA B' } }), 100)
  assert.equal(inventoryTarget(lot, { unit: 'sc', source_data: { Unidad_avance: 'SURCOS' } }), 200)
  assert.equal(inventoryTarget({ ...lot, net_area: null }, { unit: 'Ha', source_data: { Unidad_avance: 'AREA N' } }), null)
})
test('dose snapshots preserve the selected basis and convert kilograms to tonnes', () => {
  const line = { input_code: '1', unit: 'TN', dose: '2', quantity: '', dose_basis: 'AREA N' }
  const snapshot = inputSnapshot(line, lot, 10, 'Ha', 'Ha')
  assert.equal(snapshot.dose_basis_quantity, 92)
  assert.equal(snapshot.quantity, 0.184)
  assert.equal(snapshot.actual_dose, 2)
  const manual = inputSnapshot({ ...line, quantity: '0.2', quantity_manual: true }, lot, 10, 'Ha', 'Ha')
  assert.equal(manual.quantity, 0.2)
  assert.ok(Math.abs(manual.actual_dose! - 200 / 92) < 1e-10)
})
test('missing inventory keeps an unknown basis and a manually entered consumption', () => {
  const snapshot = inputSnapshot({ input_code: '1', unit: 'L', dose: '2', quantity: '8', quantity_manual: true, dose_basis: 'AREA N' }, { ...lot, net_area: null }, 10, 'Ha', 'Ha')
  assert.equal(snapshot.dose_basis_quantity, null)
  assert.equal(snapshot.actual_dose, null)
  assert.equal(snapshot.quantity, 8)
})
test('individual tasks use the declared amount as dose basis, not the sum of personnel allocations', () => {
  assert.equal(doseBasisQuantity('Hs', lot, 8, 'Hs'), 8)
  assert.equal(doseBasisQuantity('TN', lot, 8, 'Hs'), null)
  assert.equal(defaultDoseBasis(lot, { unit: 'Ha', source_data: { Unidad_avance: 'AREA B' } }, ['Ha']), 'AREA B')
})
test('a completed pass starts its projection from zero while an excess still produces a warning', () => {
  const context = { open_cycle: { id: 'old', cycle_no: 1, unit: 'Ha', target_quantity: 92, target_available: true, allocation_mode: 'Total a repartir' }, accumulated: 95, target_quantity: 92, completed_open_cycle: true, next_cycle_no: 2 }
  assert.deepEqual(cycleProjection(context, 10), { accumulated: 0, target: 92, projected: 10, remaining: 82, percent: 10 / 92 * 100, exceeds: false })
  assert.equal(cycleProjection({ ...context, completed_open_cycle: false }, 10).exceeds, true)
  assert.equal(cycleProjection({ ...context, target_quantity: null, completed_open_cycle: false }, 10).percent, null)
})
