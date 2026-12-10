import { createOperation, offsetIso, rowChange, temporaryId } from './operationFactory'
import type { Identity, MirrorRow, OperationKind, QueuedOperation, RowChange } from './types'

type FinancialKind = Extract<OperationKind, 'payment' | 'expense_add'>

export type FinancialContext = {
  shiftId: number | null
  userId: number | null
}

function positiveInt(value: unknown): number | null {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null
}

function entityRows(rows: MirrorRow[], entity: string): Record<string, unknown>[] {
  return rows.filter((item) => item.entity === entity).map((item) => item.row)
}

function newestFirst(rows: Record<string, unknown>[], field: string): Record<string, unknown>[] {
  return [...rows].sort((left, right) => String(right[field] ?? '').localeCompare(String(left[field] ?? '')))
}

export function resolveFinancialContext(
  rows: MirrorRow[],
  identity: Identity | null,
): FinancialContext {
  const sessions = entityRows(rows, 'sessions')
  const openShift = newestFirst(
    sessions.filter((row) => positiveInt(row.shift_id)
      && (row.status === 'running' || row.status === 'paused' || row.status === 'open')),
    'started_at',
  )[0]
  const shiftFromSessions = openShift
    ?? newestFirst(sessions.filter((row) => positiveInt(row.shift_id)), 'started_at')[0]
  const movements = newestFirst(entityRows(rows, 'cash_movements'), 'created_at')
  const shiftFromMovements = movements.find((row) => positiveInt(row.shift_id))
  const userFromMovements = movements.find((row) => positiveInt(row.user_id))
  const userFromDeposits = newestFirst(
    entityRows(rows, 'session_deposits').filter((row) => positiveInt(row.user_id)),
    'created_at',
  )[0]

  return {
    shiftId: positiveInt(identity?.shift_id)
      ?? positiveInt(shiftFromSessions?.shift_id)
      ?? positiveInt(shiftFromMovements?.shift_id),
    userId: positiveInt(identity?.user_id)
      ?? positiveInt(userFromMovements?.user_id)
      ?? positiveInt(userFromDeposits?.user_id),
  }
}

function sessionForPayment(
  rows: MirrorRow[],
  targetType: string,
  targetId: string,
): Record<string, unknown> | undefined {
  if (targetType === 'order') {
    const tab = entityRows(rows, 'device_tabs').find((row) => String(row.id) === targetId)
    const sessionId = tab?.session_id
    if (sessionId === null || sessionId === undefined) return undefined
    return entityRows(rows, 'sessions').find((row) => String(row.id) === String(sessionId))
  }
  return entityRows(rows, 'sessions').find((row) => String(row.id) === targetId)
}

function buildPayment(
  payload: Record<string, unknown>,
  rows: MirrorRow[],
  identity: Identity | null,
): { changes: RowChange[]; ready: boolean; reason?: string } {
  const targetType = String(payload.target_type ?? 'session')
  const targetId = String(payload.target_id ?? '')
  const amount = Number(payload.amount)
  const session = sessionForPayment(rows, targetType, targetId)
  if (!session) {
    return {
      changes: [],
      ready: false,
      reason: 'التحصيل يحتاج جلسة مفتوحة مرتبطة بالطلب؛ لم تُعرف الجلسة بعد.',
    }
  }
  const depositId = temporaryId()
  const change = rowChange('session_deposits', {
    id: depositId,
    session_id: Number(session.id),
    customer_name: String(session.customer_name ?? ''),
    amount,
    created_at: offsetIso(),
    user_id: positiveInt(identity?.user_id),
  }, 'insert')
  return { changes: [change], ready: true }
}

function buildExpense(
  payload: Record<string, unknown>,
  rows: MirrorRow[],
  identity: Identity | null,
): { changes: RowChange[]; ready: boolean; reason?: string } {
  const context = resolveFinancialContext(rows, identity)
  const missing = [
    context.shiftId === null ? 'shift_id' : '',
    context.userId === null ? 'user_id' : '',
  ].filter(Boolean)
  if (missing.length) {
    return {
      changes: [],
      ready: false,
      reason: `المصروف يحتاج ${missing.join(' و ')} من وردية ظهرت في بيانات المزامنة؛ لم يُرسل بعد.`,
    }
  }
  const change = rowChange('cash_movements', {
    id: temporaryId(),
    shift_id: context.shiftId,
    user_id: context.userId,
    created_at: offsetIso(),
    kind: 'out',
    amount: Number(payload.amount),
    reason: String(payload.note ?? ''),
  }, 'insert')
  return { changes: [change], ready: true }
}

export function buildFinancialOperation(
  kind: FinancialKind,
  payload: Record<string, unknown>,
  rows: MirrorRow[],
  identity: Identity | null,
): QueuedOperation {
  const built = kind === 'payment' ? buildPayment(payload, rows, identity) : buildExpense(payload, rows, identity)
  return createOperation(kind, payload, built.changes, built.ready, built.reason)
}

export function rebuildFinancialOperation(
  operation: QueuedOperation,
  rows: MirrorRow[],
  identity: Identity | null,
): QueuedOperation {
  if (operation.kind !== 'payment' && operation.kind !== 'expense_add') return operation
  const built = buildFinancialOperation(operation.kind, operation.payload, rows, identity)
  const { last_error: _lastError, blocked_reason: _oldReason, ...rest } = operation
  return {
    ...rest,
    changes: built.changes,
    ready: built.ready,
    ...(built.ready ? {} : { blocked_reason: built.blocked_reason }),
  }
}
