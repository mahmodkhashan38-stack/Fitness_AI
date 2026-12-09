import { EQUIPMENT, EXERCISE_SOURCES, LOAD_TYPES, LOADING_MODES, MUSCLE_GROUPS, SET_TYPES } from '@/constants/exercise-catalog'
import { AUTH_REQUEST_TIMEOUT_MS, apiErrorCode } from '@/services/api/auth'
import { apiClient } from '@/services/api/client'
import { isApiError } from '@/services/api/errors'
import type { ApiClient } from '@/services/api/types'
import type {
  AutosaveInput,
  AutosaveResult,
  ExerciseContext,
  ExerciseSummary,
  PersonalRecords,
  PlannedTarget,
  RestTimer,
  SessionExercise,
  SessionResponse,
  SessionSet,
  SessionSummary,
  WorkoutSession,
} from '@/types/workout-session'

/**
 * The signed-in user's workout sessions (FIT-39, WM-10). No user id in any call: the API always
 * uses the session's user. Autosave and completion send the `revision` they are based on; a stale
 * one is refused with SESSION_REVISION_CONFLICT and the server's copy (see `sessionConflict`).
 */
const PATH = '/users/me/workout-sessions'

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isOneOf = <T extends string>(values: readonly T[], value: unknown): value is T => typeof value === 'string' && (values as readonly string[]).includes(value)
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const isNullableNumber = (value: unknown): value is number | null => value === null || isNumber(value)
const isInstant = (value: unknown): value is string => typeof value === 'string' && !Number.isNaN(Date.parse(value))
const optional = <T>(value: unknown, check: (value: unknown) => value is T): value is T | undefined => value === undefined || check(value)

const invalid = (): never => {
  throw new TypeError('Unexpected workout session payload')
}

/** Copies only the given keys whose values are defined (keeps the parsed objects free of extras). */
function pick<T extends object>(value: Record<string, unknown>, keys: readonly (keyof T & string)[]): T {
  return Object.fromEntries(keys.filter((key) => value[key] !== undefined).map((key) => [key, value[key]])) as T
}

function parsePlanned(value: unknown): PlannedTarget {
  if (!isRecord(value) || !isCount(value.minReps) || !isCount(value.maxReps) || !optional(value.reps, isCount) || !optional(value.weightKg, isNumber)) return invalid()
  return pick<PlannedTarget>(value, ['reps', 'minReps', 'maxReps', 'weightKg'])
}

function parseSet(value: unknown): SessionSet {
  if (!isRecord(value)) return invalid()
  const { setId, type, planned, weightKg, reps, startedAt, endedAt, restTargetSeconds, corrected } = value
  if (
    typeof setId !== 'string' ||
    !isOneOf(SET_TYPES, type) ||
    !optional(weightKg, isNumber) ||
    !optional(reps, isCount) ||
    !optional(startedAt, isInstant) ||
    !optional(endedAt, isInstant) ||
    !optional(restTargetSeconds, isCount) ||
    typeof corrected !== 'boolean'
  ) {
    return invalid()
  }
  return { ...pick<SessionSet>(value, ['setId', 'type', 'weightKg', 'reps', 'startedAt', 'endedAt', 'restTargetSeconds', 'corrected']), ...(planned !== undefined ? { planned: parsePlanned(planned) } : {}) }
}

const EXERCISE_SUMMARY_COUNTS = ['completedSets', 'warmupSets', 'reps', 'totalReps', 'volumeKg', 'activeSetMs', 'restMs', 'untimedSets'] as const
const EXERCISE_SUMMARY_NULLABLE = ['maxWeightKg', 'maxReps', 'bestE1rmKg'] as const
const SESSION_SUMMARY_COUNTS = ['durationMs', 'activeSetMs', 'restMs', 'transitionMs', 'unattributedMs', 'completedSets', 'warmupSets', 'totalReps', 'volumeKg', 'untimedSets'] as const

function parseExerciseSummary(value: unknown): ExerciseSummary {
  if (!isRecord(value) || !EXERCISE_SUMMARY_COUNTS.every((key) => isNumber(value[key])) || !EXERCISE_SUMMARY_NULLABLE.every((key) => isNullableNumber(value[key]))) return invalid()
  return pick<ExerciseSummary>(value, [...EXERCISE_SUMMARY_COUNTS, ...EXERCISE_SUMMARY_NULLABLE])
}

function parseSessionSummary(value: unknown): SessionSummary {
  if (!isRecord(value) || !SESSION_SUMMARY_COUNTS.every((key) => isNumber(value[key]))) return invalid()
  return pick<SessionSummary>(value, [...SESSION_SUMMARY_COUNTS])
}

