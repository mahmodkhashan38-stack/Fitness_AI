import { Types } from 'mongoose'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { CustomExerciseModel } from '../src/models/custom-exercise.js'
import { WorkoutRoutineModel } from '../src/models/workout-routine.js'
import { WorkoutSessionModel } from '../src/models/workout-session.js'
import { startTestDatabase } from './support/mongo.js'
import { at, doneSet, nextId, routineData, routineExercise, sessionData, sessionExercise, T0 } from './support/workouts.js'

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

const userId = () => new Types.ObjectId()

/** The validation error paths of a rejected document. */
async function errorPaths(promise: Promise<unknown>): Promise<string[]> {
  try {
    await promise
  } catch (error) {
    const errors = (error as { errors?: Record<string, unknown> }).errors
    if (errors) return Object.keys(errors).sort()
    throw error
  }
  throw new Error('Expected the document to be rejected')
}

describe('CustomExercise (FIT-30)', () => {
  it('stores a normalised name and its comparison key', async () => {
    const exercise = await CustomExerciseModel.create({ userId: userId(), name: '  Landmine   Press ', loadType: 'external', loading: 'bilateral', muscleGroup: 'shoulders', equipment: 'barbell' })
    expect(exercise.name).toBe('Landmine Press')
    expect(exercise.nameKey).toBe('landmine press')
  })

  it('keeps names unique per user, case-insensitively, even when two creates race', async () => {
    const owner = userId()
    const results = await Promise.allSettled(
      ['Cable Fly', 'cable fly', 'CABLE  FLY', 'Cable Fly '].map((name) => CustomExerciseModel.create({ userId: owner, name, loadType: 'external', loading: 'bilateral' })),
    )
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected').every((result) => (result.reason as { code?: number }).code === 11000)).toBe(true)
    // Another user may use the same name.
    await expect(CustomExerciseModel.create({ userId: userId(), name: 'Cable Fly', loadType: 'external', loading: 'paired' })).resolves.toBeDefined()
  })

  it('rejects unknown fields, unknown enums and invalid names', async () => {
    await expect(CustomExerciseModel.create({ userId: userId(), name: 'X', loadType: 'external', loading: 'bilateral', isPublic: true } as never)).rejects.toThrow(/not in schema/)
    expect(await errorPaths(CustomExerciseModel.create({ userId: userId(), name: 'X', loadType: 'magic', loading: 'bilateral', muscleGroup: 'neck' } as never))).toEqual(['loadType', 'muscleGroup'])
    expect(await errorPaths(CustomExerciseModel.create({ userId: userId(), name: 'x'.repeat(61), loadType: 'external', loading: 'bilateral' }))).toEqual(['name'])
    expect(await errorPaths(CustomExerciseModel.create({ userId: userId(), name: 'bad\u0000name', loadType: 'external', loading: 'bilateral' }))).toEqual(['name'])
  })
})

