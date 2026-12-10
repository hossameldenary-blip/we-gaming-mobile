export type Entity =
  | 'sessions'
  | 'sales'
  | 'device_tabs'
  | 'device_tab_items'
  | 'table_tabs'
  | 'table_tab_items'
  | 'session_deposits'
  | 'products'
  | 'cash_movements'

export type OperationKind =
  | 'session_open'
  | 'session_close'
  | 'order_add'
  | 'order_update'
  | 'order_cancel'
  | 'payment'
  | 'expense_add'

export type RowChange = {
  position: number
  entity: Entity
  entity_id: string
  action: 'insert' | 'update' | 'delete'
  snapshot: Record<string, unknown>
}

export type CloudOperation = {
  op_id: string
  seq: number
  kind: OperationKind
  payload: Record<string, unknown>
  status: 'applied'
  created_at: string
  changes: RowChange[]
}

export type QueuedOperation = CloudOperation & {
  ready: boolean
  blocked_reason?: string
  last_error?: string
}

export type MirrorRow = {
  key: string
  entity: Entity
  entity_id: string
  seq: number
  row: Record<string, unknown>
}

export type Identity = {
  tenant_id: string
  branch_id: string
  device_id: string
  role: string
  branch_name?: string
  activation_code: string
  fingerprint: string
  shift_id?: number
  user_id?: number
}

export type LocalEvent = {
  id: string
  op_id: string
  kind: OperationKind
  created_at: string
  payload: Record<string, unknown>
  state: 'pending' | 'waiting_context' | 'synced'
}

export type SyncSummary = {
  ok: boolean
  pushed: number
  pulled: number
  pending: number
  branch: string
  last_push_at: string | null
  last_pull_at: string | null
  error?: string
  warning?: string
}
