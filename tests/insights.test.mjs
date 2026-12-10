import assert from 'node:assert/strict'
import test from 'node:test'
import {
  cafeTableLabel, cafeTabTotal, isToday, saleOfTab, sessionPayments, sessionTabTotal,
  shiftAccounts, summarize, topProducts, withinLastDays,
} from '../src/insights.ts'

const at = (time) => `2026-12-10T${time}`

const rows = [
  { entity: 'sessions', row: { id: 13, device_id: 1, device_name_snapshot: 'جهاز 1', status: 'ended', started_at: at('07:21:29'), ended_at: at('07:21:57'), charge: 0.39, shift_id: 2 } },
  { entity: 'sessions', row: { id: 14, device_id: 1, device_name_snapshot: 'جهاز 1', status: 'ended', started_at: at('07:49:55'), ended_at: at('07:51:04'), charge: 0.96, shift_id: 2 } },
  { entity: 'sessions', row: { id: 15, device_id: 1, device_name_snapshot: 'جهاز 1', status: 'ended', started_at: at('08:20:10'), ended_at: at('08:20:31'), charge: 0.29, shift_id: 2 } },
  { entity: 'sessions', row: { id: 16, device_id: 1, device_name_snapshot: 'جهاز 1', status: 'ended', started_at: at('08:23:00'), ended_at: at('08:23:48'), charge: 0.67, shift_id: 2 } },
  { entity: 'sessions', row: { id: 17, device_id: 1, device_name_snapshot: 'جهاز 1', status: 'ended', started_at: at('20:28:23'), ended_at: at('20:29:00'), charge: 0.51, shift_id: 2 } },
  { entity: 'sessions', row: { id: 18, device_id: 2, device_name_snapshot: 'جهاز 2', status: 'running', started_at: at('21:00:00'), hourly_rate: 40, shift_id: 2 } },
  { entity: 'sales', row: { id: 3, created_at: at('08:23:40'), total: 0.08, paid_amount: 0.08, source: 'cafe', table_id: 5, shift_id: null } },
  { entity: 'sales', row: { id: 4, created_at: at('20:08:13'), total: 0.01, paid_amount: 0.01, source: 'cafe', table_id: 1, shift_id: null } },
  { entity: 'cash_movements', row: { id: 13, shift_id: 2, kind: 'session', amount: 0.39, created_at: at('07:21:57'), session_id: 13 } },
  { entity: 'cash_movements', row: { id: 14, shift_id: 2, kind: 'session', amount: 0.96, created_at: at('07:51:04'), session_id: 14 } },
  { entity: 'cash_movements', row: { id: 15, shift_id: 2, kind: 'session', amount: 0.29, created_at: at('08:20:31'), session_id: 15 } },
  { entity: 'cash_movements', row: { id: 16, shift_id: 2, kind: 'sale', amount: 0.08, created_at: at('08:23:40'), sale_id: 3 } },
  { entity: 'cash_movements', row: { id: 17, shift_id: 2, kind: 'session', amount: 0.67, created_at: at('08:23:48'), session_id: 16 } },
  { entity: 'cash_movements', row: { id: 18, shift_id: 2, kind: 'sale', amount: 0.01, created_at: at('20:08:13'), sale_id: 4 } },
  { entity: 'cash_movements', row: { id: 19, shift_id: 2, kind: 'session', amount: 0.51, created_at: at('20:29:00'), session_id: 17 } },
  { entity: 'cash_movements', row: { id: 20, shift_id: 2, kind: 'out', amount: 3, created_at: at('21:05:00'), reason: 'بوفيه' } },
  { entity: 'session_deposits', row: { id: 7, session_id: 18, amount: 5, created_at: at('21:10:00') } },
  { entity: 'table_tabs', row: { id: 2, table_id: 5, opened_at: at('08:23:30'), closed_at: at('08:23:40'), status: 'closed', sale_id: 3 } },
  { entity: 'table_tabs', row: { id: 3, table_id: 1, opened_at: at('20:07:48'), closed_at: at('20:08:13'), status: 'closed', sale_id: 4 } },
  { entity: 'table_tabs', row: { id: 10, table_id: 3, opened_at: at('21:00:00'), closed_at: null, status: 'open', sale_id: null } },
  { entity: 'table_tab_items', row: { id: 12, tab_id: 10, product_name: 'بيبسي', quantity: 2, unit_price: 10, line_total: 20 } },
  { entity: 'table_tab_items', row: { id: 13, tab_id: 10, product_name: 'شيبسي', quantity: 1, unit_price: 5, line_total: 5 } },
  { entity: 'device_tabs', row: { id: 13, device_id: 1, session_id: 13, status: 'closed', opened_at: at('07:21:29') } },
  { entity: 'device_tab_items', row: { id: 30, tab_id: 13, product_name: 'بيبسي', quantity: 3, unit_price: 5, line_total: 15 } },
]

test('summarizes hall, cafe, collected cash, and expenses for one scope', () => {
  const today = summarize(rows, (value) => isToday(value, new Date('2026-12-10T23:00:00')))
  assert.equal(today.hallValue, 2.82)
  assert.equal(today.hallCollected, 7.82)
  assert.equal(today.cafeValue, 0.09)
  assert.equal(today.cafeCollected, 0.09)
  assert.equal(today.collected, 7.91)
  assert.equal(today.expenses, 3)
  assert.equal(today.net, 4.91)
  assert.equal(today.sessionsOpen, 1)
  assert.equal(today.sessionsEnded, 5)
  assert.equal(today.cafeOpen, 1)
  assert.equal(today.cafeClosed, 2)
  assert.equal(today.salesCount, 2)
})

test('groups cash movements and open sessions by shift', () => {
  const accounts = shiftAccounts(rows)
  assert.equal(accounts.length, 1)
  assert.deepEqual(accounts[0], {
    shiftId: '2', movements: 9, cashIn: 7.91, cashOut: 3, net: 4.91, openSessions: 1,
  })
})

test('computes open cafe tab totals and session account parts', () => {
  assert.equal(cafeTabTotal(rows, 10), 25)
  assert.equal(sessionTabTotal(rows, 13), 15)
  assert.equal(sessionPayments(rows, 18), 5)
  assert.equal(cafeTableLabel(rows[19].row), 'طاولة 3')
  assert.equal(saleOfTab(rows, rows[17].row)?.id, 3)
  assert.deepEqual(topProducts(rows), [['بيبسي', 5], ['شيبسي', 1]])
})

test('a seven day window includes the current day and drops older rows', () => {
  const within = withinLastDays(7, Date.parse('2026-12-10T23:00:00'))
  assert.equal(within(at('00:01:00')), true)
  assert.equal(within('2026-12-01T12:00:00'), false)
})