describe('WorkoutRoutine (FIT-30)', () => {
  it('stores a routine with planned normal and warm-up sets, revision 0', async () => {
    const routine = await WorkoutRoutineModel.create(routineData(userId(), { name: '  Push  Day ' }))
    expect(routine.name).toBe('Push Day')
    expect(routine.revision).toBe(0)
    expect(routine.exercises[0]!.sets.map((set) => set.type)).toEqual(['warmup', 'normal'])
  })

  it('allows a bodyweight exercise without any weight target', async () => {
    const pushUps = routineExercise({
      exerciseId: 'chest.push-up',
      name: 'Push-up',
      loadType: 'bodyweight',
      sets: [{ setId: nextId('set'), type: 'normal', minReps: 12, maxReps: 20 }],
    })
    const routine = await WorkoutRoutineModel.create(routineData(userId(), { exercises: [pushUps] }))
    expect(routine.exercises[0]!.sets[0]!.weightKg).toBeUndefined()
  })

  it('enforces counts: 1–30 exercises, 1–20 sets each, at most 150 sets in total', async () => {
    expect(await errorPaths(WorkoutRoutineModel.create(routineData(userId(), { exercises: [] })))).toEqual(['exercises'])
    const many = Array.from({ length: 31 }, () => routineExercise())
    expect(await errorPaths(WorkoutRoutineModel.create(routineData(userId(), { exercises: many })))).toEqual(['exercises'])
    const sets = (count: number) => Array.from({ length: count }, () => ({ setId: nextId('set'), type: 'normal' as const, minReps: 8, maxReps: 10 }))
    expect(await errorPaths(WorkoutRoutineModel.create(routineData(userId(), { exercises: [routineExercise({ sets: sets(21) })] })))).toEqual(['exercises.0.sets'])
    expect(await errorPaths(WorkoutRoutineModel.create(routineData(userId(), { exercises: [routineExercise({ sets: [] })] })))).toEqual(['exercises.0.sets'])
    const tooManyInTotal = Array.from({ length: 8 }, () => routineExercise({ sets: sets(19) })) // 152 sets
    expect(await errorPaths(WorkoutRoutineModel.create(routineData(userId(), { exercises: tooManyInTotal })))).toEqual(['exercises'])
    const exactly150 = [...Array.from({ length: 7 }, () => routineExercise({ sets: sets(20) })), routineExercise({ sets: sets(10) })]
    await expect(WorkoutRoutineModel.create(routineData(userId(), { exercises: exactly150 }))).resolves.toBeDefined()
  })

  it('validates every planned value', async () => {
    const exercise = routineExercise({
      exerciseId: 'Not A Catalog Id',
      restSeconds: 93,
      notes: 'x'.repeat(301),
      sets: [
        { setId: 'a', type: 'normal', minReps: 10, maxReps: 8, weightKg: 60 },
        { setId: 'b', type: 'normal', minReps: 0, maxReps: 101, weightKg: 60.1 },
        { setId: 'a', type: 'drop' as 'normal', minReps: 5, maxReps: 5 },
      ],
    })
    expect(await errorPaths(WorkoutRoutineModel.create(routineData(userId(), { exercises: [exercise] })))).toEqual([
      'exercises.0.exerciseId',
      'exercises.0.notes',
      'exercises.0.restSeconds',
      'exercises.0.sets.0.maxReps',
      'exercises.0.sets.1.maxReps',
      'exercises.0.sets.1.minReps',
      'exercises.0.sets.1.weightKg',
      'exercises.0.sets.2.setId',
      'exercises.0.sets.2.type',
    ])
  })

  it('requires custom exercise references to be object ids and item ids to be unique', async () => {
    const first = routineExercise({ itemId: 'same', source: 'custom', exerciseId: new Types.ObjectId().toString() })
    const second = routineExercise({ itemId: 'same', source: 'custom', exerciseId: 'chest.barbell-bench-press' })
    expect(await errorPaths(WorkoutRoutineModel.create(routineData(userId(), { exercises: [first, second] })))).toEqual([
      'exercises.1.exerciseId',
      'exercises.1.itemId',
    ])
  })

  it('supports conditional writes on the revision: a stale revision changes nothing', async () => {
    const owner = userId()
    const routine = await WorkoutRoutineModel.create(routineData(owner))
    const first = await WorkoutRoutineModel.updateOne({ _id: routine._id, userId: owner, revision: 0 }, { $set: { name: 'Chest A' }, $inc: { revision: 1 } })
    const stale = await WorkoutRoutineModel.updateOne({ _id: routine._id, userId: owner, revision: 0 }, { $set: { name: 'Chest B' }, $inc: { revision: 1 } })
    const otherUser = await WorkoutRoutineModel.updateOne({ _id: routine._id, userId: userId(), revision: 1 }, { $set: { name: 'Hacked' } })
    expect([first.modifiedCount, stale.modifiedCount, otherUser.modifiedCount]).toEqual([1, 0, 0])
    expect(await WorkoutRoutineModel.findById(routine._id).lean()).toMatchObject({ name: 'Chest A', revision: 1 })
  })
})

