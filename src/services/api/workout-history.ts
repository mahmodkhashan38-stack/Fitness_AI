import { LOAD_TYPES, LOADING_MODES, SET_TYPES } from '@/constants/exercise-catalog'
import { AUTH_REQUEST_TIMEOUT_MS } from '@/services/api/auth'
import { apiClient } from '@/services/api/client'
import type { ApiClient } from '@/services/api/types'
import type {
  ExercisePoint,
  ExerciseProgress,
  ExerciseSeries,
  ExerciseWeek,
  ExerciseWeekly,
  HistoryItem,
  HistoryPage,
  RecordFlags,
  RecordListEntry,
  SeriesRecords,
  WeekRange,
  WeeklyAnalytics,
  WeeklySummaryRow,
} from '@/types/workout-history'
import type { SessionSummary } from '@/types/workout-session'

/**
 * Workout history, exercise progress, records and weekly analytics (FIT-42–44): read-only views of
 * the signed-in user's completed workouts, plus deleting a history entry. Every figure comes from
 * the server (worked out from the stored summaries); the client only formats them.
 */
const SESSIONS = '/users/me/workout-sessions'
const options = { timeoutMs: AUTH_REQUEST_TIMEOUT_MS }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const isNullableNumber = (value: unknown): value is number | null => value === null || isNumber(value)
const isString = (value: unknown): value is string => typeof value === 'string'
const isDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
const isInstant = (value: unknown): value is string => typeof value === 'string' && !Number.isNaN(Date.parse(value))
const isOneOf = <T extends string>(values: readonly T[], value: unknown): value is T => typeof value === 'string' && (values as readonly string[]).includes(value)

const invalid = (): never => {
  throw new TypeError('Unexpected workout history payload')
}

function pickChecked<T>(value: unknown, checks: { [K in keyof T]: (field: unknown) => boolean }): T {
  if (!isRecord(value)) return invalid()
  const result: Record<string, unknown> = {}
  for (const [key, check] of Object.entries(checks) as [string, (field: unknown) => boolean][]) {
    if (!check(value[key])) return invalid()
    result[key] = value[key]
  }
  return result as T
}

const summaryChecks: { [K in keyof SessionSummary]: (field: unknown) => boolean } = {
  durationMs: isNumber,
  activeSetMs: isNumber,
  restMs: isNumber,
  transitionMs: isNumber,
  unattributedMs: isNumber,
  completedSets: isNumber,
  warmupSets: isNumber,
  totalReps: isNumber,
  volumeKg: isNumber,
  untimedSets: isNumber,
}

function parseHistoryItem(value: unknown): HistoryItem {
  const item = pickChecked<Omit<HistoryItem, 'summary'>>(value, {
    id: isString,
    routineId: (field) => field === null || isString(field),
    routineName: isString,
    startedAt: isInstant,
    finishedAt: isInstant,
    timeZone: isString,
    localStartDate: isDate,
    exerciseCount: isNumber,
  })
  return { ...item, summary: pickChecked<SessionSummary>((value as Record<string, unknown>).summary, summaryChecks) }
}

export function parseHistoryPage(value: unknown): HistoryPage {
  if (!isRecord(value) || !Array.isArray(value.sessions) || !(value.nextCursor === null || isString(value.nextCursor))) return invalid()
  return { sessions: value.sessions.map(parseHistoryItem), nextCursor: value.nextCursor }
}

const flagChecks: { [K in keyof RecordFlags]: (field: unknown) => boolean } = {
  maxWeightKg: (field) => typeof field === 'boolean',
  maxReps: (field) => typeof field === 'boolean',
  volumeKg: (field) => typeof field === 'boolean',
  bestE1rmKg: (field) => typeof field === 'boolean',
}
const recordChecks: { [K in keyof SeriesRecords]: (field: unknown) => boolean } = {
  maxWeightKg: isNullableNumber,
  maxReps: isNullableNumber,
  maxVolumeKg: isNullableNumber,
  bestE1rmKg: isNullableNumber,
  maxTotalReps: isNullableNumber,
}

