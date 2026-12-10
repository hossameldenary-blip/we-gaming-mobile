export function sessionSnapshot(
  values: {
    id: number
    device_id: number
    device_name_snapshot: string
    hourly_rate: number
    started_at: string
    customer_name: string
  },
): Record<string, unknown> {
  return {
    id: values.id,
    device_id: values.device_id,
    hourly_rate: values.hourly_rate,
    started_at: values.started_at,
    resumed_at: values.started_at,
    accumulated_seconds: 0,
    ended_at: null,
    status: 'running',
    charge: 0,
    included_in_sale_id: null,
    shift_id: null,
    collected: 0,
    booking_type: 'hourly',
    duration_seconds: null,
    customer_name: values.customer_name,
    fixed_charge: 0,
    device_name_snapshot: values.device_name_snapshot,
  }
}

export function deviceTabSnapshot(values: {
  id: number
  device_id: number
  session_id: number
  device_name_snapshot: string
  opened_at: string
}): Record<string, unknown> {
  return {
    id: values.id,
    device_id: values.device_id,
    session_id: values.session_id,
    opened_at: values.opened_at,
    closed_at: null,
    status: 'open',
    sale_id: null,
    device_name_snapshot: values.device_name_snapshot,
  }
}

export function deviceTabItemSnapshot(values: {
  id: number
  tab_id: number
  product_id: number
  product_name: string
  quantity: number
  unit_price: number
  cost_price: number
}): Record<string, unknown> {
  return {
    id: values.id,
    tab_id: values.tab_id,
    product_id: values.product_id,
    product_name: values.product_name,
    quantity: values.quantity,
    unit_price: values.unit_price,
    line_total: Math.round(values.unit_price * values.quantity * 100) / 100,
    cost_price: values.cost_price,
  }
}

export function productQuantitySnapshot(
  product: Record<string, unknown>,
  quantity: number,
): Record<string, unknown> {
  if (!Object.hasOwn(product, 'id') || !Object.hasOwn(product, 'quantity')) {
    throw new Error('Product snapshot must include id and quantity')
  }
  return { ...product, quantity }
}
