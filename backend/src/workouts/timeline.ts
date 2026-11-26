/**
 * Workout session timeline rules and summary (FIT-30, WM-1). Pure functions over plain data, used
 * by the WorkoutSession schema (every save) and by the session endpoints (WM-10).
 *
 * Time model (docs/workout-architecture.md, "Timers"):
 * - A set is *timed* (start and end), *untimed* (end only: logged without the set timer), *running*
 *   (start only) or *not done* (neither).
 * - The workout duration (finish − start) is split, without overlap, into:
 *     active set time  the sum of timed set intervals
 *     rest             from a set's end to the start of the next set of the same exercise
 *     transition       before the first set, between exercises and after the last set
 *     unattributed     the time leading up to an untimed set: its start is unknown, so this time
 *                      can't be split into set and rest (never counted as 0 s of set time)
 *   active + rest + transition + unattributed = duration, always.
 * - The rest countdown's pause, skip and ±time change only the countdown, never recorded rest.
 */
import { estimatedOneRepMax, loadingConvention, WORKOUT_LIMITS, type Loading, type LoadType, type SessionStatus, type SetType } from './rules.js'

export interface TimelineSet {
  setId: string
  type: SetType
  weightKg?: number | null
  reps?: number | null
  startedAt?: Date | null
  endedAt?: Date | null
}

export interface TimelineExercise {
  itemId: string
  loadType: LoadType
  loading: Loading
  sets: TimelineSet[]
}

export interface TimelineRestTimer {
  afterSetId: string
  startedAt: Date
  pausedAt?: Date | null
  dismissedAt?: Date | null
}

export interface TimelineSession {
  status: SessionStatus
  startedAt: Date
  finishedAt?: Date | null
  exercises: TimelineExercise[]
  restTimer?: TimelineRestTimer | null
}

export interface ExerciseSummary {
  /** Completed working (normal) sets. */
  completedSets: number
  warmupSets: number
  /** Working-set repetitions as entered: performed, per arm (paired) or per side (unilateral). */
  reps: number
  /** Working-set repetitions with both sides of unilateral sets counted (reps × totalRepsFactor); paired stays per arm. */
  totalReps: number
  /**
   * Σ weight × reps × volumeFactor over working sets with a recorded weight; for bodyweight exercises
   * only the added weight counts, never body mass.
   */
  volumeKg: number
  /** Heaviest entered working-set weight with at least one repetition (as entered, never multiplied); null if none. */
  maxWeightKg: number | null
  /** Most repetitions (as entered) in one working set; null if no working set. */
  maxReps: number | null
  /** Best estimated 1RM from the entered weight and reps (external load only; never bodyweight); null if none qualifies. */
  bestE1rmKg: number | null
  /** Timed set intervals of this exercise, warm-ups included. */
  activeSetMs: number
  /** Rest between consecutive sets of this exercise. */
  restMs: number
  /** Completed sets logged without the set timer (their duration is unknown). */
  untimedSets: number
}

export interface SessionSummary {
  durationMs: number
  activeSetMs: number
  restMs: number
  transitionMs: number
  unattributedMs: number
  completedSets: number
  warmupSets: number
  /** Σ of the exercises' totalReps (working sets): paired exercises count reps per arm, unilateral both sides. */
  totalReps: number
  volumeKg: number
  untimedSets: number
}

const time = (value: Date | null | undefined): number | null => (value instanceof Date ? value.getTime() : null)
const isDone = (set: TimelineSet) => set.endedAt instanceof Date
const isRunning = (set: TimelineSet) => set.startedAt instanceof Date && !(set.endedAt instanceof Date)

/**
 * Every violated rule, as `path: message` (empty when valid). `now` is the server's clock; client
 * timestamps may be ahead of it by at most WORKOUT_LIMITS.clockSkewMs.
 */
