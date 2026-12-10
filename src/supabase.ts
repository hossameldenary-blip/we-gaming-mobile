import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js'
import { getMeta, saveIdentity, setMeta } from './localDb'
import type { Identity } from './types'
import { newId } from './utils.ts'

const projectUrl = import.meta.env.VITE_SUPABASE_URL?.trim().replace(/\/+$/, '') ?? ''
const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() ?? ''

export const supabase: SupabaseClient | null = projectUrl && publishableKey
  ? createClient(projectUrl, publishableKey, {
    auth: {
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
    },
  })
  : null

export function supabaseReady(): boolean {
  return supabase !== null
}

export function cloudBaseUrl(): string {
  return projectUrl
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error !== null && 'message' in error) {
    return String(error.message)
  }
  return String(error)
}

function errorStatus(error: unknown): number | undefined {
  if (typeof error === 'object' && error !== null && 'status' in error) {
    const status = Number(error.status)
    return Number.isFinite(status) ? status : undefined
  }
  return undefined
}

function isUnknownIdentity(error: unknown): boolean {
  return /identity.*unknown|unknown.*identity|user.*not found|غير معروف/i.test(errorText(error))
}

async function currentSession(): Promise<Session | null> {
  if (!supabase) throw new Error('أضف إعدادات Supabase في ملف .env.local أولًا.')
  const { data, error } = await supabase.auth.getSession()
  if (error) throw error
  return data.session
}

async function signUpAnonymously(): Promise<Session> {
  if (!supabase) throw new Error('إعدادات Supabase غير مكتملة.')
  const { data, error } = await supabase.auth.signInAnonymously()
  if (error) throw error
  if (!data.session) throw new Error('لم ترجع خدمة الدخول جلسة صالحة.')
  return data.session
}

async function ensureSession(): Promise<Session> {
  const session = await currentSession()
  if (session?.access_token) return session
  return signUpAnonymously()
}

async function directRpc(name: string, args: Record<string, unknown>) {
  if (!supabase) throw new Error('إعدادات Supabase غير مكتملة.')
  return supabase.rpc(name, args)
}

function recordFromRpc(value: unknown): Record<string, unknown> {
  const candidate = Array.isArray(value) ? value[0] : value
  if (typeof candidate !== 'object' || candidate === null) {
    throw new Error('رد التفعيل لا يحتوي بيانات ربط صالحة.')
  }
  return candidate as Record<string, unknown>
}

function numericId(value: unknown): number | undefined {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined
}

export async function activateDevice(code: string): Promise<Identity> {
  const normalizedCode = code.trim()
  if (!normalizedCode) throw new Error('اكتب كود التفعيل.')
  if (!supabase) throw new Error('إعدادات Supabase غير مكتملة.')

  const savedIdentity = await getMeta<Identity>('identity')
  const fingerprint = savedIdentity?.fingerprint
    ?? await getMeta<string>('device_fingerprint')
    ?? newId()
  await setMeta('device_fingerprint', fingerprint)
  let session = await ensureSession()

  const params = {
    p_code: normalizedCode,
    p_fingerprint: fingerprint,
    p_label: 'Android',
    p_app_version: '2.5.4-beta',
  }
  let response = await directRpc('activate_device', params)
  if (errorStatus(response.error) === 401) {
    const refreshed = await supabase.auth.refreshSession()
    if (!refreshed.error && refreshed.data.session) {
      session = refreshed.data.session
      response = await directRpc('activate_device', params)
    }
  }
  if (response.error && errorStatus(response.error) === 401 && isUnknownIdentity(response.error)) {
    session = await signUpAnonymously()
    response = await directRpc('activate_device', params)
  }
  if (response.error) throw response.error
  if (!session.access_token) throw new Error('جلسة الدخول غير صالحة بعد التفعيل.')

  const data = recordFromRpc(response.data)
  const tenantId = String(data.tenant_id ?? '')
  const branchId = String(data.branch_id ?? '')
  const deviceId = String(data.device_id ?? '')
  const role = String(data.role ?? '')
  if (!tenantId || !branchId || !deviceId || !role) {
    throw new Error('رد التفعيل ناقص: tenant_id أو branch_id أو device_id أو role.')
  }

  const identity: Identity = {
    tenant_id: tenantId,
    branch_id: branchId,
    device_id: deviceId,
    role,
    branch_name: typeof data.branch_name === 'string' ? data.branch_name : undefined,
    activation_code: normalizedCode,
    fingerprint,
    ...(numericId(data.shift_id) ? { shift_id: numericId(data.shift_id) } : {}),
    ...(numericId(data.user_id) ? { user_id: numericId(data.user_id) } : {}),
  }
  await saveIdentity(identity)
  await setMeta('activation_code', normalizedCode)
  return identity
}

export async function callRpc<T = unknown>(
  name: string,
  args: Record<string, unknown>,
): Promise<T> {
  if (!supabase) throw new Error('إعدادات Supabase غير مكتملة.')
  await ensureSession()
  let response = await directRpc(name, args)
  if (errorStatus(response.error) === 401) {
    const refreshed = await supabase.auth.refreshSession()
    if (!refreshed.error && refreshed.data.session) {
      response = await directRpc(name, args)
    } else {
      const code = await getMeta<string>('activation_code')
      if (code) {
        const activation = await directRpc('activate_device', {
          p_code: code,
          p_fingerprint: await getMeta<string>('device_fingerprint') ?? newId(),
          p_label: 'Android',
          p_app_version: '2.5.4-beta',
        })
        if (!activation.error) {
          const currentIdentity = await getMeta<Identity>('identity')
          if (currentIdentity) await saveIdentity(currentIdentity)
          response = await directRpc(name, args)
        } else if (isUnknownIdentity(activation.error)) {
          await signUpAnonymously()
          const secondActivation = await directRpc('activate_device', {
            p_code: code,
            p_fingerprint: await getMeta<string>('device_fingerprint') ?? newId(),
            p_label: 'Android',
            p_app_version: '2.5.4-beta',
          })
          if (!secondActivation.error) response = await directRpc(name, args)
          else throw secondActivation.error
        }
      }
    }
  }
  if (response.error) throw response.error
  return response.data as T
}

export async function requestSession(): Promise<Session> {
  return ensureSession()
}

export function explainCloudError(error: unknown): string {
  return errorText(error)
}
