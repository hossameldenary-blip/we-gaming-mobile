import {
  applyPulledOperations, countPendingOperations, getIdentity, getMeta,
  getQueuedOperations, removeAcceptedOperations, saveSyncMetrics, setMeta,
  setOperationError,
} from './localDb'
import { assignCloudSequence, isSequenceConflict, pushableOperations } from './operationFactory'
import { callRpc, cloudBaseUrl, explainCloudError, requestSession, supabase } from './supabase'
import type { CloudOperation, Identity, SyncSummary } from './types'

let syncInProgress: Promise<SyncSummary> | null = null

function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map((item) => {
    if (typeof item === 'string') return item
    if (typeof item === 'object' && item !== null && 'op_id' in item) return String(item.op_id)
    return ''
  }).filter(Boolean)
}

function errorMessage(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'object' && value !== null && 'error' in value) {
    return String(value.error)
  }
  if (typeof value === 'object' && value !== null && 'message' in value) {
    return String(value.message)
  }
  return JSON.stringify(value)
}

async function cloudHead(identity: Identity): Promise<number> {
  if (!supabase) throw new Error('إعدادات السحابة غير مكتملة.')
  const session = await requestSession()
  const url = new URL(`${cloudBaseUrl()}/rest/v1/operations`)
  url.searchParams.set('select', 'seq')
  url.searchParams.set('branch_id', `eq.${identity.branch_id}`)
  url.searchParams.set('order', 'seq.desc')
  url.searchParams.set('limit', '1')
  const response = await fetch(url, {
    headers: {
      apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
      Authorization: `Bearer ${session.access_token}`,
    },
  })
  if (!response.ok) {
    const body = await response.text()
    throw new Error(`قراءة تسلسل الفرع فشلت (${response.status}): ${body}`)
  }
  const rows = await response.json() as Array<{ seq?: number }>
  return rows.length ? Number(rows[0]?.seq ?? 0) : 0
}

async function pushReadyOperations(identity: Identity): Promise<number> {
  const allQueued = await getQueuedOperations()
  const queued = pushableOperations(allQueued).slice(0, 100)
  if (!queued.length) return 0

  let acceptedCount = 0
  let batch = queued
  for (let attempt = 0; attempt < 2 && batch.length; attempt += 1) {
    const head = await cloudHead(identity)
    const numbered = assignCloudSequence(batch, head)
    for (const operation of numbered) {
      const queuedOperation = batch.find((item) => item.op_id === operation.op_id)
      if (queuedOperation) queuedOperation.seq = operation.seq
    }
    try {
      const response = await callRpc<Record<string, unknown>>(
        'push_operations',
        { p_operations: numbered },
      )
      const accepted = asStringList(response.accepted)
      const duplicate = asStringList(response.duplicate)
      const completed = [...new Set([...accepted, ...duplicate])]
      await removeAcceptedOperations(completed)
      acceptedCount += completed.length

      const failed = Array.isArray(response.failed) ? response.failed : []
      const failedIds = failed
        .map((item) => typeof item === 'object' && item !== null && 'op_id' in item
          ? String(item.op_id) : '')
        .filter(Boolean)
      const reportedIds = new Set([...completed, ...failedIds])
      const unreported = batch.filter((operation) => !reportedIds.has(operation.op_id))
      if (failed.length === 0 && unreported.length === 0) {
        batch = []
        break
      }
      const failedText = [
        ...failed.map(errorMessage),
        ...(unreported.length ? [`No result returned for ${unreported.map((item) => item.op_id).join(', ')}`] : []),
      ].join(' | ')
      if (attempt === 0 && isSequenceConflict(failedText)) {
        const finished = new Set(completed)
        batch = batch.filter((operation) => !finished.has(operation.op_id))
        continue
      }
      const retryIds = [...new Set([...failedIds, ...unreported.map((item) => item.op_id)])]
      if (retryIds.length) await setOperationError(retryIds, failedText)
      await setMeta('last_error', failedText)
      throw new Error(failedText)
    } catch (error) {
      const message = explainCloudError(error)
      if (attempt === 0 && isSequenceConflict(message)) continue
      await setOperationError(batch.map((operation) => operation.op_id), message)
      throw error
    }
  }

  return acceptedCount
}

const SUPPORTED_ENTITIES = new Set([
  'sessions', 'sales', 'device_tabs', 'device_tab_items', 'session_deposits',
  'products', 'cash_movements',
])

function parseChanges(value: unknown): {
  changes: CloudOperation['changes']
  skippedEntities: string[]
} {
  let candidate = value
  if (typeof candidate === 'string') {
    try {
      candidate = JSON.parse(candidate) as unknown
    } catch {
      throw new Error('تعذر قراءة changes من العملية السحابية.')
    }
  }
  if (!Array.isArray(candidate)) throw new Error('العملية السحابية لا تحتوي قائمة changes.')
  const skippedEntities: string[] = []
  const changes = candidate.flatMap((item, index) => {
    if (typeof item !== 'object' || item === null) throw new Error('change غير صالح.')
    const change = item as Record<string, unknown>
    const entity = String(change.entity ?? '')
    const snapshotRecord = typeof change.snapshot === 'object' && change.snapshot !== null
      ? change.snapshot as Record<string, unknown> : null
    const entityId = String(change.entity_id ?? snapshotRecord?.id ?? '')
    const action = String(change.action ?? '')
    const snapshot = change.snapshot
    if (!entity || !entityId || !['insert', 'update', 'delete'].includes(action)) {
      throw new Error(`change رقم ${index + 1} ناقص البيانات.`)
    }
    if (!SUPPORTED_ENTITIES.has(entity)) {
      skippedEntities.push(entity)
      return []
    }
    if (typeof snapshot !== 'object' || snapshot === null || Array.isArray(snapshot)) {
      throw new Error(`snapshot رقم ${index + 1} غير صالح.`)
    }
    return [{
      position: Number(change.position ?? index),
      entity: entity as CloudOperation['changes'][number]['entity'],
      entity_id: entityId,
      action: action as CloudOperation['changes'][number]['action'],
      snapshot: snapshot as Record<string, unknown>,
    }]
  })
  return { changes, skippedEntities }
}

