import { Types } from 'mongoose'
import type { RoutineExercise, WorkoutRoutine } from '../../src/models/workout-routine.js'
import type { SessionExercise, SessionSet, WorkoutSession } from '../../src/models/workout-session.js'

/** Test data builders for the workout models (FIT-30). Plain objects, ready for `Model.create`. */

let counter = 0
export const nextId = (prefix = 'id') => `${prefix}-${(counter += 1)}`

/** A workout start safely in the past, so set timestamps built from it are never "in the future". */
export const T0 = new Date(Date.now() - 6 * 60 * 60_000)
/** T0 plus `minutes` (fractions allowed). */
export const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000)

export function routineExercise(overrides: Partial<RoutineExercise> = {}): RoutineExercise {
  return {
    itemId: nextId('item'),
    source: 'catalog',
    exerciseId: 'chest.barbell-bench-press',
    name: 'Barbell Bench Press',
    muscleGroup: 'chest',
    equipment: 'barbell',
    loadType: 'external',
    loading: 'bilateral',
    restSeconds: 90,
    sets: [
      { setId: nextId('set'), type: 'warmup', reps: 12, minReps: 12, maxReps: 12, weightKg: 40 },
      { setId: nextId('set'), type: 'normal', reps: 10, minReps: 10, maxReps: 10, weightKg: 60 },
    ],
    ...overrides,
  }
}

export function routineData(userId: Types.ObjectId, overrides: Partial<WorkoutRoutine> = {}) {
  return { userId, name: 'Chest Day', exercises: [routineExercise()], ...overrides }
}

/** A done set from minute `from` to minute `to` (untimed when `from` is null). */
export function doneSet(from: number | null, to: number, overrides: Partial<SessionSet> = {}): SessionSet {
  return {
    setId: nextId('set'),
    type: 'normal',
    weightKg: 60,
    reps: 10,
    startedAt: from === null ? undefined : at(from),
    endedAt: at(to),
    corrected: false,
    ...overrides,
  }
}

export function sessionExercise(sets: SessionSet[], overrides: Partial<SessionExercise> = {}): Omit<SessionExercise, 'exerciseKey'> & { exerciseKey?: string } {
  return {
    itemId: nextId('item'),
    source: 'catalog',
    exerciseId: 'chest.barbell-bench-press',
    name: 'Barbell Bench Press',
    loadType: 'external',
    loading: 'bilateral',
    restSeconds: 90,
    sets,
    ...overrides,
  }
}

/** Session fields for `WorkoutSessionModel.create`; exercises may omit the derived `exerciseKey`. */
export type SessionInput = Omit<Partial<WorkoutSession>, 'exercises'> & { exercises?: ReturnType<typeof sessionExercise>[] }

export function sessionData(userId: Types.ObjectId, overrides: SessionInput = {}) {
  return {
    userId,
    routineName: 'Chest Day',
    status: 'active' as const,
    startKey: `start-key-${nextId('k')}-${new Types.ObjectId().toString()}`,
    startedAt: T0,
    timeZone: 'Asia/Jerusalem',
    exercises: [],
    ...overrides,
  }
}