describe('WorkoutSession (FIT-30)', () => {
  it('derives the exercise key and the local start date in the workout time zone', async () => {
    const session = await WorkoutSessionModel.create(
      sessionData(userId(), {
        startedAt: new Date(Date.now() - 60_000),
        timeZone: 'Pacific/Kiritimati', // UTC+14: often already "tomorrow"
        exercises: [sessionExercise([], { exerciseKey: 'catalog:forged' } as never)],
      }),
    )
    expect(session.exercises[0]!.exerciseKey).toBe('catalog:chest.barbell-bench-press')
    const expected = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Kiritimati' }).format(session.startedAt)
    expect(session.localStartDate).toBe(expected)
  })

  it('keeps planned and actual values apart, and allows sets added during the workout without a plan', async () => {
    const planned = doneSet(1, 2, { planned: { minReps: 8, maxReps: 10, weightKg: 60 }, weightKg: 62.5, reps: 9 })
    const extra = doneSet(4, 5, { weightKg: 50, reps: 12 })
    const session = await WorkoutSessionModel.create(sessionData(userId(), { exercises: [sessionExercise([planned, extra])] }))
    const [first, second] = session.exercises[0]!.sets
    expect(first!.planned).toMatchObject({ minReps: 8, maxReps: 10, weightKg: 60 })
    expect([first!.weightKg, first!.reps]).toEqual([62.5, 9])
    expect(second!.planned).toBeUndefined()
  })

  it('rejects invalid timelines when saving (overlaps, two running sets, future timestamps)', async () => {
    const overlapping = sessionExercise([doneSet(1, 5), doneSet(4, 6)])
    expect(await errorPaths(WorkoutSessionModel.create(sessionData(userId(), { exercises: [overlapping] })))).toContain('exercises.0.sets.1')
    const twoRunning = [sessionExercise([doneSet(1, 2), { ...doneSet(3, 4), endedAt: undefined }]), sessionExercise([{ ...doneSet(5, 6), endedAt: undefined }])]
    expect(await errorPaths(WorkoutSessionModel.create(sessionData(userId(), { exercises: twoRunning })))).toContain('exercises.1.sets.0')
    const future = sessionExercise([{ ...doneSet(1, 2), endedAt: new Date(Date.now() + 10 * 60_000) }])
    expect(await errorPaths(WorkoutSessionModel.create(sessionData(userId(), { exercises: [future] })))).toContain('exercises.0.sets.0.endedAt')
  })

  it('stores untimed sets with an unknown duration (no start), never as zero-length sets', async () => {
    const untimed = doneSet(null, 6)
    const session = await WorkoutSessionModel.create(
      sessionData(userId(), { status: 'completed', finishedAt: at(10), exercises: [sessionExercise([doneSet(1, 2), untimed, doneSet(8, 9)])] }),
    )
    const stored = (await WorkoutSessionModel.findById(session._id).lean())!
    expect(stored.exercises[0]!.sets[1]!.startedAt).toBeUndefined()
    expect(stored.summary).toMatchObject({ untimedSets: 1, unattributedMs: 4 * 60_000, activeSetMs: 2 * 60_000 })
  })

  it('calculates the summaries on completion, overriding any submitted summary, and clears them while active', async () => {
    const owner = userId()
    const forged = { durationMs: 1, activeSetMs: 1, restMs: 1, transitionMs: 1, unattributedMs: 0, completedSets: 99, warmupSets: 0, totalReps: 999, volumeKg: 99999, untimedSets: 0 }
    const session = await WorkoutSessionModel.create(
      sessionData(owner, { status: 'completed', finishedAt: at(10), summary: forged, exercises: [sessionExercise([doneSet(1, 2, { weightKg: 100, reps: 5 }), doneSet(4, 5)])] }),
    )
    expect(session.summary).toMatchObject({ completedSets: 2, totalReps: 15, volumeKg: 1100, durationMs: 10 * 60_000 })
    expect(session.exercises[0]!.summary).toMatchObject({ maxWeightKg: 100, bestE1rmKg: 116.7, restMs: 2 * 60_000 })

    const activeWithSummary = await WorkoutSessionModel.create(sessionData(owner, { summary: forged }))
    expect(activeWithSummary.summary).toBeUndefined()
  })

  it('requires a finish time when completed, and a cleared rest countdown', async () => {
    expect(await errorPaths(WorkoutSessionModel.create(sessionData(userId(), { status: 'completed' })))).toContain('finishedAt')
    const done = doneSet(1, 2)
    const withTimer = sessionData(userId(), {
      status: 'completed',
      finishedAt: at(5),
      exercises: [sessionExercise([done])],
      restTimer: { afterSetId: done.setId, startedAt: done.endedAt!, targetSeconds: 90, adjustSeconds: 0, pausedMs: 0 },
    })
    expect(await errorPaths(WorkoutSessionModel.create(withTimer))).toContain('restTimer')
  })

  it('validates the rest countdown fields', async () => {
    const done = doneSet(1, 2)
    const session = sessionData(userId(), {
      exercises: [sessionExercise([done])],
      restTimer: { afterSetId: done.setId, startedAt: done.endedAt!, targetSeconds: 92, adjustSeconds: 7, pausedMs: -1 },
    })
    expect(await errorPaths(WorkoutSessionModel.create(session))).toEqual(['restTimer.adjustSeconds', 'restTimer.pausedMs', 'restTimer.targetSeconds'])
  })

  it('rejects an invalid time zone, start key and actual values', async () => {
    const bad = sessionData(userId(), {
      timeZone: 'Nowhere/City',
      startKey: 'short',
      exercises: [sessionExercise([doneSet(1, 2, { reps: 101, weightKg: 1000.5 }), doneSet(3, 4, { reps: 2.5 })])],
    })
    const paths = await errorPaths(WorkoutSessionModel.create(bad))
    expect(paths).toEqual(expect.arrayContaining(['timeZone', 'startKey', 'exercises.0.sets.0.reps', 'exercises.0.sets.0.weightKg', 'exercises.0.sets.1.reps']))
  })

  it('preserves the exercise snapshot after the custom exercise is renamed or deleted and the routine deleted', async () => {
    const owner = userId()
    const custom = await CustomExerciseModel.create({ userId: owner, name: 'Landmine Press', loadType: 'external', loading: 'bilateral' })
    const item = routineExercise({ source: 'custom', exerciseId: custom._id.toString(), name: custom.name })
    const routine = await WorkoutRoutineModel.create(routineData(owner, { name: 'Shoulders', exercises: [item] }))
    const session = await WorkoutSessionModel.create(
      sessionData(owner, {
        routineId: routine._id,
        routineName: routine.name,
        status: 'completed',
        finishedAt: at(5),
        exercises: [sessionExercise([doneSet(1, 2)], { itemId: item.itemId, source: 'custom', exerciseId: item.exerciseId, name: item.name })],
      }),
    )

    await CustomExerciseModel.updateOne({ _id: custom._id }, { $set: { name: 'Renamed' } })
    await CustomExerciseModel.deleteOne({ _id: custom._id })
    await WorkoutRoutineModel.deleteOne({ _id: routine._id })

    const stored = (await WorkoutSessionModel.findById(session._id).lean())!
    expect(stored).toMatchObject({ routineName: 'Shoulders', routineId: routine._id })
    expect(stored.exercises[0]).toMatchObject({ name: 'Landmine Press', exerciseKey: `custom:${custom._id.toString()}` })
  })

  it('accepts a session started at T0 with a rest countdown and a running set', async () => {
    const done = doneSet(1, 2)
    const running = { ...doneSet(4, 5), endedAt: undefined, weightKg: undefined, reps: undefined }
    const session = await WorkoutSessionModel.create(
      sessionData(userId(), {
        startedAt: T0,
        exercises: [sessionExercise([done, running])],
        restTimer: { afterSetId: done.setId, startedAt: done.endedAt!, targetSeconds: 90, adjustSeconds: 15, pausedMs: 0, dismissedAt: at(4) },
      }),
    )
    expect(session.restTimer).toMatchObject({ targetSeconds: 90, adjustSeconds: 15 })
  })
})
