import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyPulledOperations, enqueueOperation, getLocalEvents, getMirrorRows, getQueuedOperations,
} from '../src/localDb.ts'
import {
  assignCloudSequence, createOperation, isSequenceConflict, offsetIso, pushableOperations, rowChange,
} from '../src/operationFactory.ts'
import {
  deviceTabItemSnapshot, deviceTabSnapshot, productQuantitySnapshot, sessionSnapshot,
} from '../src/snapshotFactory.ts'
import { SUPPORTED_ENTITIES, isSupportedEntity } from '../src/entities.ts'

test('accepts the cafe tables that the desktop already journals', () => {
  assert.equal(isSupportedEntity('table_tabs'), true)
  assert.equal(isSupportedEntity('table_tab_items'), true)
  assert.equal(isSupportedEntity('devices'), false)
  assert.equal(SUPPORTED_ENTITIES.size, 9)
})

test('stores pulled cafe tab operations in the mirror', async () => {
  await applyPulledOperations([{
    op_id: 'remote-cafe-tab',
    seq: 40,
    kind: 'cafe_tab_open',
    payload: {},
    status: 'applied',
    created_at: '2026-12-10T20:07:48+02:00',
    changes: [{
      position: 0,
      entity: 'table_tabs',
      entity_id: '3',
      action: 'insert',
      snapshot: {
        id: 3, table_id: 1, opened_at: '2026-12-10T20:07:48',
        closed_at: null, status: 'open', sale_id: null,
      },
    }],
  }], 'branch-cafe', 40)

  const rows = await getMirrorRows('table_tabs')
  assert.equal(rows.find((row) => row.entity_id === '3')?.seq, 40)
  assert.equal(rows.find((row) => row.entity_id === '3')?.row.table_id, 1)
})

test('creates an operation with an offset timestamp and a complete row-change envelope', () => {
  const operation = createOperation('session_open', { device_id: 7 }, [
    rowChange('sessions', {
      id: -10,
      device_id: 7,
      hourly_rate: 20,
      started_at: '2026-03-01T10:00:00+02:00',
      status: 'running',
    }, 'insert'),
  ])

  assert.match(operation.op_id, /^[0-9a-f-]{36}$/i)
  assert.equal(operation.seq, 0)
  assert.match(operation.created_at, /[+-]\d{2}:\d{2}$/)
  assert.deepEqual(operation.changes[0], {
    position: 0,
    entity: 'sessions',
    entity_id: '-10',
    action: 'insert',
    snapshot: {
      id: -10,
      device_id: 7,
      hourly_rate: 20,
      started_at: '2026-03-01T10:00:00+02:00',
      status: 'running',
    },
  })
  assert.match(offsetIso(new Date('2026-03-01T08:00:00.000Z')), /[+-]\d{2}:\d{2}$/)
})

test('numbers the cloud batch without changing operation identifiers', () => {
  const first = createOperation('order_add', {}, [])
  const second = createOperation('expense_add', {}, [], false, 'waiting')
  const numbered = assignCloudSequence([first, second], 55)

  assert.deepEqual(pushableOperations([first, second]).map((operation) => operation.op_id), [first.op_id])
  assert.deepEqual(numbered.map((operation) => operation.seq), [56, 57])
  assert.deepEqual(numbered.map((operation) => operation.op_id), [first.op_id, second.op_id])
  assert.equal('ready' in numbered[1], false)
  assert.equal(isSequenceConflict('duplicate key violates unique seq constraint'), true)
  assert.equal(isSequenceConflict('network timeout'), false)
})

test('writes the desktop schema keys for sessions, device tabs, items, and product updates', () => {
  const session = sessionSnapshot({
    id: -1,
    device_id: 3,
    device_name_snapshot: 'جهاز اختبار',
    hourly_rate: 20,
    started_at: '2026-03-01T10:00:00+02:00',
    customer_name: '',
  })
  const tab = deviceTabSnapshot({
    id: -2,
    device_id: 3,
    session_id: -1,
    device_name_snapshot: 'جهاز اختبار',
    opened_at: '2026-03-01T10:00:00+02:00',
  })
  const item = deviceTabItemSnapshot({
    id: -3,
    tab_id: -2,
    product_id: 4,
    product_name: 'منتج',
    quantity: 2,
    unit_price: 10,
    cost_price: 5,
  })

  assert.deepEqual(Object.keys(session).sort(), [
    'accumulated_seconds', 'booking_type', 'charge', 'collected', 'customer_name',
    'device_id', 'device_name_snapshot', 'duration_seconds', 'ended_at',
    'fixed_charge', 'hourly_rate', 'id', 'included_in_sale_id', 'resumed_at',
    'shift_id', 'started_at', 'status',
  ].sort())
  assert.deepEqual(Object.keys(tab).sort(), [
    'closed_at', 'device_id', 'device_name_snapshot', 'id', 'opened_at',
    'sale_id', 'session_id', 'status',
  ].sort())
  assert.deepEqual(Object.keys(item).sort(), [
    'cost_price', 'id', 'line_total', 'product_id', 'product_name',
    'quantity', 'tab_id', 'unit_price',
  ].sort())
  assert.equal(item.line_total, 20)
  assert.deepEqual(productQuantitySnapshot({ id: 5, name: 'منتج', quantity: 8, category: 'مشروب' }, 6), {
    id: 5, name: 'منتج', quantity: 6, category: 'مشروب',
  })
})

test('saves mirror and outbox atomically, and pull updates mirror without adding outbox rows', async () => {
  const localOperation = createOperation('session_open', { device_id: 4 }, [
    rowChange('sessions', { id: -20, device_id: 4, status: 'running' }, 'insert'),
  ])
  await enqueueOperation(localOperation)

  let rows = await getMirrorRows('sessions')
  assert.equal(rows.some((row) => row.entity_id === '-20'), true)
  assert.equal((await getQueuedOperations()).some((operation) => operation.op_id === localOperation.op_id), true)

  await applyPulledOperations([{
    op_id: 'remote-session',
    seq: 12,
    kind: 'session_open',
    payload: {},
    status: 'applied',
    created_at: '2026-03-01T12:00:00+02:00',
    changes: [{
      position: 0,
      entity: 'sessions',
      entity_id: '101',
      action: 'insert',
      snapshot: { id: 101, device_id: 4, status: 'running' },
    }],
  }], 'branch-test', 12)

  rows = await getMirrorRows('sessions')
  assert.equal(rows.find((row) => row.entity_id === '101')?.seq, 12)
  assert.equal((await getQueuedOperations()).some((operation) => operation.op_id === localOperation.op_id), true)
  assert.equal((await getLocalEvents()).length, 1)
})
