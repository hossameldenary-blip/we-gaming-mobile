import type {
  CloudOperation, Entity, Identity, LocalEvent, MirrorRow, QueuedOperation, RowChange,
} from './types'

const DATABASE_NAME = 'we-gaming-mobile'
const DATABASE_VERSION = 1
const MIRROR = 'mirror'
const OUTBOX = 'outbox'
const META = 'meta'
const EVENTS = 'events'

type MetaEntry = { key: string; value: unknown }

let opening: Promise<IDBDatabase> | null = null

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'))
  })
}

function transactionResult(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted'))
    transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB transaction failed'))
  })
}

export function openLocalDatabase(): Promise<IDBDatabase> {
  if (opening) return opening
  opening = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION)
    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains(MIRROR)) {
        const store = database.createObjectStore(MIRROR, { keyPath: 'key' })
        store.createIndex('by_entity', 'entity')
      }
      if (!database.objectStoreNames.contains(OUTBOX)) {
        database.createObjectStore(OUTBOX, { keyPath: 'op_id' })
      }
      if (!database.objectStoreNames.contains(META)) {
        database.createObjectStore(META, { keyPath: 'key' })
      }
      if (!database.objectStoreNames.contains(EVENTS)) {
        const store = database.createObjectStore(EVENTS, { keyPath: 'id' })
        store.createIndex('by_created_at', 'created_at')
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => {
      opening = null
      reject(request.error ?? new Error('Could not open local storage'))
    }
    request.onblocked = () => {
      opening = null
      reject(new Error('Local database upgrade is blocked by another open tab'))
    }
  })
  return opening
}

export async function getMeta<T>(key: string): Promise<T | null> {
  const database = await openLocalDatabase()
  const transaction = database.transaction(META, 'readonly')
  const entry = await requestResult(transaction.objectStore(META).get(key)) as MetaEntry | undefined
  await transactionResult(transaction)
  return entry ? entry.value as T : null
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  const database = await openLocalDatabase()
  const transaction = database.transaction(META, 'readwrite')
  transaction.objectStore(META).put({ key, value } satisfies MetaEntry)
  await transactionResult(transaction)
}

export async function getIdentity(): Promise<Identity | null> {
  return getMeta<Identity>('identity')
}

export async function saveIdentity(identity: Identity): Promise<void> {
  await setMeta('identity', identity)
}

export async function getMirrorRows(entity?: Entity): Promise<MirrorRow[]> {
  const database = await openLocalDatabase()
  const transaction = database.transaction(MIRROR, 'readonly')
  const store = transaction.objectStore(MIRROR)
  const rows = entity
    ? await requestResult(store.index('by_entity').getAll(entity)) as MirrorRow[]
    : await requestResult(store.getAll()) as MirrorRow[]
  await transactionResult(transaction)
  return rows
}

export async function getQueuedOperations(): Promise<QueuedOperation[]> {
  const database = await openLocalDatabase()
  const transaction = database.transaction(OUTBOX, 'readonly')
  const rows = await requestResult(transaction.objectStore(OUTBOX).getAll()) as QueuedOperation[]
  await transactionResult(transaction)
  return rows.sort((left, right) => left.created_at.localeCompare(right.created_at))
}

export async function getLocalEvents(): Promise<LocalEvent[]> {
  const database = await openLocalDatabase()
  const transaction = database.transaction(EVENTS, 'readonly')
  const rows = await requestResult(transaction.objectStore(EVENTS).getAll()) as LocalEvent[]
  await transactionResult(transaction)
  return rows.sort((left, right) => right.created_at.localeCompare(left.created_at))
}

function mirrorKey(entity: string, id: string | number): string {
  return `${entity}:${String(id)}`
}

function applyLocalChange(store: IDBObjectStore, change: RowChange): void {
  const key = mirrorKey(change.entity, change.entity_id)
  if (change.action === 'delete') {
    store.delete(key)
    return
  }
  store.put({
    key,
    entity: change.entity,
    entity_id: change.entity_id,
    seq: 0,
    row: change.snapshot,
  } satisfies MirrorRow)
}

