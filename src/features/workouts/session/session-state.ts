/**
 * The active workout's working copy (FIT-40, WM-11): pure operations on a `WorkoutSession` in the
 * API's own shape, so the copy kept on the device and the server's copy compare directly. Every
 * operation returns a new session (or the same one when nothing changes) and keeps the server's
 * timeline rules (FIT-30): at most one running set, no overlapping sets, a set at most 60 minutes,
 * timestamps never before the workout started.
 */
import { ROUTINE_LIMITS, type SetType } from '@/constants/exercise-catalog'
import type { ItemDraft } from '@/features/workouts/routine-draft'
import { adjustRest, dismissRest, pauseRest, resumeRest, startRest } from '@/features/workouts/session/timers'
import type { AutosaveInput, ExerciseContext, ExerciseSummary, SessionExercise, SessionSet, WorkoutSession } from '@/types/workout-session'

export const SET_MAX_DURATION_MS = 60 * 60_000
export const WORKOUT_MAX_DURATION_MS = 12 * 60 * 60_000

const iso = (value: number) => new Date(value).toISOString()
const time = (value: string | undefined) => (value === undefined ? null : Date.parse(value))
const newId = () => crypto.randomUUID()

const isDone = (set: SessionSet) => set.endedAt !== undefined
const isRunning = (set: SessionSet) => set.startedAt !== undefined && set.endedAt === undefined

/** Where the running set is, or null. */
export function runningSet(session: WorkoutSession): { exercise: number; set: number } | null {
  for (const [e, exercise] of session.exercises.entries()) {
    const s = exercise.sets.findIndex(isRunning)
    if (s >= 0) return { exercise: e, set: s }
  }
  return null
}

/** The latest moment any set covers (its end, or a running set's start). */
function latestRecorded(session: WorkoutSession): number {
  let latest = Date.parse(session.startedAt)
  for (const set of session.exercises.flatMap((exercise) => exercise.sets)) {
    latest = Math.max(latest, time(set.endedAt) ?? time(set.startedAt) ?? latest)
  }
  return latest
}

const totalSets = (session: WorkoutSession) => session.exercises.reduce((sum, exercise) => sum + exercise.sets.length, 0)

function updateSet(session: WorkoutSession, e: number, s: number, change: (set: SessionSet) => SessionSet): WorkoutSession {
  return {
    ...session,
    exercises: session.exercises.map((exercise, index) => (index === e ? { ...exercise, sets: exercise.sets.map((set, other) => (other === s ? change(set) : set)) } : exercise)),
  }
}

function withoutValue<T extends object, K extends keyof T>(value: T, key: K): Omit<T, K> {
  const copy = { ...value }
  delete copy[key]
  return copy
}

/** Ends an open rest countdown (the next set started, or the workout ended). */
function closeRest(session: WorkoutSession, now: number): WorkoutSession {
  return session.restTimer && session.restTimer.dismissedAt === undefined ? { ...session, restTimer: dismissRest(session.restTimer, now) } : session
}

export type SetFlowProblem = 'another-set-running' | 'not-idle' | 'not-running' | 'reps-required'

export type FlowResult = { ok: true; session: WorkoutSession } | { ok: false; problem: SetFlowProblem }

/** Start Set. Refused while another set runs. Never starts before an earlier set ended. */
export function startSet(session: WorkoutSession, e: number, s: number, now: number): FlowResult {
  const set = session.exercises[e]?.sets[s]
  if (!set || set.startedAt !== undefined || set.endedAt !== undefined) return { ok: false, problem: 'not-idle' }
  if (runningSet(session)) return { ok: false, problem: 'another-set-running' }
  const startedAt = Math.max(now, latestRecorded(session))
  return { ok: true, session: updateSet(closeRest(session, startedAt), e, s, (current) => ({ ...current, startedAt: iso(startedAt) })) }
}

export interface SetValues {
  weightKg?: number
  reps: number
}

function recordValues(set: SessionSet, values: SetValues): SessionSet {
  const recorded = { ...set, reps: values.reps }
  return values.weightKg === undefined ? withoutValue(recorded, 'weightKg') : { ...recorded, weightKg: values.weightKg }
}

/**
 * Finish Set: records weight, reps and the end, and starts the rest countdown. A set left running
 * longer than the 60-minute limit ends at the limit.
 */
