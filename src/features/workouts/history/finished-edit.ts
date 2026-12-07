/**
 * Editing a finished workout (FIT-52): pure operations on a copy of the workout in the API's shape.
 * They reuse the active workout's operations (session-state.ts) and add what only a finished
 * workout needs.
 *
 * Timing of sets recorded afterwards: a set added to a finished workout, or a planned set recorded
 * only now, has no measured time. It is stored as *untimed* at the workout's finish (an untimed set
 * keeps only the moment it was logged), so it never adds set time or rest; the time before it, back
 * to the previous recorded set, counts as unattributed. Its start and finish can be entered with
 * "Correct time" when known. No duration is ever made up.
 */
import { addExercises, addSet, editSetValues } from '@/features/workouts/session/session-state'
import type { SessionExercise, SessionSet, WorkoutSession } from '@/types/workout-session'

export type FinishedEditErrors = Record<string, string>

const isDone = (set: SessionSet) => set.endedAt !== undefined

function update(session: WorkoutSession, e: number, s: number, change: (set: SessionSet) => SessionSet): WorkoutSession {
  return {
    ...session,
    exercises: session.exercises.map((exercise, index) => (index === e ? { ...exercise, sets: exercise.sets.map((set, other) => (other === s ? change(set) : set)) } : exercise)),
  }
}

/** Records a set that wasn't done (untimed, at the finish), with the plan's values as a start. */
export function recordSet(session: WorkoutSession, e: number, s: number): WorkoutSession {
  const set = session.exercises[e]?.sets[s]
  if (!set || isDone(set) || !session.finishedAt) return session
  const finishedAt = session.finishedAt
  const withValues = set.weightKg === undefined && set.reps === undefined && set.planned ? editSetValues(session, e, s, { weightKg: set.planned.weightKg ?? null, reps: set.planned.reps ?? null }) : session
  return update(withValues, e, s, (current) => ({ ...current, endedAt: finishedAt, corrected: true }))
}

/** A recorded set after the last one (its type, and the last recorded set's values as a start), untimed at the finish. */
export function addRecordedSet(session: WorkoutSession, e: number): WorkoutSession {
  const added = addSet(session, e)
  if (added === session) return session
  const sets = added.exercises[e]!.sets
  const last = sets.length - 1
  const lastDone = [...sets].reverse().find(isDone)
  const withValues =
    sets[last]!.weightKg === undefined && sets[last]!.reps === undefined && lastDone
      ? editSetValues(added, e, last, { weightKg: lastDone.weightKg ?? null, reps: lastDone.reps ?? null })
      : added
  return recordSet(withValues, e, last)
}

/** Exercises chosen in the Add Exercise sheet, each with one recorded set to fill in. */
export function addRecordedExercises(session: WorkoutSession, exercises: readonly SessionExercise[]): WorkoutSession {
  const before = session.exercises.length
  const added = addExercises(session, exercises)
  let next = added
  for (let e = before; e < added.exercises.length; e += 1) next = recordSet(next, e, 0)
  return next
}

/** Missing reps on recorded sets (the fields check their own text), keyed by path as the API reports them. */
export function finishedEditErrors(session: WorkoutSession): FinishedEditErrors {
  const errors: FinishedEditErrors = {}
  session.exercises.forEach((exercise, e) =>
    exercise.sets.forEach((set, s) => {
      if (isDone(set) && set.reps === undefined) errors[`exercises.${e}.sets.${s}.reps`] = 'Enter the reps you did.'
    }),
  )
  return errors
}

/** Server field errors (paths of the request, which are the copy's indices) for one set. */
export const setErrors = (errors: FinishedEditErrors, e: number, s: number) =>
  Object.entries(errors).filter(([path]) => path === `exercises.${e}.sets.${s}` || path.startsWith(`exercises.${e}.sets.${s}.`))
