import { LOAD_TYPES, LOADING_MODES, SET_TYPES } from '@/constants/exercise-catalog'
import { AUTH_REQUEST_TIMEOUT_MS } from '@/services/api/auth'
import { apiClient } from '@/services/api/client'
import type { ApiClient } from '@/services/api/types'
import type { ComparisonOptionRoutine, ComparisonWorkout, ComparisonWorkoutCount, ExerciseComparison, RecordValue } from '@/types/exercise-comparison'

/**
 * The exercise comparison (FIT-55): read-only, every figure from the server. Payloads are checked
 * field by field (like workout-history), so an unexpected answer is an error, never a wrong chart.
 */
const BASE = '/users/me/exercise-comparison'
const options = { timeoutMs: AUTH_REQUEST_TIMEOUT_MS }
export const NO_ROUTINE = 'none'

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const isNullableNumber = (value: unknown): value is number | null => value === null || isNumber(value)
const isString = (value: unknown): value is string => typeof value === 'string'
const isNullableString = (value: unknown): value is string | null => value === null || isString(value)
const isInstant = (value: unknown): value is string => typeof value === 'string' && !Number.isNaN(Date.parse(value))
const isNullableInstant = (value: unknown): value is string | null => value === null || isInstant(value)
const isDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean'
const isOneOf = <T extends string>(values: readonly T[], value: unknown): value is T => typeof value === 'string' && (values as readonly string[]).includes(value)
const isStatus = (value: unknown) => value === null || value === 'new' || value === 'tie' || value === 'initial'

const invalid = (): never => {
  throw new TypeError('Unexpected exercise comparison payload')
}

function check<T>(value: unknown, checks: { [K in keyof T]?: (field: unknown) => boolean }): T {
  if (!isRecord(value)) return invalid()
  for (const [key, test] of Object.entries(checks) as [string, (field: unknown) => boolean][]) if (!test(value[key])) return invalid()
  return value as T
}

const list =
  <T>(parse: (value: unknown) => T) =>
  (value: unknown): value is T[] => {
    if (!Array.isArray(value)) return false
    value.forEach(parse)
    return true
  }

function parseRoutine(value: unknown): ComparisonOptionRoutine {
  return check<ComparisonOptionRoutine>(value, {
    routineId: isNullableString,
    name: isString,
    deleted: isBoolean,
    lastPerformedAt: isNullableInstant,
    exercises: list((exercise) => check(exercise, { exerciseKey: isString, name: isString, inRoutine: isBoolean, workouts: isNumber, lastPerformedAt: isNullableInstant })),
  })
}

export function parseComparisonOptions(value: unknown): ComparisonOptionRoutine[] {
  if (!isRecord(value) || !Array.isArray(value.routines)) return invalid()
  return value.routines.map(parseRoutine)
}

const recordValue = (value: unknown) => value === null || (isRecord(value) && isNumber(value.value) && isString(value.sessionId) && isInstant(value.startedAt))
const metricChecks = { maxWeightKg: isNullableNumber, completedSets: isNumber, totalReps: isNullableNumber, volumeKg: isNullableNumber, bestE1rmKg: isNullableNumber }

function parseWorkout(value: unknown): ComparisonWorkout {
  const workout = check<ComparisonWorkout>(value, {
    sessionId: isString,
    startedAt: isInstant,
    localStartDate: isDate,
    timeZone: isString,
    routineName: isString,
    sets: list((set) => check(set, { type: (field) => isOneOf(SET_TYPES, field), weightKg: isNullableNumber, reps: isNumber, e1rmKg: isNullableNumber })),
    metrics: (field) => (check(field, metricChecks), true),
    changes: (field) =>
      (check(field, {
        baselineSessionId: isNullableString,
        maxWeightKg: isNullableNumber,
        totalReps: isNullableNumber,
        volumeKg: isNullableNumber,
        bestE1rmKg: isNullableNumber,
        sameWeightReps: (same: unknown) => same === null || (check(same, { weightKg: isNullableNumber, reps: isNumber, previousReps: isNumber, percent: isNullableNumber }), true),
      }),
      true),
    records: (field) =>
      (check(field, {
        maxWeightKg: isStatus,
        bestE1rmKg: isStatus,
        volumeKg: isStatus,
        repsAtWeight: list((entry) => check(entry, { weightKg: isNullableNumber, reps: isNumber, status: (status: unknown) => status === 'new' || status === 'tie' })),
      }),
      true),
  })
  return workout
}

export function parseExerciseComparison(value: unknown): ExerciseComparison {
  return check<ExerciseComparison>(value, {
    routine: (field) => (check(field, { routineId: isNullableString, name: isString, deleted: isBoolean }), true),
    exerciseKey: isString,
    exercise: (field) => field === null || (check(field, { name: isString, loadType: (type: unknown) => isOneOf(LOAD_TYPES, type), loading: (loading: unknown) => isOneOf(LOADING_MODES, loading) }), true),
    workouts: list(parseWorkout),
    records: (field) => (check<Record<string, RecordValue | null>>(field, { maxWeightKg: recordValue, bestE1rmKg: recordValue, maxVolumeKg: recordValue, maxReps: recordValue }), true),
    strength: (field) =>
      field === null ||
      (check(field, {
        metric: (metric: unknown) => metric === 'bestE1rmKg',
        available: isBoolean,
        reason: (reason: unknown) => reason === null || reason === 'bodyweight' || reason === 'single' || reason === 'missing',
        from: isNullableNumber,
        to: isNullableNumber,
        percent: isNullableNumber,
      }),
      true),
    otherConventionWorkouts: isNumber,
  })
}

interface Request {
  signal?: AbortSignal
  client?: ApiClient
}

export function fetchComparisonOptions({ signal, client = apiClient }: Request = {}): Promise<ComparisonOptionRoutine[]> {
  return client.get(`${BASE}/options`, { signal, parse: parseComparisonOptions, ...options })
}

export function fetchExerciseComparison(
  { routineId, exerciseKey, workouts }: { routineId: string | null; exerciseKey: string; workouts: ComparisonWorkoutCount },
  { signal, client = apiClient }: Request = {},
): Promise<ExerciseComparison> {
  return client.get(BASE, { signal, query: { routineId: routineId ?? NO_ROUTINE, exerciseKey, workouts }, parse: parseExerciseComparison, ...options })
}