export function timelineProblems(session: TimelineSession, now: Date = new Date()): string[] {
  const problems: string[] = []
  const start = session.startedAt.getTime()
  const latest = now.getTime() + WORKOUT_LIMITS.clockSkewMs
  const finish = time(session.finishedAt)
  const inWindow = (value: number) => value >= start && value <= latest

  if (start > latest) problems.push('startedAt: is in the future')
  if (session.status === 'completed' && finish === null) problems.push('finishedAt: is required for a completed workout')
  if (session.status === 'active' && finish !== null) problems.push('finishedAt: must be empty while the workout is active')
  if (finish !== null) {
    if (!inWindow(finish)) problems.push('finishedAt: is outside the workout')
    else if (finish - start > WORKOUT_LIMITS.workoutMaxDurationMs) problems.push('finishedAt: the workout is longer than 12 hours')
  }

  type Interval = { path: string; start: number; end: number | null; timed: boolean }
  const intervals: Interval[] = []
  session.exercises.forEach((exercise, e) => {
    exercise.sets.forEach((set, s) => {
      const path = `exercises.${e}.sets.${s}`
      const begin = time(set.startedAt)
      const end = time(set.endedAt)
      if (begin !== null && !inWindow(begin)) problems.push(`${path}.startedAt: is outside the workout`)
      if (end !== null && !inWindow(end)) problems.push(`${path}.endedAt: is outside the workout`)
      if (begin !== null && end !== null) {
        if (end < begin) problems.push(`${path}.endedAt: is before the set started`)
        else if (end - begin > WORKOUT_LIMITS.setMaxDurationMs) problems.push(`${path}: the set is longer than 60 minutes`)
      }
      if (end !== null && (set.reps === null || set.reps === undefined)) problems.push(`${path}.reps: is required for a completed set`)
      if (finish !== null && end !== null && end > finish) problems.push(`${path}.endedAt: is after the workout finished`)
      if (begin !== null || end !== null) intervals.push({ path, start: begin ?? end!, end, timed: begin !== null })
    })
  })

  const running = intervals.filter((interval) => interval.end === null)
  if (running.length > 1) problems.push(`${running[1]!.path}: another set is already running`)
  if (running.length > 0 && session.status === 'completed') problems.push(`${running[0]!.path}: a completed workout can't have a running set`)

  // Timed intervals (and running sets) must not overlap; an untimed set's end must not fall inside one.
  const sorted = [...intervals].sort((a, b) => a.start - b.start || (a.end ?? Infinity) - (b.end ?? Infinity))
  let previous: Interval | null = null
  for (const current of sorted) {
    if (previous) {
      const previousEnd = previous.end ?? Infinity
      // `current.start` is the start of a timed or running set, or the end of an untimed one.
      if (current.start < previousEnd) problems.push(`${current.path}: overlaps another set`)
    }
    if (current.timed || current.end === null) previous = current
    else if (!previous || (previous.end ?? Infinity) <= current.start) previous = current
  }

  if (session.restTimer) {
    const after = session.exercises.flatMap((exercise) => exercise.sets).find((set) => set.setId === session.restTimer!.afterSetId)
    const rest = session.restTimer
    if (session.status === 'completed') problems.push('restTimer: must be cleared when the workout is completed')
    if (!after || !isDone(after)) problems.push('restTimer.afterSetId: must be a completed set')
    else if (rest.startedAt.getTime() !== after.endedAt!.getTime()) problems.push('restTimer.startedAt: must be the end of that set')
    for (const key of ['pausedAt', 'dismissedAt'] as const) {
      const value = time(rest[key])
      if (value !== null && (value < rest.startedAt.getTime() || value > latest)) problems.push(`restTimer.${key}: is outside the rest period`)
    }
  }
  return problems
}

/** At most one set may be running; returns it (exercise and set index), or null. */
export function runningSet(session: Pick<TimelineSession, 'exercises'>): { exercise: number; set: number } | null {
  for (const [e, exercise] of session.exercises.entries()) {
    const s = exercise.sets.findIndex(isRunning)
    if (s >= 0) return { exercise: e, set: s }
  }
  return null
}

