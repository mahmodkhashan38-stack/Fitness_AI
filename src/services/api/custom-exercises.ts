import { EQUIPMENT, LOAD_TYPES, LOADING_MODES, MUSCLE_GROUPS } from '@/constants/exercise-catalog'
import { AUTH_REQUEST_TIMEOUT_MS, apiErrorCode, toAuthFormError } from '@/services/api/auth'
import { apiClient } from '@/services/api/client'
import { isApiError } from '@/services/api/errors'
import type { ApiClient } from '@/services/api/types'
import type { AuthFormError } from '@/types/auth'
import type { CustomExercise, CustomExerciseChanges, CustomExerciseField, CustomExerciseInput } from '@/types/custom-exercise'

/**
 * The signed-in user's custom exercises (FIT-33, WM-4). No user id in any call: the API always
 * uses the session's user. Updates send the `revision` they are based on; a stale one is refused
 * (CUSTOM_EXERCISE_CONFLICT) so a change made elsewhere is never overwritten.
 */
const PATH = '/users/me/custom-exercises'
const FIELDS: readonly CustomExerciseField[] = ['name', 'muscleGroup', 'equipment', 'loadType', 'loading']

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isOneOf = <T extends string>(values: readonly T[], value: unknown): value is T => typeof value === 'string' && (values as readonly string[]).includes(value)

export function parseCustomExercise(value: unknown): CustomExercise {
  if (!isRecord(value)) throw new TypeError('Unexpected custom exercise payload')
  const { id, name, muscleGroup, equipment, loadType, loading, revision, createdAt, updatedAt } = value
  if (
    typeof id !== 'string' ||
    typeof name !== 'string' ||
    (muscleGroup !== undefined && !isOneOf(MUSCLE_GROUPS, muscleGroup)) ||
    (equipment !== undefined && !isOneOf(EQUIPMENT, equipment)) ||
    !isOneOf(LOAD_TYPES, loadType) ||
    !isOneOf(LOADING_MODES, loading) ||
    typeof revision !== 'number' ||
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    typeof createdAt !== 'string' ||
    typeof updatedAt !== 'string'
  ) {
    throw new TypeError('Unexpected custom exercise payload')
  }
  return {
    id,
    name,
    ...(muscleGroup !== undefined ? { muscleGroup } : {}),
    ...(equipment !== undefined ? { equipment } : {}),
    loadType,
    loading,
    revision,
    createdAt,
    updatedAt,
  }
}

function parseList(value: unknown): CustomExercise[] {
  if (!isRecord(value) || !Array.isArray(value.exercises)) throw new TypeError('Unexpected custom exercise list payload')
  return value.exercises.map(parseCustomExercise)
}

const exercisePath = (id: string) => `${PATH}/${encodeURIComponent(id)}`

/** The user's exercises, sorted by name. */
export function fetchCustomExercises(options: { signal?: AbortSignal; client?: ApiClient } = {}): Promise<CustomExercise[]> {
  return (options.client ?? apiClient).get(PATH, { signal: options.signal, parse: parseList, timeoutMs: AUTH_REQUEST_TIMEOUT_MS })
}

export function createCustomExercise(input: CustomExerciseInput, client: ApiClient = apiClient): Promise<CustomExercise> {
  return client.post(PATH, { body: input, parse: parseCustomExercise, timeoutMs: AUTH_REQUEST_TIMEOUT_MS })
}

/** `revision` is the one of the exercise the changes were made to. */
export function updateCustomExercise(id: string, revision: number, changes: CustomExerciseChanges, client: ApiClient = apiClient): Promise<CustomExercise> {
  return client.patch(exercisePath(id), { body: { ...changes, revision }, parse: parseCustomExercise, timeoutMs: AUTH_REQUEST_TIMEOUT_MS })
}

/** Removes the exercise from the library. Routines and workout history keep their copies. */
export async function deleteCustomExercise(id: string, client: ApiClient = apiClient): Promise<void> {
  await client.delete(exercisePath(id), { timeoutMs: AUTH_REQUEST_TIMEOUT_MS })
}

export function toCustomExerciseFormError(error: unknown): AuthFormError<CustomExerciseField> | null {
  switch (isApiError(error) ? apiErrorCode(error) : undefined) {
    case 'CUSTOM_EXERCISE_EXISTS':
      return { message: null, fields: { name: 'You already have an exercise with this name.' } }
    case 'CUSTOM_EXERCISE_LIMIT':
      return { message: 'You’ve reached the custom exercise limit. Delete one to add another.', fields: {} }
    case 'CUSTOM_EXERCISE_CONFLICT':
      return { message: 'This exercise was changed somewhere else. Reload it and try again.', fields: {} }
    case 'CUSTOM_EXERCISE_NOT_FOUND':
      return { message: 'This exercise no longer exists.', fields: {} }
  }
  return toAuthFormError<CustomExerciseField>(error, FIELDS)
}