export function finishSet(session: WorkoutSession, e: number, s: number, values: SetValues, now: number): FlowResult {
  const exercise = session.exercises[e]
  const set = exercise?.sets[s]
  if (!exercise || !set || !isRunning(set)) return { ok: false, problem: 'not-running' }
  const start = Date.parse(set.startedAt!)
  const endedAt = iso(Math.min(Math.max(now, start), start + SET_MAX_DURATION_MS))
  const next = updateSet(session, e, s, (current) => ({ ...recordValues(current, values), endedAt, restTargetSeconds: exercise.restSeconds }))
  return { ok: true, session: { ...next, restTimer: startRest(set.setId, endedAt, exercise.restSeconds) } }
}

/** "Log without timer": records the end only; the set's duration stays unknown. */
export function logSet(session: WorkoutSession, e: number, s: number, values: SetValues, now: number): FlowResult {
  const exercise = session.exercises[e]
  const set = exercise?.sets[s]
  if (!exercise || !set || set.startedAt !== undefined || set.endedAt !== undefined) return { ok: false, problem: 'not-idle' }
  if (runningSet(session)) return { ok: false, problem: 'another-set-running' }
  const endedAt = iso(Math.max(now, latestRecorded(session)))
  const next = updateSet(closeRest(session, Date.parse(endedAt)), e, s, (current) => ({ ...recordValues(current, values), endedAt, restTargetSeconds: exercise.restSeconds }))
  return { ok: true, session: { ...next, restTimer: startRest(set.setId, endedAt, exercise.restSeconds) } }
}

/** A running set started by mistake goes back to not started. */
export function cancelSet(session: WorkoutSession, e: number, s: number): WorkoutSession {
  const set = session.exercises[e]?.sets[s]
  if (!set || !isRunning(set)) return session
  return updateSet(session, e, s, (current) => withoutValue(current, 'startedAt'))
}

/**
 * Weight and reps of a set: for a set not yet done, the values to record; for a done set, a
 * correction (the server marks it `corrected`). Times never change here.
 */
export function editSetValues(session: WorkoutSession, e: number, s: number, values: { weightKg?: number | null; reps?: number | null }): WorkoutSession {
  const set = session.exercises[e]?.sets[s]
  if (!set) return session
  if (isDone(set) && values.reps === null) return session
  return updateSet(session, e, s, (current) => {
    let next: SessionSet = { ...current }
    if (values.weightKg === null) next = withoutValue(next, 'weightKg')
    else if (values.weightKg !== undefined) next.weightKg = values.weightKg
    if (values.reps === null) next = withoutValue(next, 'reps')
    else if (values.reps !== undefined) next.reps = values.reps
    // The server marks a changed recorded set the same way; shown at once, before the next sync.
    if (isDone(current) && (next.weightKg !== current.weightKg || next.reps !== current.reps)) next.corrected = true
    return next
  })
}

/** Working or warm-up. For a done set it is a correction (FIT-52): records and working sets follow its new type. A running set keeps its type. */
export function setSetType(session: WorkoutSession, e: number, s: number, type: SetType): WorkoutSession {
  const set = session.exercises[e]?.sets[s]
  if (!set || isRunning(set) || set.type === type) return session
  return updateSet(session, e, s, (current) => ({ ...current, type, ...(isDone(current) ? { corrected: true } : {}) }))
}

/**
 * Corrects a done set's times (FIT-52): `startedAt` null makes it untimed (end only). The caller
 * checks the times first (set-times.ts `setTimesProblem`); the server marks the set corrected too.
 * The rest countdown that follows the set starts at its corrected end (rest begins when the set
 * ends); one already skipped or ended is dropped, as recorded rest comes from set times, never
 * from the countdown.
 */
export function correctSetTimes(session: WorkoutSession, e: number, s: number, times: { startedAt: string | null; endedAt: string }): WorkoutSession {
  const set = session.exercises[e]?.sets[s]
  if (!set || !isDone(set)) return session
  if (set.endedAt === times.endedAt && (set.startedAt ?? null) === times.startedAt) return session
  const corrected = updateSet(session, e, s, (current) => {
    const next: SessionSet = { ...withoutValue(current, 'startedAt'), endedAt: times.endedAt, corrected: true }
    return times.startedAt === null ? next : { ...next, startedAt: times.startedAt }
  })
  const timer = session.restTimer
  if (!timer || timer.afterSetId !== set.setId || timer.startedAt === times.endedAt) return corrected
  return timer.dismissedAt !== undefined ? withoutValue(corrected, 'restTimer') : { ...corrected, restTimer: { ...timer, startedAt: times.endedAt } }
}

export const canAddSet = (session: WorkoutSession, e: number) =>
  (session.exercises[e]?.sets.length ?? ROUTINE_LIMITS.setsPerExercise) < ROUTINE_LIMITS.setsPerExercise && totalSets(session) < ROUTINE_LIMITS.setsPerWorkout

