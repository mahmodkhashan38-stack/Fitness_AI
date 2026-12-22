/**
 * Workout history analytics (FIT-43, FIT-44): pure functions over the summaries stored when a
 * workout was completed. Nothing here is stored; deleting a workout simply leaves it out of the
 * next calculation, so records and weekly figures are always consistent with the history.
 *
 * Weeks (docs/workout-architecture.md, "Weekly analytics"): Monday to Sunday of the workout's own
 * `localStartDate`, the calendar day where it was started. Week arithmetic is calendar arithmetic
 * on those dates (UTC date math), so daylight-saving changes and later moves between time zones
 * never move a workout to another week.
 *
 * Working-set figures come from the exercise summaries, which already leave warm-ups out and apply
 * the loading factor to volume (FIT-31). A week or workout without data is null ("no data"), never
 * zero strength; counts (workouts, sets) are true zeros.
 */
import { recordKey, type Loading, type LoadType } from './rules.js'
import type { ExerciseSummary, SessionSummary } from './timeline.js'

const DAY_MS = 86_400_000
export const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/

const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY_MS
const fromDayNumber = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10)

export function addDays(date: string, days: number): string {
  return fromDayNumber(dayNumber(date) + days)
}

/** The Monday of a calendar date's week. */
export function mondayOf(date: string): string {
  const day = dayNumber(date)
  // 1970-01-01 was a Thursday: (day + 3) mod 7 is 0 on Mondays.
  return fromDayNumber(day - (((day + 3) % 7) + 7) % 7)
}

/** Every Monday from the week of `from` to the week of `to`, oldest first. */
export function weeksBetween(from: string, to: string): string[] {
  const first = dayNumber(mondayOf(from))
  const last = dayNumber(mondayOf(to))
  const weeks: string[] = []
  for (let day = first; day <= last; day += 7) weeks.push(fromDayNumber(day))
  return weeks
}

export type WeekRange = 4 | 8 | 12 | 'all'
export const WEEK_RANGES = ['4', '8', '12', 'all'] as const

/**
 * The weeks a range covers, counted back from the current week (its Monday). "All" starts at the
 * week of the first workout and is never truncated.
 */
export function rangeWeeks(range: WeekRange, currentWeek: string, firstWorkoutDate: string | null): string[] {
  if (range === 'all') return weeksBetween(firstWorkoutDate && firstWorkoutDate < currentWeek ? firstWorkoutDate : currentWeek, currentWeek)
  return weeksBetween(addDays(currentWeek, -7 * (range - 1)), currentWeek)
}

// ---------------------------------------------------------------------------------------------
// Weekly summary (FIT-44)

export interface WeeklySource {
  localStartDate: string
  summary: Pick<SessionSummary, 'durationMs' | 'activeSetMs' | 'restMs' | 'transitionMs' | 'unattributedMs' | 'completedSets' | 'warmupSets' | 'totalReps' | 'volumeKg' | 'untimedSets'>
}

export interface WeeklySummaryRow {
  /** Monday (local date of the workouts). */
  weekStart: string
  /** Sunday. */
  weekEnd: string
  /** The current week: "so far". */
  partial: boolean
  workouts: number
  durationMs: number
  /** Null for a week without workouts (no average, not 0). */
  averageDurationMs: number | null
  completedSets: number
  warmupSets: number
  totalReps: number
  volumeKg: number
  activeSetMs: number
  restMs: number
  transitionMs: number
  /** Time around sets logged without the timer: unknown, shown on its own, never added to set time or rest. */
  unattributedMs: number
  untimedSets: number
}

const round2 = (value: number) => Math.round(value * 100) / 100

