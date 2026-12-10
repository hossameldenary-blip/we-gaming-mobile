import type { Entity } from './types'

export const SUPPORTED_ENTITIES: ReadonlySet<Entity> = new Set<Entity>([
  'sessions',
  'sales',
  'device_tabs',
  'device_tab_items',
  'table_tabs',
  'table_tab_items',
  'session_deposits',
  'products',
  'cash_movements',
])

export function isSupportedEntity(value: string): value is Entity {
  return SUPPORTED_ENTITIES.has(value as Entity)
}