/** A new set after the last one, with the same type and that set's weight and reps as a starting point. */
export function addSet(session: WorkoutSession, e: number): WorkoutSession {
  const exercise = session.exercises[e]
  if (!exercise || !canAddSet(session, e)) return session
  const last = exercise.sets.at(-1)
  const set: SessionSet = {
    setId: newId(),
    type: last?.type ?? 'normal',
    ...(last?.weightKg !== undefined ? { weightKg: last.weightKg } : {}),
    ...(last?.reps !== undefined ? { reps: last.reps } : {}),
    corrected: false,
  }
  return { ...session, exercises: session.exercises.map((entry, index) => (index === e ? { ...entry, sets: [...entry.sets, set] } : entry)) }
}

export function removeSet(session: WorkoutSession, e: number, s: number): WorkoutSession {
  const exercise = session.exercises[e]
  const set = exercise?.sets[s]
  if (!exercise || !set) return session
  const next = { ...session, exercises: session.exercises.map((entry, index) => (index === e ? { ...entry, sets: entry.sets.filter((_, other) => other !== s) } : entry)) }
  return session.restTimer?.afterSetId === set.setId ? withoutValue(next, 'restTimer') : next
}

/** Exercises chosen in the Add Exercise sheet (FIT-37), as workout exercises. */
export function exercisesFromDrafts(items: readonly ItemDraft[]): SessionExercise[] {
  return items.map((item) => ({
    itemId: newId(),
    source: item.source,
    exerciseId: item.exerciseId,
    exerciseKey: `${item.source}:${item.exerciseId}`,
    name: item.name,
    ...(item.muscleGroup ? { muscleGroup: item.muscleGroup } : {}),
    ...(item.equipment ? { equipment: item.equipment } : {}),
    loadType: item.loadType,
    loading: item.loading,
    restSeconds: item.restSeconds,
    sets: [{ setId: newId(), type: 'normal', corrected: false }],
  }))
}

export const remainingExerciseSlots = (session: WorkoutSession) => ROUTINE_LIMITS.exercisesPerWorkout - session.exercises.length

export function addExercises(session: WorkoutSession, exercises: readonly SessionExercise[]): WorkoutSession {
  const fit = exercises.slice(0, remainingExerciseSlots(session))
  const setRoom = ROUTINE_LIMITS.setsPerWorkout - totalSets(session)
  let used = 0
  const accepted = fit.filter((exercise) => (used += exercise.sets.length) <= setRoom)
  return accepted.length ? { ...session, exercises: [...session.exercises, ...accepted] } : session
}

/** An exercise can be replaced while none of its sets has been started or done (recorded sets stay with their exercise). */
export const canReplace = (exercise: SessionExercise) => exercise.sets.every((set) => set.startedAt === undefined && set.endedAt === undefined)

/**
 * Another exercise in its place: a new item (the server builds its metadata); the sets keep their
 * ids and types, so the routine's planned targets stay with them, but no values.
 */
export function replaceExercise(session: WorkoutSession, e: number, replacement: SessionExercise): WorkoutSession {
  const exercise = session.exercises[e]
  if (!exercise || !canReplace(exercise)) return session
  const sets = exercise.sets.map((set): SessionSet => ({ setId: set.setId, type: set.type, ...(set.planned ? { planned: set.planned } : {}), corrected: false }))
  const next: SessionExercise = { ...replacement, restSeconds: exercise.restSeconds, ...(exercise.notes ? { notes: exercise.notes } : {}), sets: sets.length ? sets : replacement.sets }
  return { ...session, exercises: session.exercises.map((entry, index) => (index === e ? next : entry)) }
}

export function removeExercise(session: WorkoutSession, e: number): WorkoutSession {
  const exercise = session.exercises[e]
  if (!exercise) return session
  const next = { ...session, exercises: session.exercises.filter((_, index) => index !== e) }
  return exercise.sets.some((set) => set.setId === session.restTimer?.afterSetId) ? withoutValue(next, 'restTimer') : next
}

export function moveExercise(session: WorkoutSession, e: number, step: -1 | 1): WorkoutSession {
  const target = e + step
  if (target < 0 || target >= session.exercises.length) return session
  const exercises = [...session.exercises]
  ;[exercises[e], exercises[target]] = [exercises[target]!, exercises[e]!]
  return { ...session, exercises }
}

