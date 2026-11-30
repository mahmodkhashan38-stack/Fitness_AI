import type { Loading, LoadType } from '@/constants/exercise-catalog'
import type { ExercisePoint, HistoryItem, RecordListEntry, SeriesRecords, WeeklySummaryRow } from '@/types/workout-history'
import type { ExerciseSummary, SessionSummary, WorkoutSession } from '@/types/workout-session'

/**
 * Simplified history and analytics for the browser-test API stand-in (FIT-42–44). The real rules
 * (loading factors, rest, record flags, time zones) are covered by the backend tests; this only
 * needs to give the screens realistic, consistent data. Volume here is weight × reps.
 */

const DAY = 86_400_000
const round = (value: number) => Math.round(value * 100) / 100
const ms = (from?: string, to?: string) => (from && to ? Math.max(0, Date.parse(to) - Date.parse(from)) : 0)

export function summarize(session: WorkoutSession): WorkoutSession {
  const exercises = session.exercises.map((exercise) => {
    const done = exercise.sets.filter((set) => set.endedAt !== undefined)
    const working = done.filter((set) => set.type !== 'warmup')
    const weights = working.flatMap((set) => (set.weightKg ? [set.weightKg] : []))
    const reps = working.reduce((sum, set) => sum + (set.reps ?? 0), 0)
    const summary: ExerciseSummary = {
      completedSets: working.length,
      warmupSets: done.length - working.length,
      reps,
      totalReps: exercise.loading === 'unilateral' ? reps * 2 : reps,
      volumeKg: round(working.reduce((sum, set) => sum + (set.weightKg ?? 0) * (set.reps ?? 0), 0)),
      maxWeightKg: weights.length ? Math.max(...weights) : null,
      maxReps: working.length ? Math.max(...working.map((set) => set.reps ?? 0)) : null,
      bestE1rmKg: null,
      activeSetMs: working.reduce((sum, set) => sum + ms(set.startedAt, set.endedAt), 0),
      restMs: 0,
      untimedSets: working.filter((set) => !set.startedAt).length,
    }
    return { ...exercise, summary }
  })
  const total = (key: keyof ExerciseSummary) => exercises.reduce((sum, exercise) => sum + ((exercise.summary[key] as number | null) ?? 0), 0)
  const summary: SessionSummary = {
    durationMs: ms(session.startedAt, session.finishedAt),
    activeSetMs: total('activeSetMs'),
    restMs: 0,
    transitionMs: 0,
    unattributedMs: 0,
    completedSets: total('completedSets'),
    warmupSets: total('warmupSets'),
    totalReps: total('totalReps'),
    volumeKg: round(total('volumeKg')),
    untimedSets: total('untimedSets'),
  }
  return { ...session, exercises, summary }
}

export const historyItem = (session: WorkoutSession): HistoryItem => ({
  id: session.id,
  routineId: session.routineId,
  routineName: session.routineName,
  startedAt: session.startedAt,
  finishedAt: session.finishedAt!,
  timeZone: session.timeZone,
  localStartDate: session.localStartDate,
  exerciseCount: session.exercises.length,
  summary: (session.summary ?? summarize(session).summary)!,
})

const toDate = (time: number) => new Date(time).toISOString().slice(0, 10)
export const mondayOf = (date: string) => {
  const time = Date.parse(`${date}T00:00:00Z`)
  return toDate(time - ((new Date(time).getUTCDay() + 6) % 7) * DAY)
}

export function rangeWeeks(range: string, currentWeek: string, sessions: WorkoutSession[]) {
  const first = sessions.length ? mondayOf(sessions.map((session) => session.localStartDate).sort()[0]!) : currentWeek
  const start = range === 'all' ? (first < currentWeek ? first : currentWeek) : toDate(Date.parse(`${currentWeek}T00:00:00Z`) - (Number(range) - 1) * 7 * DAY)
  const weeks: string[] = []
  for (let time = Date.parse(`${start}T00:00:00Z`); toDate(time) <= currentWeek; time += 7 * DAY) weeks.push(toDate(time))
  return weeks
}

export function currentWeekIn(timeZone: string, now: number) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now))
  return mondayOf(parts)
}

export function weeklyRows(sessions: WorkoutSession[], weeks: string[], currentWeek: string): WeeklySummaryRow[] {
  return weeks.map((weekStart) => {
    const inWeek = sessions.filter((session) => mondayOf(session.localStartDate) === weekStart).map((session) => session.summary!)
    const sum = (key: keyof SessionSummary) => round(inWeek.reduce((total, summary) => total + summary[key], 0))
    return {
      weekStart,
      weekEnd: toDate(Date.parse(`${weekStart}T00:00:00Z`) + 6 * DAY),
      partial: weekStart === currentWeek,
      workouts: inWeek.length,
      durationMs: sum('durationMs'),
      averageDurationMs: inWeek.length ? Math.round(sum('durationMs') / inWeek.length) : null,
      completedSets: sum('completedSets'),
      warmupSets: sum('warmupSets'),
      totalReps: sum('totalReps'),
      volumeKg: sum('volumeKg'),
      activeSetMs: sum('activeSetMs'),
      restMs: sum('restMs'),
      transitionMs: sum('transitionMs'),
      unattributedMs: sum('unattributedMs'),
      untimedSets: sum('untimedSets'),
    }
  })
}

