import { describe, expect, it } from 'vitest'
import { addRecordedExercises, addRecordedSet, finishedEditErrors, recordSet, setErrors } from '@/features/workouts/history/finished-edit'
import { exercisesFromDrafts, toAutosave } from '@/features/workouts/session/session-state'
import type { WorkoutSession } from '@/types/workout-session'

const T = Date.parse('2026-11-28T10:00:00.000Z')
const at = (minutes: number) => new Date(T + minutes * 60_000).toISOString()

const finished = (): WorkoutSession => ({
  id: 'w1',
  routineId: 'r1',
  routineName: 'Push Day',
  status: 'completed',
  revision: 2,
  startedAt: at(0),
  finishedAt: at(45),
  timeZone: 'UTC',
  localStartDate: '2026-11-28',
  exercises: [
    {
      itemId: 'bench',
      source: 'catalog',
      exerciseId: 'chest.barbell-bench-press',
      exerciseKey: 'catalog:chest.barbell-bench-press',
      name: 'Barbell Bench Press',
      loadType: 'external',
      loading: 'bilateral',
      restSeconds: 90,
      sets: [
        { setId: 'b1', type: 'normal', planned: { reps: 8, minReps: 8, maxReps: 8, weightKg: 60 }, weightKg: 60, reps: 8, startedAt: at(1), endedAt: at(2), corrected: false },
        { setId: 'b2', type: 'normal', planned: { reps: 6, minReps: 6, maxReps: 6, weightKg: 65 }, corrected: false },
      ],
    },
  ],
  createdAt: at(0),
  updatedAt: at(45),
})

describe('editing a finished workout (FIT-52)', () => {
  it('records a planned set that wasn’t done: untimed at the finish, the plan’s values as a start, marked corrected', () => {
    const s = recordSet(finished(), 0, 1)
    expect(s.exercises[0]!.sets[1]).toMatchObject({ weightKg: 65, reps: 6, endedAt: at(45), corrected: true })
    expect(s.exercises[0]!.sets[1]!.startedAt).toBeUndefined()
    // A done set, or a workout without a finish, stays as it is.
    expect(recordSet(s, 0, 1)).toBe(s)
    expect(recordSet({ ...finished(), finishedAt: undefined }, 0, 1).exercises[0]!.sets[1]!.endedAt).toBeUndefined()
  })

  it('adds recorded sets and exercises (never with a made-up duration); missing reps are reported by path', () => {
    let s = addRecordedSet(finished(), 0)
    expect(s.exercises[0]!.sets[2]).toMatchObject({ weightKg: 60, reps: 8, endedAt: at(45), corrected: true })
    expect(s.exercises[0]!.sets[2]!.startedAt).toBeUndefined()
    s = addRecordedExercises(s, exercisesFromDrafts([{ itemId: 'x', source: 'catalog', exerciseId: 'biceps.dumbbell-curl', name: 'Dumbbell Curl', loadType: 'external', loading: 'paired', restSeconds: 60, restTouched: true, notes: '', sets: [] }]))
    expect(s.exercises[1]!.sets[0]).toMatchObject({ endedAt: at(45), corrected: true })
    expect(finishedEditErrors(s)).toEqual({ 'exercises.1.sets.0.reps': 'Enter the reps you did.' })
    // What is sent: exercises and sets only, no rest countdown.
    expect(toAutosave(s).exercises[1]!.sets[0]).toEqual({ setId: s.exercises[1]!.sets[0]!.setId, type: 'normal', endedAt: at(45) })
  })

  it('finds a set’s field errors by path', () => {
    const errors = { 'exercises.0.sets.1': 'Overlaps another set.', 'exercises.0.sets.10.reps': 'x', 'exercises.0.sets.1.endedAt': 'y' }
    expect(setErrors(errors, 0, 1)).toEqual([
      ['exercises.0.sets.1', 'Overlaps another set.'],
      ['exercises.0.sets.1.endedAt', 'y'],
    ])
  })
})