export function setNotes(session: WorkoutSession, e: number, notes: string): WorkoutSession {
  const exercise = session.exercises[e]
  if (!exercise) return session
  const next = notes.length ? { ...exercise, notes } : withoutValue(exercise, 'notes')
  return { ...session, exercises: session.exercises.map((entry, index) => (index === e ? next : entry)) }
}

// Rest countdown --------------------------------------------------------------------------------

export function changeRest(session: WorkoutSession, action: 'pause' | 'resume' | 'skip' | 'plus' | 'minus', now: number): WorkoutSession {
  const timer = session.restTimer
  if (!timer) return session
  const next =
    action === 'pause' ? pauseRest(timer, now) : action === 'resume' ? resumeRest(timer, now) : action === 'skip' ? dismissRest(timer, now) : adjustRest(timer, action === 'plus' ? 15 : -15)
  return next === timer ? session : { ...session, restTimer: next }
}

// Completion ------------------------------------------------------------------------------------

/**
 * The finish time to send: now, but never before the last recorded set and never past the
 * 12-hour limit (a workout left open overnight is closed at its limit).
 */
export function finishTime(session: WorkoutSession, now: number): string {
  const start = Date.parse(session.startedAt)
  const latest = latestRecorded(session)
  return iso(Math.max(latest, Math.min(now, start + WORKOUT_MAX_DURATION_MS)))
}

/** Before finishing: a running set is not recorded (its start is cleared) and the countdown ends. */
export function prepareFinish(session: WorkoutSession, now: number): WorkoutSession {
  const running = runningSet(session)
  const cleared = running ? cancelSet(session, running.exercise, running.set) : session
  return closeRest(cleared, Math.max(now, latestRecorded(cleared)))
}

// Sync ------------------------------------------------------------------------------------------

/** The autosave body: only what the client owns (no metadata, planned targets, flags or summaries). */
export function toAutosave(session: WorkoutSession): AutosaveInput {
  return {
    revision: session.revision,
    exercises: session.exercises.map((exercise) => ({
      itemId: exercise.itemId,
      source: exercise.source,
      exerciseId: exercise.exerciseId,
      restSeconds: exercise.restSeconds,
      ...(exercise.notes ? { notes: exercise.notes } : {}),
      sets: exercise.sets.map((set) => ({
        setId: set.setId,
        type: set.type,
        ...(set.weightKg !== undefined ? { weightKg: set.weightKg } : {}),
        ...(set.reps !== undefined ? { reps: set.reps } : {}),
        ...(set.startedAt !== undefined ? { startedAt: set.startedAt } : {}),
        ...(set.endedAt !== undefined ? { endedAt: set.endedAt } : {}),
        ...(set.restTargetSeconds !== undefined ? { restTargetSeconds: set.restTargetSeconds } : {}),
      })),
    })),
    restTimer: session.restTimer ?? null,
  }
}

/** True when two copies hold the same workout content (revisions and server-only fields ignored). */
export function sameContent(a: WorkoutSession, b: WorkoutSession): boolean {
  const content = (session: WorkoutSession) => JSON.stringify({ ...toAutosave(session), revision: 0 })
  return content(a) === content(b)
}

// Guidance --------------------------------------------------------------------------------------

/** The values a set starts with: what was entered, else the plan, else last time's same set, else the previous set. */
export function suggestedValues(exercise: SessionExercise, s: number, context: ExerciseContext | undefined): { weightKg?: number; reps?: number } {
  const set = exercise.sets[s]
  if (!set) return {}
  const last = context?.previous?.sets[s]
  const before = exercise.sets[s - 1]
  const weightKg = set.weightKg ?? set.planned?.weightKg ?? last?.weightKg ?? before?.weightKg
  const reps = set.reps ?? set.planned?.reps ?? last?.reps ?? set.planned?.minReps ?? before?.reps
  return { ...(weightKg !== undefined ? { weightKg } : {}), ...(reps !== undefined ? { reps } : {}) }
}

/** The first set of an exercise that isn't done (the running one first), or -1. */
export function nextSetIndex(exercise: SessionExercise): number {
  const running = exercise.sets.findIndex(isRunning)
  return running >= 0 ? running : exercise.sets.findIndex((set) => !isDone(set))
}

const factors = (exercise: Pick<SessionExercise, 'loading'>) => ({
  volume: exercise.loading === 'bilateral' ? 1 : 2,
  totalReps: exercise.loading === 'unilateral' ? 2 : 1,
})

const roundKg = (value: number) => Math.round(value * 100) / 100

