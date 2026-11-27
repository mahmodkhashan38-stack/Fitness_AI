import { Types } from 'mongoose'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { WorkoutRoutineModel } from '../src/models/workout-routine.js'
import { WorkoutSessionModel } from '../src/models/workout-session.js'
import { EXERCISE_CATALOG, type CatalogExercise } from '../src/workouts/exercise-catalog.js'
import { catalogExerciseIdentity } from '../src/workouts/exercise-snapshot.js'
import { exerciseKey, isExerciseId, recordKey, WORKOUT_LIMITS } from '../src/workouts/rules.js'
import { exerciseListProblems, exerciseMetadataProblems, exerciseSnapshotFields } from '../src/models/workout-parts.js'
import { startTestDatabase } from './support/mongo.js'
import { at, doneSet, routineExercise, sessionData, sessionExercise } from './support/workouts.js'

/** Every catalog exercise must be storable through the unchanged FIT-30 models (FIT-31). */
let db: Awaited<ReturnType<typeof startTestDatabase>>
beforeAll(async () => {
  db = await startTestDatabase()
})
afterAll(async () => {
  await db.stop()
})
afterEach(async () => {
  await db.clear()
})

/** Built the way the endpoints will build it: from the trusted catalog, by id only. */
const snapshot = (exercise: CatalogExercise) => catalogExerciseIdentity(exercise.id)!

const chunks = <T,>(items: readonly T[], size: number) => Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size))

describe('catalog compatibility with the workout foundation (FIT-31)', () => {
  it('passes every workout id and metadata validator, within the stored key limits', () => {
    const items = EXERCISE_CATALOG.map((exercise, index) => ({ ...snapshot(exercise), itemId: `item-${index}`, restSeconds: 60, sets: [] }))
    expect(exerciseListProblems(items)).toEqual([])
    expect(exerciseMetadataProblems(items)).toEqual([])
    for (const exercise of EXERCISE_CATALOG) {
      expect(isExerciseId('catalog', exercise.id)).toBe(true)
      expect(isExerciseId('custom', exercise.id)).toBe(false)
      expect(exercise.id.length).toBeLessThanOrEqual(exerciseSnapshotFields.exerciseId.maxlength)
      expect(exerciseKey('catalog', exercise.id).length).toBeLessThanOrEqual(100) // session exerciseKey maxlength
      expect(recordKey(exerciseKey('catalog', exercise.id), exercise.loadType, exercise.loading)).toMatch(/^catalog:[a-z]+\.[a-z0-9-]+#(external|bodyweight)\/(bilateral|paired|unilateral)$/)
    }
  })

  it('stores every catalog exercise in a routine', async () => {
    const userId = new Types.ObjectId()
    const parts = chunks(EXERCISE_CATALOG, WORKOUT_LIMITS.exercisesPerWorkout)
    for (const [index, part] of parts.entries()) {
      await WorkoutRoutineModel.create({ userId, name: `Catalog ${index + 1}`, exercises: part.map((exercise) => routineExercise(snapshot(exercise))) })
    }
    const stored = await WorkoutRoutineModel.find({ userId }).lean()
    const ids = stored.flatMap((routine) => routine.exercises.map((item) => item.exerciseId))
    expect(ids.sort()).toEqual(EXERCISE_CATALOG.map((exercise) => exercise.id).sort())
  })

  it('stores every catalog exercise in completed session history with its catalog key', async () => {
    const userId = new Types.ObjectId()
    const parts = chunks(EXERCISE_CATALOG, WORKOUT_LIMITS.exercisesPerWorkout)
    for (const part of parts) {
      const exercises = part.map((exercise, index) =>
        sessionExercise([doneSet(index * 2, index * 2 + 1, { weightKg: exercise.loadType === 'bodyweight' ? 0 : 20, reps: 10 })], snapshot(exercise)),
      )
      await WorkoutSessionModel.create(sessionData(userId, { status: 'completed', finishedAt: at(part.length * 2 + 1), exercises }))
    }
    const stored = await WorkoutSessionModel.find({ userId }).lean()
    const keys = stored.flatMap((session) => session.exercises.map((item) => item.exerciseKey))
    expect(keys.sort()).toEqual(EXERCISE_CATALOG.map((exercise) => `catalog:${exercise.id}`).sort())
    for (const session of stored) {
      for (const item of session.exercises) {
        const source = EXERCISE_CATALOG.find((exercise) => exercise.id === item.exerciseId)!
        expect(item).toMatchObject({ name: source.name, muscleGroup: source.group, equipment: source.equipment, loadType: source.loadType, loading: source.loading })
        expect(item.summary?.bestE1rmKg ?? null).toEqual(source.loadType === 'external' ? expect.any(Number) : null)
      }
    }
  })
})
