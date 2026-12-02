import { EQUIPMENT, EXERCISE_SOURCES, LOAD_TYPES, LOADING_MODES, MUSCLE_GROUPS, SET_TYPES } from '@/constants/exercise-catalog'
import { AUTH_REQUEST_TIMEOUT_MS, apiErrorCode, toAuthFormError } from '@/services/api/auth'
import { apiClient } from '@/services/api/client'
import { isApiError } from '@/services/api/errors'
import type { ApiClient } from '@/services/api/types'
import type { PlannedSet, RoutineExercise, RoutineInput, RoutineSummary, WorkoutRoutine } from '@/types/workout-routine'

/**
 * The signed-in user's workout routines (FIT-34, WM-5). No user id in any call: the API always
 * uses the session's user. A replacement sends the `revision` it is based on; a stale one is
 * refused with ROUTINE_REVISION_CONFLICT and the current routine (see `routineConflict`).
 */
const PATH = '/users/me/workout-routines'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isOneOf = <T extends string>(values: readonly T[], value: unknown): value is T => typeof value === 'string' && (values as readonly string[]).includes(value)
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const isOptionalString = (value: unknown) => value === undefined || typeof value === 'string'

const invalid = (): never => {
  throw new TypeError('Unexpected workout routine payload')
}

function parseSet(value: unknown): PlannedSet {
  if (!isRecord(value)) return invalid()
  const { setId, type, reps, minReps, maxReps, weightKg } = value
  if (typeof setId !== 'string' || !isOneOf(SET_TYPES, type) || !isCount(minReps) || !isCount(maxReps)) return invalid()
  if (reps !== undefined && !isCount(reps)) return invalid()
  if (weightKg !== undefined && (typeof weightKg !== 'number' || !Number.isFinite(weightKg))) return invalid()
  return { setId, type, ...(reps !== undefined ? { reps } : {}), minReps, maxReps, ...(weightKg !== undefined ? { weightKg } : {}) }
}

function parseExercise(value: unknown): RoutineExercise {
  if (!isRecord(value)) return invalid()
  const { itemId, source, exerciseId, name, muscleGroup, equipment, loadType, loading, restSeconds, notes, sets } = value
  if (
    typeof itemId !== 'string' ||
    !isOneOf(EXERCISE_SOURCES, source) ||
    typeof exerciseId !== 'string' ||
    typeof name !== 'string' ||
    (muscleGroup !== undefined && !isOneOf(MUSCLE_GROUPS, muscleGroup)) ||
    (equipment !== undefined && !isOneOf(EQUIPMENT, equipment)) ||
    !isOneOf(LOAD_TYPES, loadType) ||
    !isOneOf(LOADING_MODES, loading) ||
    !isCount(restSeconds) ||
    !isOptionalString(notes) ||
    !Array.isArray(sets)
  ) {
    return invalid()
  }
  return {
    itemId,
    source,
    exerciseId,
    name,
    ...(muscleGroup !== undefined ? { muscleGroup } : {}),
    ...(equipment !== undefined ? { equipment } : {}),
    loadType,
    loading,
    restSeconds,
    ...(notes !== undefined ? { notes: notes as string } : {}),
    sets: sets.map(parseSet),
  }
}

export function parseRoutine(value: unknown): WorkoutRoutine {
  if (!isRecord(value)) return invalid()
  const { id, name, exercises, revision, lastPerformedAt, createdAt, updatedAt } = value
  if (
    typeof id !== 'string' ||
    typeof name !== 'string' ||
    !Array.isArray(exercises) ||
    !isCount(revision) ||
    !isOptionalString(lastPerformedAt) ||
    typeof createdAt !== 'string' ||
    typeof updatedAt !== 'string'
  ) {
    return invalid()
  }
  return {
    id,
    name,
    exercises: exercises.map(parseExercise),
    revision,
    ...(lastPerformedAt !== undefined ? { lastPerformedAt: lastPerformedAt as string } : {}),
    createdAt,
    updatedAt,
  }
}