async function pullOperations(identity: Identity): Promise<number> {
  const cursorKey = `pull_seq:${identity.branch_id}`
  const savedCursor = Number(await getMeta<number>(cursorKey) ?? 0)
  const rows = await callRpc<unknown>('pull_operations', {
    p_after_seq: savedCursor,
    p_branch_id: identity.branch_id,
    p_limit: 200,
  })
  if (!Array.isArray(rows)) throw new Error('رد pull_operations ليس قائمة.')

  const operations: CloudOperation[] = []
  const skippedEntities = new Set<string>()
  let previousSeq = savedCursor
  for (const raw of rows) {
    if (typeof raw !== 'object' || raw === null) throw new Error('رد المزامنة يحتوي عملية غير صالحة.')
    const row = raw as Record<string, unknown>
    const opId = String(row.op_id ?? '')
    const seq = Number(row.seq)
    const branch = String(row.branch ?? row.branch_id ?? '')
    if (!opId || !Number.isInteger(seq) || seq <= previousSeq || branch !== identity.branch_id) {
      throw new Error('رد المزامنة يحتوي op_id أو seq أو فرعًا غير صالح.')
    }
    previousSeq = seq
    const parsedChanges = parseChanges(row.changes)
    parsedChanges.skippedEntities.forEach((entity) => skippedEntities.add(entity))
    operations.push({
      op_id: opId,
      seq,
      kind: String(row.kind ?? 'unknown') as CloudOperation['kind'],
      payload: typeof row.payload === 'object' && row.payload !== null
        ? row.payload as Record<string, unknown> : {},
      status: 'applied',
      created_at: String(row.created_at ?? ''),
      changes: parsedChanges.changes,
    })
  }
  await setMeta('last_pull_warning', skippedEntities.size
    ? `تم تجاهل جداول غير مدعومة: ${[...skippedEntities].join(', ')}`
    : '')
  if (operations.length) {
    await applyPulledOperations(operations, identity.branch_id, previousSeq)
  } else {
    await saveSyncMetrics({
      [`${cursorKey}`]: savedCursor,
      last_pull_at: new Date().toISOString(),
      last_pull_received: 0,
    })
  }
  return operations.length
}

async function runSyncNow(): Promise<SyncSummary> {
  const identity = await getIdentity()
  if (!identity?.tenant_id || !identity.branch_id) {
    throw new Error('الجهاز غير مربوط بفرع.')
  }
  const startedAt = new Date().toISOString()
  await setMeta('last_attempt_at', startedAt)
  let pushed = 0
  let pulled = 0
  let errorTextValue = ''

  try {
    pushed = await pushReadyOperations(identity)
    if (pushed > 0) await setMeta('last_push_at', new Date().toISOString())
  } catch (error) {
    errorTextValue = explainCloudError(error)
  }
  try {
    pulled = await pullOperations(identity)
  } catch (error) {
    errorTextValue = [errorTextValue, explainCloudError(error)].filter(Boolean).join(' | ')
  }

  const pending = await countPendingOperations()
  const completed = !errorTextValue
  const summary: SyncSummary = {
    ok: completed,
    pushed,
    pulled,
    pending,
    branch: identity.branch_name || identity.branch_id.slice(0, 8),
    last_push_at: await getMeta<string>('last_push_at'),
    last_pull_at: await getMeta<string>('last_pull_at'),
    ...(errorTextValue ? { error: errorTextValue } : {}),
    ...(await getMeta<string>('last_pull_warning')
      ? { warning: await getMeta<string>('last_pull_warning') ?? undefined } : {}),
  }
  await saveSyncMetrics({
    last_sync_ok: completed,
    last_sync_at: completed ? new Date().toISOString() : await getMeta<string>('last_sync_at'),
    last_error: errorTextValue,
    last_pending_count: pending,
  })
  return summary
}

export function runSync(): Promise<SyncSummary> {
  if (syncInProgress) return syncInProgress
  syncInProgress = runSyncNow().finally(() => {
    syncInProgress = null
  })
  return syncInProgress
}

export async function testConnection(): Promise<SyncSummary> {
  return runSync()
}

export async function readSyncSummary(): Promise<SyncSummary | null> {
  const identity = await getIdentity()
  if (!identity) return null
  const lastPush = await getMeta<string>('last_push_at')
  const lastPull = await getMeta<string>('last_pull_at')
  const pending = await countPendingOperations()
  return {
    ok: Boolean(await getMeta<boolean>('last_sync_ok')),
    pushed: 0,
    pulled: Number(await getMeta<number>('last_pull_received') ?? 0),
    pending,
    branch: identity.branch_name || identity.branch_id.slice(0, 8),
    last_push_at: lastPush,
    last_pull_at: lastPull,
    error: await getMeta<string>('last_error') ?? undefined,
    warning: await getMeta<string>('last_pull_warning') ?? undefined,
  }
}