function emptyExerciseSummary(): ExerciseSummary {
  return { completedSets: 0, warmupSets: 0, reps: 0, totalReps: 0, volumeKg: 0, maxWeightKg: null, maxReps: null, bestE1rmKg: null, activeSetMs: 0, restMs: 0, untimedSets: 0 }
}

const roundKg = (value: number) => Math.round(value * 100) / 100

/**
 * Summaries of a session whose timeline is valid (see timelineProblems) and finished: per exercise
 * (same order as `session.exercises`) and for the whole workout. Not-done and running sets don't count.
 */
export function summarizeSession(session: TimelineSession & { finishedAt: Date }): { session: SessionSummary; exercises: ExerciseSummary[] } {
  const perExercise = session.exercises.map(emptyExerciseSummary)
  const done: { exercise: number; set: TimelineSet; key: number; end: number; timed: boolean }[] = []

  session.exercises.forEach((exercise, e) => {
    const summary = perExercise[e]!
    const { volumeFactor, totalRepsFactor } = loadingConvention(exercise.loading, exercise.loadType)
    for (const set of exercise.sets) {
      if (!isDone(set)) continue
      const reps = set.reps ?? 0
      const begin = time(set.startedAt)
      const end = set.endedAt!.getTime()
      done.push({ exercise: e, set, key: begin ?? end, end, timed: begin !== null })
      if (begin === null) summary.untimedSets += 1
      else summary.activeSetMs += end - begin
      if (set.type === 'warmup') {
        summary.warmupSets += 1
        continue
      }
      summary.completedSets += 1
      summary.reps += reps
      summary.totalReps += reps * totalRepsFactor
      summary.maxReps = Math.max(summary.maxReps ?? 0, reps)
      const weight = set.weightKg
      if (weight !== null && weight !== undefined) {
        summary.volumeKg = roundKg(summary.volumeKg + weight * reps * volumeFactor)
        if (reps >= 1 && weight > 0) summary.maxWeightKg = Math.max(summary.maxWeightKg ?? 0, weight)
        if (exercise.loadType === 'external') {
          const e1rm = estimatedOneRepMax(weight, reps)
          if (e1rm !== null) summary.bestE1rmKg = Math.max(summary.bestE1rmKg ?? 0, e1rm)
        }
      }
    }
  })

  // Walk the done sets in time order and split the workout into its four kinds of time.
  done.sort((a, b) => a.key - b.key || a.end - b.end)
  let cursor = session.startedAt.getTime()
  let previousExercise: number | null = null
  let restMs = 0
  let transitionMs = 0
  let unattributedMs = 0
  for (const entry of done) {
    if (entry.timed) {
      const gap = Math.max(0, entry.key - cursor)
      if (previousExercise === entry.exercise) {
        restMs += gap
        perExercise[entry.exercise]!.restMs += gap
      } else {
        transitionMs += gap
      }
    } else {
      unattributedMs += Math.max(0, entry.end - cursor)
    }
    cursor = Math.max(cursor, entry.end)
    previousExercise = entry.exercise
  }
  const finish = session.finishedAt.getTime()
  transitionMs += Math.max(0, finish - cursor)

  const activeSetMs = perExercise.reduce((sum, summary) => sum + summary.activeSetMs, 0)
  return {
    exercises: perExercise,
    session: {
      durationMs: finish - session.startedAt.getTime(),
      activeSetMs,
      restMs,
      transitionMs,
      unattributedMs,
      completedSets: perExercise.reduce((sum, summary) => sum + summary.completedSets, 0),
      warmupSets: perExercise.reduce((sum, summary) => sum + summary.warmupSets, 0),
      totalReps: perExercise.reduce((sum, summary) => sum + summary.totalReps, 0),
      volumeKg: roundKg(perExercise.reduce((sum, summary) => sum + summary.volumeKg, 0)),
      untimedSets: perExercise.reduce((sum, summary) => sum + summary.untimedSets, 0),
    },
  }
}