function parseExercise(value: unknown): SessionExercise {
  if (!isRecord(value)) return invalid()
  const { itemId, source, exerciseId, exerciseKey, name, muscleGroup, equipment, loadType, loading, restSeconds, notes, sets, summary } = value
  if (
    typeof itemId !== 'string' ||
    !isOneOf(EXERCISE_SOURCES, source) ||
    typeof exerciseId !== 'string' ||
    typeof exerciseKey !== 'string' ||
    typeof name !== 'string' ||
    (muscleGroup !== undefined && !isOneOf(MUSCLE_GROUPS, muscleGroup)) ||
    (equipment !== undefined && !isOneOf(EQUIPMENT, equipment)) ||
    !isOneOf(LOAD_TYPES, loadType) ||
    !isOneOf(LOADING_MODES, loading) ||
    !isCount(restSeconds) ||
    (notes !== undefined && typeof notes !== 'string') ||
    !Array.isArray(sets)
  ) {
    return invalid()
  }
  return {
    ...pick<SessionExercise>(value, ['itemId', 'source', 'exerciseId', 'exerciseKey', 'name', 'muscleGroup', 'equipment', 'loadType', 'loading', 'restSeconds', 'notes']),
    sets: sets.map(parseSet),
    ...(summary !== undefined ? { summary: parseExerciseSummary(summary) } : {}),
  }
}

function parseRestTimer(value: unknown): RestTimer {
  if (!isRecord(value)) return invalid()
  const { afterSetId, startedAt, targetSeconds, adjustSeconds, pausedAt, pausedMs, dismissedAt } = value
  if (typeof afterSetId !== 'string' || !isInstant(startedAt) || !isCount(targetSeconds) || !isNumber(adjustSeconds) || !optional(pausedAt, isInstant) || !isCount(pausedMs) || !optional(dismissedAt, isInstant)) {
    return invalid()
  }
  return pick<RestTimer>(value, ['afterSetId', 'startedAt', 'targetSeconds', 'adjustSeconds', 'pausedAt', 'pausedMs', 'dismissedAt'])
}

export function parseSession(value: unknown): WorkoutSession {
  if (!isRecord(value)) return invalid()
  const { id, routineId, routineName, status, revision, startedAt, finishedAt, timeZone, localStartDate, exercises, restTimer, summary, createdAt, updatedAt } = value
  if (
    typeof id !== 'string' ||
    (routineId !== null && typeof routineId !== 'string') ||
    typeof routineName !== 'string' ||
    (status !== 'active' && status !== 'completed') ||
    !isCount(revision) ||
    !isInstant(startedAt) ||
    !optional(finishedAt, isInstant) ||
    typeof timeZone !== 'string' ||
    typeof localStartDate !== 'string' ||
    !Array.isArray(exercises) ||
    !isInstant(createdAt) ||
    !isInstant(updatedAt)
  ) {
    return invalid()
  }
  return {
    ...pick<WorkoutSession>(value, ['id', 'routineName', 'status', 'revision', 'startedAt', 'finishedAt', 'timeZone', 'localStartDate', 'createdAt', 'updatedAt']),
    routineId: routineId as string | null,
    exercises: exercises.map(parseExercise),
    ...(restTimer !== undefined ? { restTimer: parseRestTimer(restTimer) } : {}),
    ...(summary !== undefined ? { summary: parseSessionSummary(summary) } : {}),
  }
}

function parseRecords(value: unknown): PersonalRecords {
  if (!isRecord(value) || typeof value.recordKey !== 'string' || typeof value.exerciseKey !== 'string' || !isOneOf(LOAD_TYPES, value.loadType) || !isOneOf(LOADING_MODES, value.loading)) return invalid()
  if (!isNullableNumber(value.maxWeightKg) || !isNullableNumber(value.bestE1rmKg) || !isNullableNumber(value.maxReps)) return invalid()
  return pick<PersonalRecords>(value, ['recordKey', 'exerciseKey', 'loadType', 'loading', 'maxWeightKg', 'bestE1rmKg', 'maxReps'])
}

function parseContextEntry(value: unknown): ExerciseContext {
  if (!isRecord(value) || typeof value.exerciseKey !== 'string' || !Array.isArray(value.records)) return invalid()
  const { previous } = value
  let parsed: ExerciseContext['previous'] = null
  if (previous !== null) {
    if (!isRecord(previous) || typeof previous.sessionId !== 'string' || !isInstant(previous.startedAt) || !isOneOf(LOAD_TYPES, previous.loadType) || !isOneOf(LOADING_MODES, previous.loading) || !Array.isArray(previous.sets)) {
      return invalid()
    }
    parsed = {
      sessionId: previous.sessionId,
      startedAt: previous.startedAt,
      loadType: previous.loadType,
      loading: previous.loading,
      sets: previous.sets.map((set: unknown) => {
        if (!isRecord(set) || !isOneOf(SET_TYPES, set.type) || !isCount(set.reps) || !optional(set.weightKg, isNumber)) return invalid()
        return pick<{ type: (typeof SET_TYPES)[number]; weightKg?: number; reps: number }>(set, ['type', 'weightKg', 'reps'])
      }),
    }
  }
  return { exerciseKey: value.exerciseKey, previous: parsed, records: value.records.map(parseRecords) }
}

