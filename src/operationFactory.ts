import type {
  CloudOperation, Entity, OperationKind, QueuedOperation, RowChange,
} from './types'
import { newId } from './utils.ts'

export function offsetIso(date = new Date()): string {
  const offsetMinutes = -date.getTimezoneOffset()
  const sign = offsetMinutes >= 0 ? '+' : '-'
  const absolute = Math.abs(offsetMinutes)
  const hours = String(Math.floor(absolute / 60)).padStart(2, '0')
  const minutes = String(absolute % 60).padStart(2, '0')
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 19)
  return `${local}${sign}${hours}:${minutes}`
}

export function temporaryId(): number {
  const randomPart = newId().replace(/-/g, '').slice(0, 12)
  return -(Number.parseInt(randomPart, 16) + 1)
}

export function rowChange(
  entity: Entity,
  snapshot: Record<string, unknown>,
  action: RowChange['action'],
): RowChange {
  const entityId = snapshot.id
  if (entityId === undefined || entityId === null || String(entityId) === '') {
    throw new Error(`Snapshot ${entity} must contain its id`)
  }
  return {
    position: 0,
    entity,
    entity_id: String(entityId),
    action,
    snapshot,
  }
}

export function createOperation(
  kind: OperationKind,
  payload: Record<string, unknown>,
  changes: RowChange[],
  ready = true,
  blockedReason?: string,
): QueuedOperation {
  const createdAt = offsetIso()
  const positionedChanges = changes.map((change, position) => ({ ...change, position }))
  const operation: CloudOperation = {
    op_id: newId(),
    seq: 0,
    kind,
    payload,
    status: 'applied',
    created_at: createdAt,
    changes: positionedChanges,
  }
  return {
    ...operation,
    ready,
    ...(blockedReason ? { blocked_reason: blockedReason } : {}),
  }
}

export function assignCloudSequence(
  operations: QueuedOperation[],
  head: number,
): CloudOperation[] {
  return operations.map((operation, index) => {
    const { ready: _ready, blocked_reason: _blockedReason, last_error: _lastError, ...cloudOperation } = operation
    return { ...cloudOperation, seq: head + index + 1 }
  })
}

export function pushableOperations(operations: QueuedOperation[]): QueuedOperation[] {
  return operations.filter((operation) => operation.ready)
}

export function isSequenceConflict(message: string): boolean {
  return /(?:sequence|seq|تسلسل).{0,32}(?:used|duplicate|مستخدم|مكرر)|unique.*seq/i.test(message)
}