function parseSummary(value: unknown): RoutineSummary {
  if (!isRecord(value)) return invalid()
  const { id, name, exerciseCount, revision, lastPerformedAt, updatedAt } = value
  if (typeof id !== 'string' || typeof name !== 'string' || !isCount(exerciseCount) || !isCount(revision) || !isOptionalString(lastPerformedAt) || typeof updatedAt !== 'string') {
    return invalid()
  }
  return { id, name, exerciseCount, revision, ...(lastPerformedAt !== undefined ? { lastPerformedAt: lastPerformedAt as string } : {}), updatedAt }
}

function parseList(value: unknown): RoutineSummary[] {
  if (!isRecord(value) || !Array.isArray(value.routines)) return invalid()
  return value.routines.map(parseSummary)
}

const routinePath = (id: string) => `${PATH}/${encodeURIComponent(id)}`
const options = { timeoutMs: AUTH_REQUEST_TIMEOUT_MS }

/** The user's routines, most recently changed first. */
export function fetchRoutines(request: { signal?: AbortSignal; client?: ApiClient } = {}): Promise<RoutineSummary[]> {
  return (request.client ?? apiClient).get(PATH, { signal: request.signal, parse: parseList, ...options })
}

export function fetchRoutine(id: string, request: { signal?: AbortSignal; client?: ApiClient } = {}): Promise<WorkoutRoutine> {
  return (request.client ?? apiClient).get(routinePath(id), { signal: request.signal, parse: parseRoutine, ...options })
}

export function createRoutine(input: RoutineInput, client: ApiClient = apiClient): Promise<WorkoutRoutine> {
  return client.post(PATH, { body: input, parse: parseRoutine, ...options })
}

/** Replaces the whole routine; `revision` is the one of the routine the changes were made to. */
export function replaceRoutine(id: string, revision: number, input: RoutineInput, client: ApiClient = apiClient): Promise<WorkoutRoutine> {
  return client.put(routinePath(id), { body: { name: input.name, exercises: input.exercises, revision }, parse: parseRoutine, ...options })
}

/** A new, independent copy named "… (copy)". */
export function duplicateRoutine(id: string, client: ApiClient = apiClient): Promise<WorkoutRoutine> {
  return client.post(`${routinePath(id)}/duplicate`, { parse: parseRoutine, ...options })
}

/** Deletes the routine. Workouts started from it keep their own copies. */
export async function deleteRoutine(id: string, client: ApiClient = apiClient): Promise<void> {
  await client.delete(routinePath(id), options)
}

/** The current routine sent with a ROUTINE_REVISION_CONFLICT, or null for any other error. */
export function routineConflict(error: unknown): WorkoutRoutine | null {
  if (!isApiError(error) || apiErrorCode(error) !== 'ROUTINE_REVISION_CONFLICT') return null
  const body = error.body
  if (!isRecord(body) || !isRecord(body.error)) return null
  try {
    return parseRoutine(body.error.current)
  } catch {
    return null
  }
}

export interface RoutineFormError {
  message: string | null
  /** By path, e.g. `name` or `exercises.2.sets.0.maxReps`. */
  fields: Record<string, string>
}

function allFields(error: unknown): Record<string, string> {
  if (!isApiError(error) || !isRecord(error.body) || !isRecord(error.body.error) || !isRecord(error.body.error.fields)) return {}
  return Object.fromEntries(Object.entries(error.body.error.fields).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
}

export function toRoutineFormError(error: unknown): RoutineFormError | null {
  switch (apiErrorCode(error)) {
    case 'VALIDATION_FAILED': {
      const fields = allFields(error)
      return { message: Object.keys(fields).length ? null : 'Check the routine and try again.', fields }
    }
    case 'ROUTINE_REVISION_CONFLICT':
      return { message: 'This routine was changed somewhere else. Review the latest version and try again.', fields: {} }
    case 'ROUTINE_EXERCISE_UNAVAILABLE':
      return { message: 'Some exercises in this routine are no longer available. Replace them, then duplicate the routine.', fields: allFields(error) }
    case 'ROUTINE_LIMIT':
      return { message: 'You’ve reached the routine limit. Delete one to add another.', fields: {} }
    case 'ROUTINE_NOT_FOUND':
      return { message: 'This routine no longer exists.', fields: {} }
  }
  const fallback = toAuthFormError<never>(error, [])
  return fallback ? { message: fallback.message, fields: {} } : null
}
