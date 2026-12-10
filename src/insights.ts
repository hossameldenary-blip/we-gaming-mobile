export type SourceRow = { entity: string; row: Record<string, unknown> }

export function asNumber(value: unknown, fallback = 0): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

export function roundMoney(value: number): number {
  return Math.round(value * 100) / 100
}

export function rowsOf(rows: SourceRow[], entity: string): Record<string, unknown>[] {
  return rows.filter((item) => item.entity === entity).map((item) => item.row)
}

export function isToday(value: unknown, now = new Date()): boolean {
  if (typeof value !== 'string') return false
  const candidate = new Date(value)
  return !Number.isNaN(candidate.getTime())
    && candidate.getFullYear() === now.getFullYear()
    && candidate.getMonth() === now.getMonth()
    && candidate.getDate() === now.getDate()
}

export function withinLastDays(days: number, now = Date.now()): (value: unknown) => boolean {
  const start = now - days * 24 * 60 * 60 * 1000
  return (value: unknown) => typeof value === 'string' && Date.parse(value) >= start
}

export function isOpenSession(row: Record<string, unknown>): boolean {
  return row.status === 'running' || row.status === 'paused' || row.status === 'open'
}

export function isOpenTab(row: Record<string, unknown>): boolean {
  return row.status === 'open'
}

export function elapsedSeconds(row: Record<string, unknown>, now = Date.now()): number {
  const accumulated = Math.max(0, asNumber(row.accumulated_seconds))
  if (row.status === 'paused') return accumulated
  const started = Date.parse(String(row.resumed_at || row.started_at || ''))
  if (!Number.isFinite(started)) return accumulated
  return accumulated + Math.max(0, Math.floor((now - started) / 1000))
}

export function currentCharge(row: Record<string, unknown>, now = Date.now()): number {
  if (row.booking_type === 'fixed') return asNumber(row.fixed_charge)
  return asNumber(row.hourly_rate) * elapsedSeconds(row, now) / 3600
}

export function hallDeviceLabel(row: Record<string, unknown>): string {
  const snapshot = row.device_name_snapshot || row.device_name
  if (snapshot) return String(snapshot)
  const id = row.device_id
  return id === undefined || id === null || id === '' ? 'جهاز' : `جهاز ${id}`
}

export function cafeTableLabel(row: Record<string, unknown>): string {
  const explicit = row.table_name || row.name
  if (explicit) return String(explicit)
  const id = row.table_id
  return id === undefined || id === null || id === '' ? 'طاولة' : `طاولة ${id}`
}

export function itemsOfTab(rows: SourceRow[], entity: string, tabId: unknown): Record<string, unknown>[] {
  return rowsOf(rows, entity).filter((row) => String(row.tab_id) === String(tabId))
}

export function itemsTotal(items: Record<string, unknown>[]): number {
  return roundMoney(items.reduce((sum, item) => sum + asNumber(item.line_total), 0))
}

export function hallTabTotal(rows: SourceRow[], tabId: unknown): number {
  return itemsTotal(itemsOfTab(rows, 'device_tab_items', tabId))
}

export function cafeTabTotal(rows: SourceRow[], tabId: unknown): number {
  return itemsTotal(itemsOfTab(rows, 'table_tab_items', tabId))
}

export function sessionTabTotal(rows: SourceRow[], sessionId: unknown): number {
  const tab = rowsOf(rows, 'device_tabs').find(
    (row) => String(row.session_id) === String(sessionId),
  )
  return tab ? hallTabTotal(rows, tab.id) : 0
}

export function sessionPayments(rows: SourceRow[], sessionId: unknown): number {
  const deposits = rowsOf(rows, 'session_deposits')
    .filter((row) => String(row.session_id) === String(sessionId))
    .reduce((sum, row) => sum + asNumber(row.amount), 0)
  const movements = rowsOf(rows, 'cash_movements')
    .filter((row) => String(row.session_id) === String(sessionId) && row.kind !== 'out')
    .reduce((sum, row) => sum + asNumber(row.amount), 0)
  return roundMoney(deposits + movements)
}

export function isCafeSale(row: Record<string, unknown>): boolean {
  return row.source === 'cafe' || (row.table_id !== undefined && row.table_id !== null)
}

export type Summary = {
  hallValue: number
  hallCollected: number
  cafeValue: number
  cafeCollected: number
  hallSalesValue: number
  collected: number
  expenses: number
  net: number
  salesCount: number
  sessionsOpen: number
  sessionsEnded: number
  cafeOpen: number
  cafeClosed: number
}

