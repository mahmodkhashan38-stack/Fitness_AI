import mongoose, { Types } from 'mongoose'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { CustomExerciseModel } from '../src/models/custom-exercise.js'
import { WorkoutRoutineModel } from '../src/models/workout-routine.js'
import { WorkoutSessionModel } from '../src/models/workout-session.js'
import { startTestDatabase } from './support/mongo.js'
import { at, doneSet, sessionData, sessionExercise } from './support/workouts.js'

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

const duplicateKey = (result: PromiseSettledResult<unknown>) => result.status === 'rejected' && (result.reason as { code?: number }).code === 11000

describe('database constraints for workouts (FIT-30)', () => {
  it('allows only one active workout per user, even when 20 starts race each other', async () => {
    const owner = new Types.ObjectId()
    const results = await Promise.allSettled(Array.from({ length: 20 }, () => WorkoutSessionModel.create(sessionData(owner))))
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter(duplicateKey)).toHaveLength(19)
    expect(await WorkoutSessionModel.countDocuments({ userId: owner, status: 'active' })).toBe(1)
  })

  it('also refuses a second active workout written outside Mongoose (the index, not app code, enforces it)', async () => {
    const owner = new Types.ObjectId()
    await WorkoutSessionModel.create(sessionData(owner))
    await expect(WorkoutSessionModel.collection.insertOne({ userId: owner, status: 'active', startKey: 'raw-insert-key-0001' })).rejects.toMatchObject({ code: 11000 })
  })

  it('lets each user have their own active workout, and any number of completed ones', async () => {
    const owner = new Types.ObjectId()
    await WorkoutSessionModel.create(sessionData(new Types.ObjectId()))
    for (let i = 0; i < 3; i += 1) {
      await WorkoutSessionModel.create(sessionData(owner, { status: 'completed', finishedAt: at(5), exercises: [sessionExercise([doneSet(1, 2)])] }))
    }
    await expect(WorkoutSessionModel.create(sessionData(owner))).resolves.toBeDefined()
  })

  it('after completing the active workout, a new one can start', async () => {
    const owner = new Types.ObjectId()
    const first = await WorkoutSessionModel.create(sessionData(owner, { exercises: [sessionExercise([doneSet(1, 2)])] }))
    first.status = 'completed'
    first.finishedAt = at(5)
    await first.save()
    await expect(WorkoutSessionModel.create(sessionData(owner))).resolves.toBeDefined()
  })

  it('makes start keys unique per user (a repeated start finds the first session), across statuses', async () => {
    const owner = new Types.ObjectId()
    const startKey = 'Zb3c9e1a-7f2d-4c1b-9a8e-2f6d1c0b7a55'
    const results = await Promise.allSettled([1, 2, 3].map(() => WorkoutSessionModel.create(sessionData(owner, { startKey }))))
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    const first = await WorkoutSessionModel.findOne({ userId: owner, startKey })
    first!.status = 'completed'
    first!.finishedAt = at(5)
    await first!.save()
    // Even once that workout is completed, the same key can't start a new one.
    await expect(WorkoutSessionModel.create(sessionData(owner, { startKey }))).rejects.toMatchObject({ code: 11000 })
    // Another user's key space is separate.
    await expect(WorkoutSessionModel.create(sessionData(new Types.ObjectId(), { startKey }))).resolves.toBeDefined()
  })

  it('creates exactly the planned indexes', async () => {
    const describe = async (model: mongoose.Model<never>) =>
      (await model.collection.indexes())
        .filter((index) => index.name !== '_id_')
        .map(({ name, key, unique, partialFilterExpression }) => ({ name, key, unique: unique ?? false, partialFilterExpression }))
        .sort((a, b) => a.name!.localeCompare(b.name!))

    expect(await describe(CustomExerciseModel as never)).toEqual([
      { name: 'unique_name_per_user', key: { userId: 1, nameKey: 1 }, unique: true, partialFilterExpression: undefined },
    ])
    expect(await describe(WorkoutRoutineModel as never)).toEqual([
      { name: 'userId_1_updatedAt_-1', key: { userId: 1, updatedAt: -1 }, unique: false, partialFilterExpression: undefined },
    ])
    expect(await describe(WorkoutSessionModel as never)).toEqual([
      {
        name: 'completed_by_exercise',
        key: { userId: 1, 'exercises.exerciseKey': 1, localStartDate: -1 },
        unique: false,
        partialFilterExpression: { status: 'completed' },
      },
      { name: 'history_by_local_date', key: { userId: 1, status: 1, localStartDate: -1, startedAt: -1 }, unique: false, partialFilterExpression: undefined },
      { name: 'one_active_session_per_user', key: { userId: 1 }, unique: true, partialFilterExpression: { status: 'active' } },
      { name: 'unique_start_key_per_user', key: { userId: 1, startKey: 1 }, unique: true, partialFilterExpression: undefined },
    ])
  })

  it('uses the indexes for the planned queries (history, progress)', async () => {
    const owner = new Types.ObjectId()
    // The plan MongoDB chose (rejected alternatives may still contain sorts).
    const explain = async (query: mongoose.Query<unknown, unknown>) =>
      JSON.stringify(((await query.explain('queryPlanner')) as { queryPlanner: { winningPlan: unknown } }).queryPlanner.winningPlan)
    const history = await explain(WorkoutSessionModel.find({ userId: owner, status: 'completed' }).sort({ localStartDate: -1, startedAt: -1 }))
    expect(history).toContain('history_by_local_date')
    expect(history).not.toContain('"stage":"SORT"')
    const progress = await explain(WorkoutSessionModel.find({ userId: owner, status: 'completed', 'exercises.exerciseKey': 'catalog:chest.barbell-bench-press' }))
    expect(progress).toContain('completed_by_exercise')
  })
})