function parsePoint(value: unknown): ExercisePoint {
  const point = pickChecked<Omit<ExercisePoint, 'newRecords'>>(value, {
    sessionId: isString,
    startedAt: isInstant,
    localStartDate: isDate,
    routineName: isString,
    completedSets: isNumber,
    reps: isNullableNumber,
    totalReps: isNullableNumber,
    maxWeightKg: isNullableNumber,
    maxReps: isNullableNumber,
    volumeKg: isNullableNumber,
    bestE1rmKg: isNullableNumber,
  })
  return { ...point, newRecords: pickChecked<RecordFlags>((value as Record<string, unknown>).newRecords, flagChecks) }
}

function parseSeriesHead(value: unknown): Pick<ExerciseSeries, 'recordKey' | 'loadType' | 'loading' | 'records'> {
  if (!isRecord(value) || !isString(value.recordKey) || !isOneOf(LOAD_TYPES, value.loadType) || !isOneOf(LOADING_MODES, value.loading)) return invalid()
  return { recordKey: value.recordKey, loadType: value.loadType, loading: value.loading, records: pickChecked<SeriesRecords>(value.records, recordChecks) }
}

export function parseExerciseProgress(value: unknown): ExerciseProgress {
  if (!isRecord(value) || !isString(value.exerciseKey) || !(value.name === null || isString(value.name)) || !Array.isArray(value.series)) return invalid()
  const { previous } = value
  let parsedPrevious: ExerciseProgress['previous'] = null
  if (previous !== null) {
    if (!isRecord(previous) || !isString(previous.sessionId) || !isInstant(previous.startedAt) || !isOneOf(LOAD_TYPES, previous.loadType) || !isOneOf(LOADING_MODES, previous.loading) || !Array.isArray(previous.sets)) {
      return invalid()
    }
    parsedPrevious = {
      sessionId: previous.sessionId,
      startedAt: previous.startedAt,
      loadType: previous.loadType,
      loading: previous.loading,
      sets: previous.sets.map((set: unknown) => {
        if (!isRecord(set) || !isOneOf(SET_TYPES, set.type) || !isNumber(set.reps) || !(set.weightKg === undefined || isNumber(set.weightKg))) return invalid()
        return { type: set.type, reps: set.reps, ...(set.weightKg !== undefined ? { weightKg: set.weightKg } : {}) }
      }),
    }
  }
  return {
    exerciseKey: value.exerciseKey,
    name: value.name,
    series: value.series.map((entry: unknown) => {
      if (!isRecord(entry) || !Array.isArray(entry.points)) return invalid()
      const points = entry.points.map(parsePoint)
      const total = entry.totalPoints
      return { ...parseSeriesHead(entry), points, totalPoints: typeof total === 'number' && Number.isInteger(total) && total >= points.length ? total : points.length }
    }),
    previous: parsedPrevious,
  }
}

function parseRecordEntry(value: unknown): RecordListEntry {
  const head = pickChecked<Pick<RecordListEntry, 'recordKey' | 'exerciseKey' | 'name' | 'workouts' | 'lastPerformedAt'>>(value, {
    recordKey: isString,
    exerciseKey: isString,
    name: isString,
    workouts: isNumber,
    lastPerformedAt: isInstant,
  })
  const record = value as Record<string, unknown>
  if (!isOneOf(LOAD_TYPES, record.loadType) || !isOneOf(LOADING_MODES, record.loading)) return invalid()
  return { ...head, loadType: record.loadType, loading: record.loading, ...pickChecked<SeriesRecords>(value, recordChecks) }
}

const rowChecks: { [K in keyof WeeklySummaryRow]: (field: unknown) => boolean } = {
  weekStart: isDate,
  weekEnd: isDate,
  partial: (field) => typeof field === 'boolean',
  workouts: isNumber,
  durationMs: isNumber,
  averageDurationMs: isNullableNumber,
  completedSets: isNumber,
  warmupSets: isNumber,
  totalReps: isNumber,
  volumeKg: isNumber,
  activeSetMs: isNumber,
  restMs: isNumber,
  transitionMs: isNumber,
  unattributedMs: isNumber,
  untimedSets: isNumber,
}