export function summarize(rows: SourceRow[], within: (value: unknown) => boolean): Summary {
  const sessions = rowsOf(rows, 'sessions')
  const sales = rowsOf(rows, 'sales').filter((row) => within(row.created_at))
  const movements = rowsOf(rows, 'cash_movements').filter((row) => within(row.created_at))
  const deposits = rowsOf(rows, 'session_deposits').filter((row) => within(row.created_at))
  const tabs = rowsOf(rows, 'table_tabs')

  const endedSessions = sessions.filter(
    (row) => row.ended_at && within(row.ended_at) && !isOpenSession(row),
  )
  const cafeSales = sales.filter(isCafeSale)
  const hallSales = sales.filter((row) => !isCafeSale(row))
  const hallMovements = movements.filter((row) => row.kind === 'session')

  const hallValue = endedSessions.reduce((sum, row) => sum + asNumber(row.charge), 0)
  const hallCollected = hallMovements.reduce((sum, row) => sum + asNumber(row.amount), 0)
    + deposits.reduce((sum, row) => sum + asNumber(row.amount), 0)
  const cafeValue = cafeSales.reduce((sum, row) => sum + asNumber(row.total), 0)
  const cafeCollected = cafeSales.reduce((sum, row) => sum + asNumber(row.paid_amount), 0)
  const hallSalesValue = hallSales.reduce((sum, row) => sum + asNumber(row.total), 0)
  const salesPaid = sales.reduce((sum, row) => sum + asNumber(row.paid_amount), 0)
  const expenses = movements
    .filter((row) => row.kind === 'out')
    .reduce((sum, row) => sum + asNumber(row.amount), 0)

  return {
    hallValue: roundMoney(hallValue),
    hallCollected: roundMoney(hallCollected),
    cafeValue: roundMoney(cafeValue),
    cafeCollected: roundMoney(cafeCollected),
    hallSalesValue: roundMoney(hallSalesValue),
    collected: roundMoney(hallCollected + salesPaid),
    expenses: roundMoney(expenses),
    net: roundMoney(hallCollected + salesPaid - expenses),
    salesCount: sales.length,
    sessionsOpen: sessions.filter(isOpenSession).length,
    sessionsEnded: endedSessions.length,
    cafeOpen: tabs.filter(isOpenTab).length,
    cafeClosed: tabs.filter((row) => row.status === 'closed' && within(row.closed_at)).length,
  }
}

export type ShiftAccount = {
  shiftId: string
  movements: number
  cashIn: number
  cashOut: number
  net: number
  openSessions: number
}

export function shiftAccounts(rows: SourceRow[]): ShiftAccount[] {
  const accounts = new Map<string, ShiftAccount>()
  const ensure = (shiftId: string): ShiftAccount => {
    let account = accounts.get(shiftId)
    if (!account) {
      account = { shiftId, movements: 0, cashIn: 0, cashOut: 0, net: 0, openSessions: 0 }
      accounts.set(shiftId, account)
    }
    return account
  }

  for (const row of rowsOf(rows, 'cash_movements')) {
    const shiftId = row.shift_id === null || row.shift_id === undefined || row.shift_id === ''
      ? 'بدون وردية' : String(row.shift_id)
    const account = ensure(shiftId)
    account.movements += 1
    const amount = asNumber(row.amount)
    if (row.kind === 'out') account.cashOut += amount
    else account.cashIn += amount
    account.net = account.cashIn - account.cashOut
  }

  for (const row of rowsOf(rows, 'sessions')) {
    if (!isOpenSession(row)) continue
    const shiftId = row.shift_id === null || row.shift_id === undefined || row.shift_id === ''
      ? 'بدون وردية' : String(row.shift_id)
    ensure(shiftId).openSessions += 1
  }

  const sessions = rowsOf(rows, 'sessions')
  for (const deposit of rowsOf(rows, 'session_deposits')) {
    const session = sessions.find((row) => String(row.id) === String(deposit.session_id))
    const shiftId = session?.shift_id === null || session?.shift_id === undefined || session?.shift_id === ''
      ? 'بدون وردية' : String(session?.shift_id)
    const account = ensure(shiftId)
    account.cashIn += asNumber(deposit.amount)
    account.movements += 1
    account.net = account.cashIn - account.cashOut
  }

  return [...accounts.values()]
    .map((account) => ({
      ...account,
      cashIn: roundMoney(account.cashIn),
      cashOut: roundMoney(account.cashOut),
      net: roundMoney(account.cashIn - account.cashOut),
    }))
    .sort((left, right) => {
      const leftId = Number(left.shiftId)
      const rightId = Number(right.shiftId)
      if (Number.isFinite(leftId) && Number.isFinite(rightId)) return rightId - leftId
      return right.shiftId.localeCompare(left.shiftId)
    })
}

export function topProducts(rows: SourceRow[], limit = 5): [string, number][] {
  const totals = new Map<string, number>()
  for (const entity of ['device_tab_items', 'table_tab_items']) {
    for (const item of rowsOf(rows, entity)) {
      const name = String(item.product_name ?? 'منتج')
      totals.set(name, (totals.get(name) ?? 0) + asNumber(item.quantity))
    }
  }
  return [...totals.entries()].sort((left, right) => right[1] - left[1]).slice(0, limit)
}

export function saleOfTab(rows: SourceRow[], tab: Record<string, unknown>): Record<string, unknown> | undefined {
  const saleId = tab.sale_id
  if (saleId === null || saleId === undefined || saleId === '') return undefined
  return rowsOf(rows, 'sales').find((row) => String(row.id) === String(saleId))
}