export function weeklySummary(sessions: readonly WeeklySource[], weeks: readonly string[], currentWeek: string): WeeklySummaryRow[] {
  const rows = new Map(
    weeks.map((weekStart) => [
      weekStart,
      {
        weekStart,
        weekEnd: addDays(weekStart, 6),
        partial: weekStart === currentWeek,
        workouts: 0,
        durationMs: 0,
        averageDurationMs: null as number | null,
        completedSets: 0,
        warmupSets: 0,
        totalReps: 0,
        volumeKg: 0,
        activeSetMs: 0,
        restMs: 0,
        transitionMs: 0,
        unattributedMs: 0,
        untimedSets: 0,
      },
    ]),
  )
  for (const session of sessions) {
    const row = rows.get(mondayOf(session.localStartDate))
    if (!row) continue
    const summary = session.summary
    row.workouts += 1
    row.durationMs += summary.durationMs
    row.completedSets += summary.completedSets
    row.warmupSets += summary.warmupSets
    row.totalReps += summary.totalReps
    row.volumeKg = round2(row.volumeKg + summary.volumeKg)
    row.activeSetMs += summary.activeSetMs
    row.restMs += summary.restMs
    row.transitionMs += summary.transitionMs
    row.unattributedMs += summary.unattributedMs
    row.untimedSets += summary.untimedSets
  }
  for (const row of rows.values()) row.averageDurationMs = row.workouts > 0 ? Math.round(row.durationMs / row.workouts) : null
  return [...rows.values()]
}

// ---------------------------------------------------------------------------------------------
// Exercise progress (FIT-43) and weekly exercise trends (FIT-44)

/** One exercise of one completed workout, as read from the history (its stored snapshot and summary). */
export interface ExerciseSessionSource {
  sessionId: string
  startedAt: Date
  localStartDate: string
  routineName: string
  exerciseKey: string
  name: string
  loadType: LoadType
  loading: Loading
  summary: Pick<ExerciseSummary, 'completedSets' | 'warmupSets' | 'reps' | 'totalReps' | 'volumeKg' | 'maxWeightKg' | 'maxReps' | 'bestE1rmKg'>
}

export interface ExercisePoint {
  sessionId: string
  startedAt: string
  localStartDate: string
  routineName: string
  completedSets: number
  /** Working-set reps as entered and total reps (unilateral: both sides). Null without working sets. */
  reps: number | null
  totalReps: number | null
  /** Null when there is no weight (bodyweight without added load): never 0 kg. */
  maxWeightKg: number | null
  maxReps: number | null
  volumeKg: number | null
  /** External load only; always labelled an estimate. */
  bestE1rmKg: number | null
  /** Which records this workout set (beat the best before it). */
  newRecords: RecordFlags
}

export interface RecordFlags {
  maxWeightKg: boolean
  maxReps: boolean
  volumeKg: boolean
  bestE1rmKg: boolean
}

const NO_FLAGS: RecordFlags = { maxWeightKg: false, maxReps: false, volumeKg: false, bestE1rmKg: false }

const positiveOrNull = (value: number | null | undefined) => (typeof value === 'number' && value > 0 ? value : null)

export type WorkingMetrics = Pick<ExercisePoint, 'completedSets' | 'reps' | 'totalReps' | 'maxWeightKg' | 'maxReps' | 'volumeKg' | 'bestE1rmKg'>

/**
 * One workout's working-set figures of an exercise, from its stored summary: counts are true zeros;
 * strength values without data are null ("no data"), never 0 kg; the estimated 1RM only for external
 * load (FIT-43; reused by the exercise comparison, FIT-55).
 */
export function workingMetrics(loadType: LoadType, s: ExerciseSessionSource['summary']): WorkingMetrics {
  const hasWorkingSets = s.completedSets > 0
  return {
    completedSets: s.completedSets,
    reps: hasWorkingSets ? s.reps : null,
    totalReps: hasWorkingSets ? s.totalReps : null,
    maxWeightKg: positiveOrNull(s.maxWeightKg),
    maxReps: hasWorkingSets ? s.maxReps : null,
    volumeKg: positiveOrNull(s.volumeKg),
    bestE1rmKg: loadType === 'external' ? positiveOrNull(s.bestE1rmKg) : null,
  }
}

function pointOf(source: ExerciseSessionSource): Omit<ExercisePoint, 'newRecords'> {
  return {
    sessionId: source.sessionId,
    startedAt: source.startedAt.toISOString(),
    localStartDate: source.localStartDate,
    routineName: source.routineName,
    ...workingMetrics(source.loadType, source.summary),
  }
}