const NO_FLAGS = { maxWeightKg: false, maxReps: false, volumeKg: false, bestE1rmKg: false }
const best = (values: (number | null)[]) => values.reduce<number | null>((top, value) => (value === null || value <= 0 ? top : top === null ? value : Math.max(top, value)), null)

interface Series {
  recordKey: string
  loadType: LoadType
  loading: Loading
  name: string
  records: SeriesRecords
  points: ExercisePoint[]
}

/** One series per exercise + convention, oldest first, from completed sessions. */
export function exerciseSeries(sessions: WorkoutSession[], exerciseKey?: string): Series[] {
  const series = new Map<string, Series>()
  for (const session of [...sessions].sort((a, b) => a.startedAt.localeCompare(b.startedAt))) {
    for (const exercise of session.exercises) {
      if ((exerciseKey && exercise.exerciseKey !== exerciseKey) || !exercise.summary || exercise.summary.completedSets === 0) continue
      const recordKey = `${exercise.exerciseKey}#${exercise.loadType}/${exercise.loading}`
      const entry = series.get(recordKey) ?? { recordKey, loadType: exercise.loadType, loading: exercise.loading, name: exercise.name, records: { maxWeightKg: null, maxReps: null, maxVolumeKg: null, bestE1rmKg: null, maxTotalReps: null }, points: [] }
      const s = exercise.summary
      const previous = entry.records
      const point: ExercisePoint = {
        sessionId: session.id,
        startedAt: session.startedAt,
        localStartDate: session.localStartDate,
        routineName: session.routineName,
        completedSets: s.completedSets,
        reps: s.reps,
        totalReps: s.totalReps,
        maxWeightKg: s.maxWeightKg,
        maxReps: s.maxReps,
        volumeKg: s.volumeKg > 0 ? s.volumeKg : null,
        bestE1rmKg: null,
        newRecords: entry.points.length
          ? { ...NO_FLAGS, maxWeightKg: (s.maxWeightKg ?? 0) > (previous.maxWeightKg ?? 0), maxReps: (s.maxReps ?? 0) > (previous.maxReps ?? 0), volumeKg: s.volumeKg > (previous.maxVolumeKg ?? 0) }
          : NO_FLAGS,
      }
      entry.points.push(point)
      entry.name = exercise.name
      entry.records = {
        maxWeightKg: best([previous.maxWeightKg, s.maxWeightKg]),
        maxReps: best([previous.maxReps, s.maxReps]),
        maxVolumeKg: best([previous.maxVolumeKg, s.volumeKg]),
        bestE1rmKg: null,
        maxTotalReps: best([previous.maxTotalReps, s.totalReps]),
      }
      series.set(recordKey, entry)
    }
  }
  return [...series.values()]
}

export function recordList(sessions: WorkoutSession[]): RecordListEntry[] {
  return exerciseSeries(sessions)
    .map((entry) => ({
      recordKey: entry.recordKey,
      exerciseKey: entry.recordKey.split('#')[0]!,
      name: entry.name,
      loadType: entry.loadType,
      loading: entry.loading,
      workouts: entry.points.length,
      lastPerformedAt: entry.points[entry.points.length - 1]!.startedAt,
      ...entry.records,
    }))
    .sort((a, b) => b.lastPerformedAt.localeCompare(a.lastPerformedAt))
}

export function exerciseWeekRows(entry: Series, weeks: string[], currentWeek: string) {
  return weeks.map((weekStart) => {
    const points = entry.points.filter((point) => mondayOf(point.localStartDate) === weekStart)
    const sum = (values: (number | null)[]) => (values.some((value) => value !== null) ? round(values.reduce<number>((total, value) => total + (value ?? 0), 0)) : null)
    return {
      weekStart,
      partial: weekStart === currentWeek,
      workouts: points.length,
      maxWeightKg: best(points.map((point) => point.maxWeightKg)),
      totalReps: sum(points.map((point) => point.totalReps)),
      volumeKg: sum(points.map((point) => point.volumeKg)),
      bestE1rmKg: null,
      newRecords: {
        maxWeightKg: points.some((point) => point.newRecords.maxWeightKg),
        maxReps: points.some((point) => point.newRecords.maxReps),
        volumeKg: points.some((point) => point.newRecords.volumeKg),
        bestE1rmKg: false,
      },
    }
  })
}