export async function enqueueOperation(
  operation: QueuedOperation,
  eventState: LocalEvent['state'] = operation.ready ? 'pending' : 'waiting_context',
): Promise<void> {
  const database = await openLocalDatabase()
  const transaction = database.transaction([OUTBOX, MIRROR, EVENTS], 'readwrite')
  const mirror = transaction.objectStore(MIRROR)
  transaction.objectStore(OUTBOX).put(operation)
  for (const change of operation.changes) applyLocalChange(mirror, change)
  transaction.objectStore(EVENTS).put({
    id: operation.op_id,
    op_id: operation.op_id,
    kind: operation.kind,
    created_at: operation.created_at,
    payload: operation.payload,
    state: eventState,
  } satisfies LocalEvent)
  await transactionResult(transaction)
}

export async function removeAcceptedOperations(opIds: string[]): Promise<void> {
  if (!opIds.length) return
  const database = await openLocalDatabase()
  const transaction = database.transaction([OUTBOX, EVENTS], 'readwrite')
  const outbox = transaction.objectStore(OUTBOX)
  const events = transaction.objectStore(EVENTS)
  for (const opId of opIds) {
    outbox.delete(opId)
    const eventRequest = events.get(opId)
    eventRequest.onsuccess = () => {
      const event = eventRequest.result as LocalEvent | undefined
      if (event) events.put({ ...event, state: 'synced' })
    }
  }
  await transactionResult(transaction)
}

export async function setOperationError(opIds: string[], message: string): Promise<void> {
  if (!opIds.length) return
  const database = await openLocalDatabase()
  const transaction = database.transaction([OUTBOX, META], 'readwrite')
  transaction.objectStore(META).put({ key: 'last_error', value: message } satisfies MetaEntry)
  const outbox = transaction.objectStore(OUTBOX)
  for (const opId of opIds) {
    const request = outbox.get(opId)
    request.onsuccess = () => {
      const operation = request.result as QueuedOperation | undefined
      if (operation) outbox.put({ ...operation, seq: 0, last_error: message })
    }
  }
  await transactionResult(transaction)
}

export async function updateQueuedOperation(operation: QueuedOperation): Promise<void> {
  const database = await openLocalDatabase()
  const transaction = database.transaction([OUTBOX, EVENTS], 'readwrite')
  transaction.objectStore(OUTBOX).put(operation)
  const events = transaction.objectStore(EVENTS)
  const request = events.get(operation.op_id)
  request.onsuccess = () => {
    const event = request.result as LocalEvent | undefined
    if (event) {
      events.put({ ...event, state: operation.ready ? 'pending' : 'waiting_context' })
    }
  }
  await transactionResult(transaction)
}

export async function applyPulledOperations(
  operations: CloudOperation[],
  branch: string,
  cursor: number,
): Promise<void> {
  const database = await openLocalDatabase()
  const transaction = database.transaction([MIRROR, META], 'readwrite')
  const mirror = transaction.objectStore(MIRROR)

  for (const operation of operations) {
    for (const change of operation.changes) {
      if (!change.entity || !change.entity_id) {
        transaction.abort()
        throw new Error(`عملية ${operation.op_id} تحتوي صفًا بلا entity أو entity_id`)
      }
      const key = mirrorKey(change.entity, change.entity_id)
      const request = mirror.get(key)
      request.onsuccess = () => {
        const current = request.result as MirrorRow | undefined
        if (current && current.seq > operation.seq) return
        if (change.action === 'delete') {
          mirror.delete(key)
          return
        }
        mirror.put({
          key,
          entity: change.entity,
          entity_id: change.entity_id,
          seq: operation.seq,
          row: change.snapshot,
        } satisfies MirrorRow)
      }
    }
  }

  transaction.objectStore(META).put({ key: `pull_seq:${branch}`, value: cursor } satisfies MetaEntry)
  transaction.objectStore(META).put({ key: 'last_pull_at', value: new Date().toISOString() } satisfies MetaEntry)
  transaction.objectStore(META).put({ key: 'last_pull_received', value: operations.length } satisfies MetaEntry)
  await transactionResult(transaction)
}

export async function saveSyncMetrics(values: Record<string, unknown>): Promise<void> {
  const database = await openLocalDatabase()
  const transaction = database.transaction(META, 'readwrite')
  const store = transaction.objectStore(META)
  for (const [key, value] of Object.entries(values)) {
    store.put({ key, value } satisfies MetaEntry)
  }
  await transactionResult(transaction)
}

export async function countPendingOperations(): Promise<number> {
  return (await getQueuedOperations()).length
}

export function rowId(row: Record<string, unknown>): string {
  return String(row.id ?? '')
}
