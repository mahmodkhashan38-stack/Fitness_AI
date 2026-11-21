import { AUTH_REQUEST_TIMEOUT_MS, apiErrorCode, toAuthFormError } from '@/services/api/auth'
import { apiClient } from '@/services/api/client'
import { isApiError } from '@/services/api/errors'
import { parseFitnessProfile } from '@/services/api/fitness-profile'
import type { ApiClient } from '@/services/api/types'
import type { AuthFormError } from '@/types/auth'
import type { FitnessProfile } from '@/types/fitness-profile'
import type { WeightEntry, WeightEntryField, WeightEntryInput } from '@/types/weight'

/**
 * The signed-in user's weight history (FIT-16). No user id in any call: the API always uses the
 * session's user. Every change returns the profile too, because the latest entry is the current
 * weight.
 */
const PATH = '/users/me/weight-entries'
const ENTRY_FIELDS: readonly WeightEntryField[] = ['date', 'weightKg']

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export function parseWeightEntry(value: unknown): WeightEntry {
  if (!isRecord(value)) throw new TypeError('Unexpected weight entry payload')
  const { id, date, weightKg, createdAt, updatedAt } = value
  if (
    typeof id !== 'string' ||
    typeof date !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    typeof weightKg !== 'number' ||
    !Number.isFinite(weightKg) ||
    typeof createdAt !== 'string' ||
    typeof updatedAt !== 'string'
  ) {
    throw new TypeError('Unexpected weight entry payload')
  }
  return { id, date, weightKg, createdAt, updatedAt }
}

export interface WeightHistory {
  /** Newest first. */
  entries: WeightEntry[]
  /** All entries, including any beyond the API's list limit. */
  total: number
}

function parseHistory(value: unknown): WeightHistory {
  if (!isRecord(value) || !Array.isArray(value.entries) || typeof value.total !== 'number') throw new TypeError('Unexpected weight history payload')
  return { entries: value.entries.map(parseWeightEntry), total: value.total }
}

export interface WeightChange {
  entry: WeightEntry
  profile: FitnessProfile
}

function parseChange(value: unknown): WeightChange {
  if (!isRecord(value)) throw new TypeError('Unexpected weight change payload')
  return { entry: parseWeightEntry(value.entry), profile: parseFitnessProfile(value.profile) }
}

function parseProfileOnly(value: unknown): FitnessProfile {
  if (!isRecord(value)) throw new TypeError('Unexpected weight change payload')
  return parseFitnessProfile(value.profile)
}

const entryPath = (id: string) => `${PATH}/${encodeURIComponent(id)}`

export function fetchWeightHistory(options: { signal?: AbortSignal; client?: ApiClient } = {}): Promise<WeightHistory> {
  return (options.client ?? apiClient).get(PATH, { signal: options.signal, parse: parseHistory, timeoutMs: AUTH_REQUEST_TIMEOUT_MS })
}

export function addWeightEntry(input: WeightEntryInput, client: ApiClient = apiClient): Promise<WeightChange> {
  return client.post(PATH, { body: input, parse: parseChange, timeoutMs: AUTH_REQUEST_TIMEOUT_MS })
}

export function updateWeightEntry(id: string, changes: Partial<WeightEntryInput>, client: ApiClient = apiClient): Promise<WeightChange> {
  return client.patch(entryPath(id), { body: changes, parse: parseChange, timeoutMs: AUTH_REQUEST_TIMEOUT_MS })
}

/** Returns the profile, whose current weight may have changed. */
export function deleteWeightEntry(id: string, client: ApiClient = apiClient): Promise<FitnessProfile> {
  return client.delete(entryPath(id), { parse: parseProfileOnly, timeoutMs: AUTH_REQUEST_TIMEOUT_MS })
}

export function toWeightEntryFormError(error: unknown): AuthFormError<WeightEntryField> | null {
  switch (isApiError(error) ? apiErrorCode(error) : undefined) {
    case 'WEIGHT_ENTRY_EXISTS':
      return { message: null, fields: { date: 'You already have an entry for this day. Edit that entry instead.' } }
    case 'WEIGHT_ENTRY_NOT_FOUND':
      return { message: 'This entry no longer exists. The list has been refreshed.', fields: {} }
    case 'ONBOARDING_REQUIRED':
      return { message: 'Complete your fitness profile first.', fields: {} }
  }
  return toAuthFormError<WeightEntryField>(error, ENTRY_FIELDS)
}