const parseContext = (value: unknown): ExerciseContext[] => (Array.isArray(value) ? value.map(parseContextEntry) : invalid())

export function parseSessionResponse(value: unknown): SessionResponse {
  if (!isRecord(value) || !isInstant(value.serverNow)) return invalid()
  return { session: parseSession(value.session), context: parseContext(value.context), serverNow: value.serverNow }
}

function parseAutosaveResult(value: unknown): AutosaveResult {
  if (!isRecord(value) || !isCount(value.revision) || !isInstant(value.updatedAt) || !isInstant(value.serverNow)) return invalid()
  return { revision: value.revision, updatedAt: value.updatedAt, serverNow: value.serverNow }
}

const sessionPath = (id: string) => `${PATH}/${encodeURIComponent(id)}`
const options = { timeoutMs: AUTH_REQUEST_TIMEOUT_MS }

export interface StartRequest {
  routineId: string | null
  startKey: string
  clientStartedAt: string
  timeZone: string
}

/** Starts a workout; the same `startKey` always returns the same workout (safe to retry). */
export function startSession(input: StartRequest, client: ApiClient = apiClient): Promise<SessionResponse> {
  return client.post(PATH, { body: input, parse: parseSessionResponse, ...options })
}

/** The active workout, or null when there is none. */
export function fetchActiveSession(request: { signal?: AbortSignal; client?: ApiClient } = {}): Promise<SessionResponse | null> {
  return (request.client ?? apiClient).get(`${PATH}/active`, {
    signal: request.signal,
    parse: (value) => (value === undefined ? null : parseSessionResponse(value)),
    ...options,
  })
}

export function fetchSession(id: string, request: { signal?: AbortSignal; client?: ApiClient } = {}): Promise<SessionResponse> {
  return (request.client ?? apiClient).get(sessionPath(id), { signal: request.signal, parse: parseSessionResponse, ...options })
}

/** Previous performance and records for exercises added during a workout. */
export function fetchExerciseContext(keys: readonly string[], request: { signal?: AbortSignal; client?: ApiClient } = {}): Promise<ExerciseContext[]> {
  return (request.client ?? apiClient).get(`${PATH}/exercise-context`, {
    signal: request.signal,
    query: { keys: keys.join(',') },
    parse: (value) => (isRecord(value) ? parseContext(value.context) : invalid()),
    ...options,
  })
}

export function autosaveSession(id: string, input: AutosaveInput, request: { keepalive?: boolean; client?: ApiClient } = {}): Promise<AutosaveResult> {
  return (request.client ?? apiClient).put(sessionPath(id), { body: input, parse: parseAutosaveResult, keepalive: request.keepalive, ...options })
}

/** A finished workout's corrected exercises and sets (FIT-52): what the client owns, never times of the workout itself. */
export type FinishedEditInput = Omit<AutosaveInput, 'restTimer'>

/**
 * Corrects a finished workout (FIT-52, `PUT …/:id?status=completed`). The server keeps its start,
 * finish and routine and recalculates its summaries; a stale `revision` is SESSION_REVISION_CONFLICT
 * with the server's copy (see `sessionConflict`). Online only: never queued.
 */
export function editFinishedSession(id: string, input: FinishedEditInput, client: ApiClient = apiClient): Promise<SessionResponse> {
  return client.put(sessionPath(id), { body: input, query: { status: 'completed' }, parse: parseSessionResponse, ...options })
}

/** Completes the workout; completing again returns the completed workout. */
export function completeSession(id: string, input: { revision: number; finishedAt: string }, client: ApiClient = apiClient): Promise<SessionResponse> {
  return client.post(`${sessionPath(id)}/complete`, { body: input, parse: parseSessionResponse, ...options })
}

export async function discardSession(id: string, client: ApiClient = apiClient): Promise<void> {
  await client.delete(sessionPath(id), options)
}

/** The server's copy sent with a revision conflict, an already finished workout or a second active workout. */
export function sessionConflict(error: unknown): { code: 'SESSION_REVISION_CONFLICT' | 'SESSION_COMPLETED' | 'ACTIVE_SESSION_EXISTS'; current: WorkoutSession } | null {
  const code = apiErrorCode(error)
  if (code !== 'SESSION_REVISION_CONFLICT' && code !== 'SESSION_COMPLETED' && code !== 'ACTIVE_SESSION_EXISTS') return null
  const body = isApiError(error) ? error.body : undefined
  if (!isRecord(body) || !isRecord(body.error)) return null
  try {
    return { code, current: parseSession(body.error.current) }
  } catch {
    return null
  }
}
