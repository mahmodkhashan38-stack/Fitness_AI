import { AUTH_REQUEST_TIMEOUT_MS, apiErrorCode, toAuthFormError } from '@/services/api/auth'
import { apiClient } from '@/services/api/client'
import { isApiError } from '@/services/api/errors'
import type { ApiClient } from '@/services/api/types'
import type { PasswordChangeField, PasswordChangeValues, SessionInfo } from '@/types/account-security'
import type { AuthFormError } from '@/types/auth'

/** Account security (FIT-16): password change and login sessions of the signed-in user. */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isStringOrNull = (value: unknown): value is string | null => value === null || typeof value === 'string'

export function parseSession(value: unknown): SessionInfo {
  if (!isRecord(value)) throw new TypeError('Unexpected session payload')
  const { id, device, createdAt, lastActiveAt, current } = value
  if (typeof id !== 'string' || !isStringOrNull(device) || typeof createdAt !== 'string' || !isStringOrNull(lastActiveAt) || typeof current !== 'boolean') {
    throw new TypeError('Unexpected session payload')
  }
  return { id, device, createdAt, lastActiveAt, current }
}

function parseSessions(value: unknown): SessionInfo[] {
  if (!isRecord(value) || !Array.isArray(value.sessions)) throw new TypeError('Unexpected sessions payload')
  return value.sessions.map(parseSession)
}

function parsePasswordChange(value: unknown): { endedSessions: number } {
  if (!isRecord(value) || typeof value.endedSessions !== 'number') throw new TypeError('Unexpected password change payload')
  return { endedSessions: value.endedSessions }
}

export function fetchSessions(options: { signal?: AbortSignal; client?: ApiClient } = {}): Promise<SessionInfo[]> {
  return (options.client ?? apiClient).get('/auth/sessions', { signal: options.signal, parse: parseSessions, timeoutMs: AUTH_REQUEST_TIMEOUT_MS })
}

/** Signs out one of the user's other sessions. */
export async function endSession(id: string, client: ApiClient = apiClient): Promise<void> {
  await client.delete(`/auth/sessions/${encodeURIComponent(id)}`, { timeoutMs: AUTH_REQUEST_TIMEOUT_MS })
}

/** Ends every session, this one included. */
export async function logoutEverywhere(client: ApiClient = apiClient): Promise<void> {
  await client.post('/auth/logout-all', { timeoutMs: AUTH_REQUEST_TIMEOUT_MS })
}

/** Changes the password; this device stays signed in, every other session is ended. */
export function changePassword(values: PasswordChangeValues, client: ApiClient = apiClient): Promise<{ endedSessions: number }> {
  return client.post('/auth/password', { body: values, parse: parsePasswordChange, timeoutMs: AUTH_REQUEST_TIMEOUT_MS })
}

const PASSWORD_FIELDS: readonly PasswordChangeField[] = ['currentPassword', 'newPassword']

export function toPasswordChangeError(error: unknown): AuthFormError<PasswordChangeField> | null {
  return toAuthFormError<PasswordChangeField>(error, PASSWORD_FIELDS)
}

export function toSessionError(error: unknown): string | null {
  const code = isApiError(error) ? apiErrorCode(error) : undefined
  if (code === 'SESSION_NOT_FOUND') return 'That session had already ended.'
  return toAuthFormError(error)?.message ?? null
}