/** Epley, 1–12 reps and positive weight only (as the server: workouts/rules.ts). */
function e1rm(weightKg: number, reps: number): number | null {
  if (!(weightKg > 0) || reps < 1 || reps > 12) return null
  return Math.round((reps === 1 ? weightKg : weightKg * (1 + reps / 30)) * 10) / 10
}

/**
 * The summary of one exercise, worked out like the server's (workouts/timeline.ts) so the screen
 * shows the same numbers before the workout syncs: rest is the time from a set's end to the next
 * timed set's start when no set of another exercise came in between.
 */
export function exerciseSummary(session: WorkoutSession, e: number): ExerciseSummary {
  const summary: ExerciseSummary = { completedSets: 0, warmupSets: 0, reps: 0, totalReps: 0, volumeKg: 0, maxWeightKg: null, maxReps: null, bestE1rmKg: null, activeSetMs: 0, restMs: 0, untimedSets: 0 }
  const exercise = session.exercises[e]
  if (!exercise) return summary
  const factor = factors(exercise)
  for (const set of exercise.sets.filter(isDone)) {
    const begin = time(set.startedAt)
    if (begin === null) summary.untimedSets += 1
    else summary.activeSetMs += Date.parse(set.endedAt!) - begin
    if (set.type === 'warmup') {
      summary.warmupSets += 1
      continue
    }
    const reps = set.reps ?? 0
    summary.completedSets += 1
    summary.reps += reps
    summary.totalReps += reps * factor.totalReps
    summary.maxReps = Math.max(summary.maxReps ?? 0, reps)
    if (set.weightKg !== undefined) {
      summary.volumeKg = roundKg(summary.volumeKg + set.weightKg * reps * factor.volume)
      if (reps >= 1 && set.weightKg > 0) summary.maxWeightKg = Math.max(summary.maxWeightKg ?? 0, set.weightKg)
      const estimate = exercise.loadType === 'external' ? e1rm(set.weightKg, reps) : null
      if (estimate !== null) summary.bestE1rmKg = Math.max(summary.bestE1rmKg ?? 0, estimate)
    }
  }
  // Rest: walk every done set of the workout in time order.
  const done = session.exercises
    .flatMap((entry, index) => entry.sets.filter(isDone).map((set) => ({ index, start: time(set.startedAt), end: Date.parse(set.endedAt!) })))
    .sort((a, b) => (a.start ?? a.end) - (b.start ?? b.end) || a.end - b.end)
  let cursor = Date.parse(session.startedAt)
  let previous: number | null = null
  for (const entry of done) {
    if (entry.start !== null && previous === e && entry.index === e) summary.restMs += Math.max(0, entry.start - cursor)
    cursor = Math.max(cursor, entry.end)
    previous = entry.index
  }
  return summary
}

export interface NewRecords {
  maxWeightKg: boolean
  bestE1rmKg: boolean
  maxReps: boolean
}

/** Which of the exercise's records this workout beat, compared with the records loaded at the start. */
export function newRecords(exercise: SessionExercise, summary: ExerciseSummary, context: ExerciseContext | undefined): NewRecords {
  const record = context?.records.find((entry) => entry.loadType === exercise.loadType && entry.loading === exercise.loading)
  const beats = (value: number | null, best: number | null | undefined) => value !== null && best !== null && best !== undefined && value > best
  return {
    maxWeightKg: beats(summary.maxWeightKg, record?.maxWeightKg),
    bestE1rmKg: exercise.loadType === 'external' && beats(summary.bestE1rmKg, record?.bestE1rmKg),
    maxReps: beats(summary.maxReps, record?.maxReps),
  }
}

/**
 * The rest before each set (FIT-42 detail): the time from the previous done set's end to this
 * timed set's start when that previous set (in time) belongs to the same exercise — the server's
 * rule for `restMs`. Sets without a measurable rest (first set, untimed, after another exercise)
 * are left out.
 */
export function restBeforeSets(session: WorkoutSession): Map<string, number> {
  const done = session.exercises
    .flatMap((entry, index) => entry.sets.filter(isDone).map((set) => ({ index, setId: set.setId, start: time(set.startedAt), end: Date.parse(set.endedAt!) })))
    .sort((a, b) => (a.start ?? a.end) - (b.start ?? b.end) || a.end - b.end)
  const rests = new Map<string, number>()
  let cursor = Date.parse(session.startedAt)
  let previous: number | null = null
  for (const entry of done) {
    if (entry.start !== null && previous === entry.index) rests.set(entry.setId, Math.max(0, entry.start - cursor))
    cursor = Math.max(cursor, entry.end)
    previous = entry.index
  }
  return rests
}