const isRange = (value: unknown): value is WeekRange => value === '4' || value === '8' || value === '12' || value === 'all'
/** The API sends the range as 4 | 8 | 12 | 'all'; the app keeps it as text (the URL's form). */
const readRange = (value: unknown): WeekRange => (isNumber(value) && isRange(String(value)) ? (String(value) as WeekRange) : isRange(value) ? value : invalid())

export function parseWeeklyAnalytics(value: unknown): WeeklyAnalytics {
  if (!isRecord(value) || !isDate(value.currentWeek) || !isDate(value.firstWeek) || !Array.isArray(value.weeks)) return invalid()
  return { range: readRange(value.range), currentWeek: value.currentWeek, firstWeek: value.firstWeek, weeks: value.weeks.map((row: unknown) => pickChecked<WeeklySummaryRow>(row, rowChecks)) }
}

function parseExerciseWeek(value: unknown): ExerciseWeek {
  const week = pickChecked<Omit<ExerciseWeek, 'newRecords'>>(value, {
    weekStart: isDate,
    partial: (field) => typeof field === 'boolean',
    workouts: isNumber,
    maxWeightKg: isNullableNumber,
    totalReps: isNullableNumber,
    volumeKg: isNullableNumber,
    bestE1rmKg: isNullableNumber,
  })
  return { ...week, newRecords: pickChecked<RecordFlags>((value as Record<string, unknown>).newRecords, flagChecks) }
}

export function parseExerciseWeekly(value: unknown): ExerciseWeekly {
  if (!isRecord(value) || !isString(value.exerciseKey) || !(value.name === null || isString(value.name)) || !isDate(value.currentWeek) || !isDate(value.firstWeek) || !Array.isArray(value.series)) return invalid()
  return {
    exerciseKey: value.exerciseKey,
    name: value.name,
    range: readRange(value.range),
    currentWeek: value.currentWeek,
    firstWeek: value.firstWeek,
    series: value.series.map((entry: unknown) => {
      const weeks = isRecord(entry) && Array.isArray(entry.weeks) ? entry.weeks : invalid()
      return { ...parseSeriesHead(entry), weeks: weeks.map(parseExerciseWeek) }
    }),
  }
}

type Request = { signal?: AbortSignal; client?: ApiClient }

/** Completed workouts, newest first; pass the previous page's `nextCursor` as `before`. */
export function fetchHistory({ before, limit = 20, signal, client = apiClient }: Request & { before?: string | null; limit?: number } = {}): Promise<HistoryPage> {
  return client.get(SESSIONS, { signal, query: { status: 'completed', limit, before: before ?? undefined }, parse: parseHistoryPage, ...options })
}

/** Deletes a finished workout from the history (an active one is refused, never deleted). */
export async function deleteHistoryEntry(id: string, client: ApiClient = apiClient): Promise<void> {
  await client.delete(`${SESSIONS}/${encodeURIComponent(id)}`, { query: { status: 'completed' }, ...options })
}

export function fetchExerciseProgress(exerciseKey: string, { signal, client = apiClient }: Request = {}): Promise<ExerciseProgress> {
  return client.get(`/users/me/exercise-progress/${encodeURIComponent(exerciseKey)}`, { signal, parse: parseExerciseProgress, ...options })
}

export function fetchExerciseWeekly(exerciseKey: string, range: WeekRange, timeZone: string, { signal, client = apiClient }: Request = {}): Promise<ExerciseWeekly> {
  return client.get(`/users/me/exercise-progress/${encodeURIComponent(exerciseKey)}/weekly`, { signal, query: { range, timeZone }, parse: parseExerciseWeekly, ...options })
}

export function fetchPersonalRecords({ signal, client = apiClient }: Request = {}): Promise<RecordListEntry[]> {
  return client.get('/users/me/personal-records', {
    signal,
    parse: (value) => (isRecord(value) && Array.isArray(value.records) ? value.records.map(parseRecordEntry) : invalid()),
    ...options,
  })
}

export function fetchWeeklyAnalytics(range: WeekRange, timeZone: string, { signal, client = apiClient }: Request = {}): Promise<WeeklyAnalytics> {
  return client.get('/users/me/workout-analytics/weekly', { signal, query: { range, timeZone }, parse: parseWeeklyAnalytics, ...options })
}