export interface ExerciseSeries {
  /** exercise + load type + loading: one series per convention, never joined (FIT-31). */
  recordKey: string
  loadType: LoadType
  loading: Loading
  /** All-time records of this series. */
  records: { maxWeightKg: number | null; maxReps: number | null; maxVolumeKg: number | null; bestE1rmKg: number | null; maxTotalReps: number | null }
  /** Every workout with this exercise, oldest first, with the records each one set. */
  points: ExercisePoint[]
}

const chronological = (a: ExerciseSessionSource, b: ExerciseSessionSource) =>
  a.localStartDate.localeCompare(b.localStartDate) || a.startedAt.getTime() - b.startedAt.getTime() || a.sessionId.localeCompare(b.sessionId)

/**
 * The exercise's workouts grouped into series by convention, each with its all-time records and,
 * per workout, which record it set (a value above every earlier one; the first workout sets none,
 * there is nothing to beat yet).
 */
export function exerciseSeries(sources: readonly ExerciseSessionSource[]): ExerciseSeries[] {
  const byKey = new Map<string, ExerciseSeries>()
  for (const source of [...sources].sort(chronological)) {
    const key = recordKey(source.exerciseKey, source.loadType, source.loading)
    const series = byKey.get(key) ?? {
      recordKey: key,
      loadType: source.loadType,
      loading: source.loading,
      records: { maxWeightKg: null, maxReps: null, maxVolumeKg: null, bestE1rmKg: null, maxTotalReps: null },
      points: [],
    }
    const point = pointOf(source)
    const best = series.records
    const beats = (value: number | null, record: number | null) => value !== null && record !== null && value > record
    const newRecords: RecordFlags =
      series.points.length === 0
        ? NO_FLAGS
        : {
            maxWeightKg: beats(point.maxWeightKg, best.maxWeightKg),
            maxReps: beats(point.maxReps, best.maxReps),
            volumeKg: beats(point.volumeKg, best.maxVolumeKg),
            bestE1rmKg: beats(point.bestE1rmKg, best.bestE1rmKg),
          }
    const max = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b))
    series.records = {
      maxWeightKg: max(best.maxWeightKg, point.maxWeightKg),
      maxReps: max(best.maxReps, point.maxReps),
      maxVolumeKg: max(best.maxVolumeKg, point.volumeKg),
      bestE1rmKg: max(best.bestE1rmKg, point.bestE1rmKg),
      maxTotalReps: max(best.maxTotalReps, positiveOrNull(point.totalReps)),
    }
    series.points.push({ ...point, newRecords })
    byKey.set(key, series)
  }
  return [...byKey.values()]
}

export interface ExerciseWeek {
  weekStart: string
  partial: boolean
  /** Workouts with this exercise that week (a true count). */
  workouts: number
  /** Null for a week without this exercise: a gap in the chart, never 0. */
  maxWeightKg: number | null
  totalReps: number | null
  volumeKg: number | null
  bestE1rmKg: number | null
  /** A record was set this week (PR markers). */
  newRecords: RecordFlags
}

/** One series' workouts as weeks (FIT-44): weekly maxima and totals, null for empty weeks. */
export function exerciseWeeks(series: ExerciseSeries, weeks: readonly string[], currentWeek: string): ExerciseWeek[] {
  const rows = new Map<string, ExerciseWeek>(
    weeks.map((weekStart) => [weekStart, { weekStart, partial: weekStart === currentWeek, workouts: 0, maxWeightKg: null, totalReps: null, volumeKg: null, bestE1rmKg: null, newRecords: { ...NO_FLAGS } }]),
  )
  const max = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b))
  const sum = (a: number | null, b: number | null) => (b === null ? a : round2((a ?? 0) + b))
  for (const point of series.points) {
    const row = rows.get(mondayOf(point.localStartDate))
    if (!row) continue
    row.workouts += 1
    row.maxWeightKg = max(row.maxWeightKg, point.maxWeightKg)
    row.totalReps = sum(row.totalReps, point.totalReps)
    row.volumeKg = sum(row.volumeKg, point.volumeKg)
    row.bestE1rmKg = max(row.bestE1rmKg, point.bestE1rmKg)
    for (const flag of Object.keys(NO_FLAGS) as (keyof RecordFlags)[]) row.newRecords[flag] ||= point.newRecords[flag]
  }
  return [...rows.values()]
}
