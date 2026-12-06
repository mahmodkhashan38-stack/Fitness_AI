import { Types } from 'mongoose'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { CustomExerciseModel } from '../src/models/custom-exercise.js'
import { WorkoutRoutineModel } from '../src/models/workout-routine.js'
import { WorkoutSessionModel } from '../src/models/workout-session.js'
import { catalogExerciseIdentity, customExerciseIdentity, type ExerciseIdentity } from '../src/workouts/exercise-snapshot.js'
import { touchesGuardedPath, updatePaths } from '../src/models/workout-write-guard.js'
import { personalRecords } from '../src/workouts/records.js'
import { loadingConvention, loadingProblem, recordKey } from '../src/workouts/rules.js'
import { summarizeSession, type TimelineExercise, type TimelineSession, type TimelineSet } from '../src/workouts/timeline.js'
import { startTestDatabase } from './support/mongo.js'
import { at, doneSet, routineData, routineExercise, sessionData, sessionExercise } from './support/workouts.js'

/** FIT-31 schema extension of FIT-30: loading metadata, volume, total reps and records. */

const START = new Date('2026-11-25T10:00:00Z')
const min = (minutes: number) => new Date(START.getTime() + minutes * 60_000)
let ids = 0
const set = (weightKg: number | null, reps: number, overrides: Partial<TimelineSet> = {}): TimelineSet => {
  const start = (ids += 2)
  return { setId: `s${start}`, type: 'normal', weightKg, reps, startedAt: min(start), endedAt: min(start + 1), ...overrides }
}
const exercise = (loading: TimelineExercise['loading'], sets: TimelineSet[], loadType: TimelineExercise['loadType'] = 'external'): TimelineExercise => ({
  itemId: `e${(ids += 1)}`,
  loadType,
  loading,
  sets,
})
const summarize = (...exercises: TimelineExercise[]) =>
  summarizeSession({ status: 'completed', startedAt: START, finishedAt: min((ids += 2)), exercises } as TimelineSession & { finishedAt: Date })

const catalog = (id: string): ExerciseIdentity => {
  const identity = catalogExerciseIdentity(id)
  if (!identity) throw new Error(`missing ${id}`)
  return identity
}

describe('loading conventions (FIT-31)', () => {
  it('defines weight, reps, volume factor and total-reps factor for every mode and load type', () => {
    expect(loadingConvention('bilateral', 'external')).toEqual({ weight: 'total-load', reps: 'performed', volumeFactor: 1, totalRepsFactor: 1 })
    expect(loadingConvention('bilateral', 'bodyweight')).toEqual({ weight: 'added-load', reps: 'performed', volumeFactor: 1, totalRepsFactor: 1 })
    expect(loadingConvention('paired', 'external')).toEqual({ weight: 'per-implement', reps: 'per-arm', volumeFactor: 2, totalRepsFactor: 1 })
    expect(loadingConvention('unilateral', 'external')).toEqual({ weight: 'per-side', reps: 'per-side', volumeFactor: 2, totalRepsFactor: 2 })
    expect(loadingConvention('unilateral', 'bodyweight')).toEqual({ weight: 'total-added-load', reps: 'per-side', volumeFactor: 2, totalRepsFactor: 2 })
  })

  it('rejects loadings that do not fit the load type or equipment', () => {
    expect(loadingProblem('bilateral', 'external', 'barbell')).toBeNull()
    expect(loadingProblem('paired', 'external', 'dumbbell')).toBeNull()
    expect(loadingProblem('paired', 'external', undefined)).toBeNull()
    expect(loadingProblem('unilateral', 'bodyweight', 'bodyweight')).toBeNull()
    expect(loadingProblem('paired', 'external', 'barbell')).toMatch(/dumbbells/)
    expect(loadingProblem('paired', 'external', 'machine')).toMatch(/dumbbells/)
    expect(loadingProblem('paired', 'bodyweight', 'bodyweight')).toMatch(/external load/)
    for (const bad of ['double', '', 'Paired', null, undefined, 2, { $ne: null }]) expect(loadingProblem(bad, 'external')).toMatch(/loading must be/)
  })
})

describe('volume, total reps, max weight and estimated 1RM by loading (FIT-31)', () => {
  it('bilateral barbell: entered weight × reps', () => {
    const [bench] = summarize(exercise('bilateral', [set(100, 5), set(90, 8)])).exercises
    expect(bench).toMatchObject({ reps: 13, totalReps: 13, volumeKg: 1220, maxWeightKg: 100, maxReps: 8, bestE1rmKg: 116.7 })
  })

  it('paired dumbbells: one dumbbell × reps per arm × 2, multiplied exactly once', () => {
    const { exercises, session } = summarize(exercise('paired', [set(15, 10), set(17.5, 8)]))
    expect(exercises[0]).toMatchObject({ reps: 18, totalReps: 18, volumeKg: 2 * (15 * 10 + 17.5 * 8), maxWeightKg: 17.5 })
    // The 1RM estimate is per dumbbell, from the entered weight (never 35 kg).
    expect(exercises[0]!.bestE1rmKg).toBe(22.2)
    expect(session).toMatchObject({ totalReps: 18, volumeKg: 580 })
  })

  it('single dumbbell held with both hands is bilateral: its weight is not doubled', () => {
    expect(catalog('triceps.dumbbell-overhead-extension').loading).toBe('bilateral')
    const [extension] = summarize(exercise('bilateral', [set(30, 10)])).exercises
    expect(extension).toMatchObject({ volumeKg: 300, maxWeightKg: 30, totalReps: 10 })
  })

  it('unilateral: per-side weight × reps per side × 2; total reps count both sides', () => {
    const [row] = summarize(exercise('unilateral', [set(30, 10), set(30, 8)])).exercises
    expect(row).toMatchObject({ reps: 18, totalReps: 36, volumeKg: 1080, maxWeightKg: 30, maxReps: 10, bestE1rmKg: 40 })
  })

  it('bodyweight: never body mass, added weight only, no 1RM estimate', () => {
    const { exercises } = summarize(
      exercise('bilateral', [set(null, 20), set(0, 15)], 'bodyweight'), // push-ups, unweighted
      exercise('bilateral', [set(20, 8)], 'bodyweight'), // weighted pull-ups
      exercise('unilateral', [set(20, 8)], 'bodyweight'), // split squat holding 20 kg in total, 8 per leg
      exercise('unilateral', [set(null, 12)], 'bodyweight'), // unweighted walking lunge
    )
    expect(exercises[0]).toMatchObject({ reps: 35, totalReps: 35, volumeKg: 0, maxWeightKg: null, bestE1rmKg: null })
    expect(exercises[1]).toMatchObject({ volumeKg: 160, maxWeightKg: 20, bestE1rmKg: null })
    expect(exercises[2]).toMatchObject({ reps: 8, totalReps: 16, volumeKg: 320, maxWeightKg: 20, bestE1rmKg: null })
    expect(exercises[3]).toMatchObject({ reps: 12, totalReps: 24, volumeKg: 0, bestE1rmKg: null })
  })

  it('excludes warm-ups from reps, total reps, volume, max weight, max reps and the 1RM estimate', () => {
    const warmup = { type: 'warmup' as const }
    const { exercises, session } = summarize(
      exercise('paired', [set(40, 12, warmup), set(15, 10)]),
      exercise('unilateral', [set(50, 15, warmup), set(20, 6)]),
    )
    expect(exercises[0]).toMatchObject({ warmupSets: 1, completedSets: 1, reps: 10, totalReps: 10, volumeKg: 300, maxWeightKg: 15, maxReps: 10 })
    expect(exercises[1]).toMatchObject({ warmupSets: 1, completedSets: 1, reps: 6, totalReps: 12, volumeKg: 240, maxWeightKg: 20, maxReps: 6 })
    expect(session).toMatchObject({ warmupSets: 2, completedSets: 2, totalReps: 22, volumeKg: 540 })
  })

  it('gives the same volume for the same work entered by each convention', () => {
    const bilateral = summarize(exercise('bilateral', [set(60, 10)])).session.volumeKg
    const paired = summarize(exercise('paired', [set(30, 10)])).session.volumeKg
    const unilateral = summarize(exercise('unilateral', [set(30, 10)])).session.volumeKg
    expect([bilateral, paired, unilateral]).toEqual([600, 600, 600])
  })
})

describe('personal records (FIT-31)', () => {
  const summaryOf = (loading: TimelineExercise['loading'], weight: number, reps: number, loadType: TimelineExercise['loadType'] = 'external') =>
    summarize(exercise(loading, [set(weight, reps)], loadType)).exercises[0]!

  it('takes records from the summaries, as entered', () => {
    const key = 'catalog:biceps.dumbbell-curl'
    const records = personalRecords([
      { exerciseKey: key, loadType: 'external', loading: 'paired', summary: summaryOf('paired', 15, 10) },
      { exerciseKey: key, loadType: 'external', loading: 'paired', summary: summaryOf('paired', 17.5, 6) },
      { exerciseKey: key, loadType: 'external', loading: 'paired', summary: null },
    ])
    expect([...records.values()]).toEqual([
      { recordKey: `${key}#external/paired`, exerciseKey: key, loadType: 'external', loading: 'paired', maxWeightKg: 17.5, bestE1rmKg: 21, maxReps: 10, maxVolumeKg: 300, maxTotalReps: 10 },
    ])
  })

  it('never compares entries recorded with a different loading or load type', () => {
    const key = `custom:${new Types.ObjectId().toString()}`
    const records = personalRecords([
      { exerciseKey: key, loadType: 'external', loading: 'paired', summary: summaryOf('paired', 20, 8) }, // 20 kg per dumbbell
      { exerciseKey: key, loadType: 'external', loading: 'bilateral', summary: summaryOf('bilateral', 36, 8) }, // 36 kg in total
      { exerciseKey: key, loadType: 'bodyweight', loading: 'bilateral', summary: summaryOf('bilateral', 10, 12, 'bodyweight') },
    ])
    expect(records.size).toBe(3)
    expect(records.get(recordKey(key, 'external', 'paired'))!.maxWeightKg).toBe(20)
    expect(records.get(recordKey(key, 'external', 'bilateral'))!.maxWeightKg).toBe(36)
    expect(records.get(recordKey(key, 'bodyweight', 'bilateral'))).toMatchObject({ maxWeightKg: 10, bestE1rmKg: null, maxReps: 12 })
  })

  it('never reports a 1RM estimate for bodyweight, even from a forged summary', () => {
    const records = personalRecords([{ exerciseKey: 'catalog:back.pull-up', loadType: 'bodyweight', loading: 'bilateral', summary: { maxWeightKg: 20, bestE1rmKg: 99, maxReps: 8 } }])
    expect([...records.values()][0]!.bestE1rmKg).toBeNull()
  })
})

describe('query write guard (FIT-31)', () => {
  it('reads the paths an update writes', () => {
    expect(updatePaths({ $set: { name: 'x', 'exercises.0.loading': 'paired' }, $inc: { revision: 1 } })).toEqual(['name', 'exercises.0.loading', 'revision'])
    expect(updatePaths({ name: 'x' })).toEqual(['name'])
    expect(updatePaths({ $rename: { name: 'exercises' } })).toEqual(['name', 'exercises'])
    expect(updatePaths([{ $set: { name: 'x' } }])).toBeNull()
    expect(updatePaths(null)).toEqual([])
  })

  it('detects guarded fields, nested paths and parents of guarded fields', () => {
    const guarded = ['exercises', 'summary']
    expect(touchesGuardedPath(['name', 'revision'], guarded)).toBe(false)
    expect(touchesGuardedPath(['exercisesNote'], guarded)).toBe(false)
    for (const path of ['exercises', 'exercises.0.loading', 'exercises.$[].sets', 'summary.volumeKg']) expect(touchesGuardedPath([path], guarded)).toBe(true)
    expect(touchesGuardedPath(['loading'], ['loading'])).toBe(true)
    expect(touchesGuardedPath(null, guarded)).toBe(true)
  })
})

describe('trusted exercise metadata (FIT-31)', () => {
  it('builds catalog metadata from the catalog only', () => {
    expect(catalog('biceps.dumbbell-curl')).toEqual({
      source: 'catalog',
      exerciseId: 'biceps.dumbbell-curl',
      name: 'Dumbbell Curl',
      muscleGroup: 'biceps',
      equipment: 'dumbbell',
      loadType: 'external',
      loading: 'paired',
    })
    for (const id of ['biceps.unknown', '__proto__', 'constructor', '', null, 7]) expect(catalogExerciseIdentity(id)).toBeNull()
  })

  it('builds custom metadata from the stored custom exercise', () => {
    const _id = new Types.ObjectId()
    expect(customExerciseIdentity({ _id, name: 'Landmine Press', loadType: 'external', loading: 'unilateral' })).toEqual({
      source: 'custom',
      exerciseId: _id.toString(),
      name: 'Landmine Press',
      loadType: 'external',
      loading: 'unilateral',
    })
  })
})

describe('loading in the stored documents (FIT-31)', () => {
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
  async function errorMessages(promise: Promise<unknown>): Promise<string> {
    try {
      await promise
    } catch (error) {
      const errors = (error as { errors?: Record<string, { message: string }> }).errors
      if (errors) return Object.entries(errors).map(([path, value]) => `${path}: ${value.message}`).sort().join('\n')
      throw error
    }
    throw new Error('Expected the document to be rejected')
  }

  describe('custom exercises', () => {
    it('require a valid loading selection', async () => {
      const base = { userId: userId(), name: 'Landmine Press', loadType: 'external' as const }
      expect(await errorMessages(CustomExerciseModel.create(base))).toMatch(/^loading:/)
      expect(await errorMessages(CustomExerciseModel.create({ ...base, loading: 'double' } as never))).toMatch(/^loading:/)
      expect(await errorMessages(CustomExerciseModel.create({ ...base, loading: 'paired', equipment: 'barbell' }))).toMatch(/loading: paired loading needs dumbbells/)
      expect(await errorMessages(CustomExerciseModel.create({ ...base, loadType: 'bodyweight', loading: 'paired' }))).toMatch(/loading: paired loading needs an external load/)
      await expect(CustomExerciseModel.create({ ...base, loading: 'paired' })).resolves.toMatchObject({ loading: 'paired' })
      await expect(CustomExerciseModel.create({ ...base, name: 'Single-Leg Press', loading: 'unilateral', equipment: 'machine' })).resolves.toBeDefined()
    })

    it('can change loading later without changing recorded history', async () => {
      const owner = userId()
      const custom = await CustomExerciseModel.create({ userId: owner, name: 'Cable Curl Variant', loadType: 'external', loading: 'paired', equipment: 'cable' })
      const item = { ...customExerciseIdentity(custom), itemId: 'item-custom' }
      const session = await WorkoutSessionModel.create(
        sessionData(owner, { status: 'completed', finishedAt: at(5), exercises: [sessionExercise([doneSet(1, 2, { weightKg: 20, reps: 10 })], item)] }),
      )
      custom.loading = 'bilateral'
      await custom.save()
      const stored = (await WorkoutSessionModel.findById(session._id).lean())!
      expect(stored.exercises[0]).toMatchObject({ loading: 'paired', summary: { volumeKg: 400 } })
    })
  })

  describe('routine items and session exercises', () => {
    it('store the loading and require a valid one', async () => {
      const routine = await WorkoutRoutineModel.create(routineData(userId(), { exercises: [routineExercise({ ...catalog('biceps.dumbbell-curl') })] }))
      expect(routine.exercises[0]!.loading).toBe('paired')
      const missing = routineExercise()
      delete (missing as Partial<typeof missing>).loading
      expect(await errorMessages(WorkoutRoutineModel.create(routineData(userId(), { exercises: [missing] })))).toMatch(/exercises\.0\.loading/)
      const custom = { source: 'custom' as const, exerciseId: new Types.ObjectId().toString(), name: 'Custom' }
      expect(await errorMessages(WorkoutRoutineModel.create(routineData(userId(), { exercises: [routineExercise({ ...custom, loading: 'sideways' as never })] })))).toMatch(
        /exercises\.0\.loading/,
      )
      expect(
        await errorMessages(WorkoutSessionModel.create(sessionData(userId(), { exercises: [sessionExercise([], { ...custom, loadType: 'bodyweight', equipment: 'bodyweight', loading: 'paired' })] }))),
      ).toMatch(/exercises\.0\.loading: paired loading needs an external load/)
    })

    it('reject catalog items whose loading or load type differs from the catalog, or that are not in it', async () => {
      const curl = catalog('biceps.dumbbell-curl')
      for (const create of [
        (item: object) => WorkoutRoutineModel.create(routineData(userId(), { exercises: [routineExercise(item)] })),
        (item: object) => WorkoutSessionModel.create(sessionData(userId(), { exercises: [sessionExercise([], item)] })),
      ]) {
        expect(await errorMessages(create({ ...curl, loading: 'bilateral' }))).toMatch(/exercises\.0\.loading: must be the catalog's loading/)
        expect(await errorMessages(create({ ...curl, loading: 'unilateral' }))).toMatch(/exercises\.0\.loading: must be the catalog's loading/)
        expect(await errorMessages(create({ ...catalog('back.pull-up'), loadType: 'external', equipment: 'other' }))).toMatch(/exercises\.0\.loadType: must be the catalog's load type/)
        expect(await errorMessages(create({ ...curl, exerciseId: 'biceps.made-up-curl' }))).toMatch(/exercises\.0\.exerciseId: is not in the exercise catalog/)
        expect(await errorMessages(create({ ...curl, exerciseId: 'Biceps.Curl' }))).toMatch(/exercises\.0\.exerciseId: is not a valid catalog exercise id/)
      }
    })

    it('keep a recorded loading even after the catalog changes, and never let it be changed', async () => {
      const owner = userId()
      const created = await WorkoutSessionModel.create(
        sessionData(owner, {
          status: 'completed',
          finishedAt: at(5),
          exercises: [sessionExercise([doneSet(1, 2, { weightKg: 15, reps: 10 })], { ...catalog('biceps.dumbbell-curl'), itemId: 'old-curl' })],
        }),
      )
      expect(created.exercises[0]!.summary!.volumeKg).toBe(300)
      // Simulate history recorded under an earlier catalog version (dumbbell curl then entered as bilateral).
      await WorkoutSessionModel.collection.updateOne({ _id: created._id }, { $set: { 'exercises.0.loading': 'bilateral' } })

      const old = (await WorkoutSessionModel.findById(created._id))!
      old.exercises[0]!.notes = 'edited later'
      await old.save()
      expect(old.exercises[0]).toMatchObject({ loading: 'bilateral', notes: 'edited later' })
      expect(old.exercises[0]!.summary!.volumeKg).toBe(150) // recalculated with the stored convention
      expect(old.summary!.volumeKg).toBe(150)

      old.exercises[0]!.loading = 'paired'
      expect(await errorMessages(old.save())).toMatch(/exercises\.0\.loading: cannot change once recorded/)
      const again = (await WorkoutSessionModel.findById(created._id))!
      again.exercises[0]!.loadType = 'bodyweight'
      expect(await errorMessages(again.save())).toMatch(/exercises\.0\.loadType: cannot change once recorded/)

      // A new item added to the stored document is checked against the catalog.
      const third = (await WorkoutSessionModel.findById(created._id))!
      third.exercises.push(sessionExercise([], { ...catalog('biceps.hammer-curl'), loading: 'bilateral' }) as never)
      expect(await errorMessages(third.save())).toMatch(/exercises\.1\.loading: must be the catalog's loading/)
      // Re-pointing a stored item at another exercise is rejected: a different exercise needs a new item.
      const fourth = (await WorkoutSessionModel.findById(created._id))!
      fourth.exercises[0]!.exerciseId = 'biceps.hammer-curl'
      expect(await errorMessages(fourth.save())).toMatch(/exercises\.0\.exerciseId: cannot change once recorded/)
    })

    it('keep a stored item valid when the catalog no longer has its exercise', async () => {
      const owner = userId()
      const created = await WorkoutSessionModel.create(
        sessionData(owner, { status: 'completed', finishedAt: at(5), exercises: [sessionExercise([doneSet(1, 2)], { ...catalog('chest.barbell-bench-press'), itemId: 'retired' })] }),
      )
      // Simulate an exercise that a future catalog version no longer lists (ids are never removed; this checks robustness).
      await WorkoutSessionModel.collection.updateOne({ _id: created._id }, { $set: { 'exercises.0.exerciseId': 'chest.retired-press', 'exercises.0.exerciseKey': 'catalog:chest.retired-press' } })
      const loaded = (await WorkoutSessionModel.findById(created._id))!
      loaded.set('exercises', loaded.toObject().exercises.map((item) => ({ ...item, notes: 'still valid' })))
      await expect(loaded.save()).resolves.toBeDefined()
      expect(loaded.exercises[0]).toMatchObject({ exerciseId: 'chest.retired-press', notes: 'still valid' })
    })

    it('protect stored snapshots when the exercises array is replaced, reordered, or items are removed and re-added', async () => {
      const owner = userId()
      const custom = await CustomExerciseModel.create({ userId: owner, name: 'Cable Row Variant', loadType: 'external', loading: 'paired', equipment: 'cable' })
      const curl = { ...catalog('biceps.dumbbell-curl'), itemId: 'curl' }
      const row = { ...customExerciseIdentity(custom), itemId: 'row' }
      const created = await WorkoutSessionModel.create(
        sessionData(owner, {
          status: 'completed',
          finishedAt: at(9),
          exercises: [sessionExercise([doneSet(1, 2, { weightKg: 15, reps: 10 })], curl), sessionExercise([doneSet(4, 5, { weightKg: 20, reps: 10 })], row)],
        }),
      )
      const plain = () => created.toObject().exercises.map((item) => ({ ...item }))
      const load = async () => (await WorkoutSessionModel.findById(created._id))!

      // Replacing the whole array with a changed loading (custom item: no catalog to compare with).
      const replaced = await load()
      replaced.set('exercises', plain().map((item) => (item.itemId === 'row' ? { ...item, loading: 'bilateral' as const } : item)))
      expect(await errorMessages(replaced.save())).toMatch(/exercises\.1\.loading: cannot change once recorded/)

      // Reordered, with a changed name and load type.
      const reordered = await load()
      reordered.set('exercises', plain().reverse().map((item) => (item.itemId === 'curl' ? { ...item, name: 'Renamed', loadType: 'bodyweight' as const, equipment: 'bodyweight' as const } : item)))
      const reorderedErrors = await errorMessages(reordered.save())
      expect(reorderedErrors).toMatch(/exercises\.1\.name: cannot change once recorded/)
      expect(reorderedErrors).toMatch(/exercises\.1\.loadType: cannot change once recorded/)

      // Removed and re-added in one save, with the same itemId but another exercise.
      const reused = await load()
      reused.exercises.splice(0, 1)
      reused.exercises.push(sessionExercise([], { ...catalog('legs.leg-press'), itemId: 'curl' }) as never)
      expect(await errorMessages(reused.save())).toMatch(/exercises\.1\.(exerciseId|name|loading): cannot change once recorded/)

      // An unchanged replacement and a plain reorder are accepted, and history is unchanged.
      const unchanged = await load()
      unchanged.set('exercises', plain().reverse())
      await unchanged.save()
      const stored = (await WorkoutSessionModel.findById(created._id).lean())!
      expect(stored.exercises.map((item) => [item.itemId, item.loading, item.summary!.volumeKg])).toEqual([
        ['row', 'paired', 400],
        ['curl', 'paired', 300],
      ])

      // A removed item is gone from the stored document; its itemId can then name a new item (checked as new).
      const removed = await load()
      removed.exercises.splice(1, 1)
      await removed.save()
      removed.exercises.push(sessionExercise([], { ...catalog('legs.leg-press'), itemId: 'curl', loading: 'paired' }) as never)
      expect(await errorMessages(removed.save())).toMatch(/exercises\.1\.loading: (must be the catalog's loading|paired loading needs)/)
      const fresh = await load()
      fresh.exercises.push(sessionExercise([], { ...catalog('legs.leg-press'), itemId: 'curl' }) as never)
      await expect(fresh.save()).resolves.toBeDefined()
    })

    it('calculate weighted and unweighted unilateral bodyweight exercises (split squat, walking lunge)', async () => {
      const splitSquat = catalog('legs.bulgarian-split-squat')
      const lunge = catalog('legs.walking-lunge')
      for (const exercise of [splitSquat, lunge]) {
        expect(exercise).toMatchObject({ loadType: 'bodyweight', equipment: 'bodyweight', loading: 'unilateral' })
        expect(loadingConvention(exercise.loading, exercise.loadType)).toMatchObject({ weight: 'total-added-load', reps: 'per-side' })
      }
      const session = await WorkoutSessionModel.create(
        sessionData(userId(), {
          status: 'completed',
          finishedAt: at(20),
          exercises: [
            // Two 12 kg dumbbells = 24 kg held in total; 8 reps with each leg; a warm-up without weight.
            sessionExercise([doneSet(1, 2, { type: 'warmup', weightKg: null, reps: 10 }), doneSet(3, 4, { weightKg: 24, reps: 8 }), doneSet(5, 6, { weightKg: 24, reps: 6 })], splitSquat),
            // Walking lunges: one set with 20 kg held, one with body weight only (no weight entered).
            sessionExercise([doneSet(8, 9, { weightKg: 20, reps: 10 }), doneSet(10, 11, { weightKg: null, reps: 12 })], lunge),
          ],
        }),
      )
      expect(session.exercises[0]!.summary).toMatchObject({ reps: 14, totalReps: 28, volumeKg: 24 * 14 * 2, maxWeightKg: 24, maxReps: 8, bestE1rmKg: null, warmupSets: 1 })
      expect(session.exercises[1]!.summary).toMatchObject({ reps: 22, totalReps: 44, volumeKg: 400, maxWeightKg: 20, maxReps: 12, bestE1rmKg: null })
      expect(session.summary).toMatchObject({ totalReps: 72, volumeKg: 672 + 400 })
    })

    it('keep personal records apart after a custom exercise changes its loading', async () => {
      const owner = userId()
      const custom = await CustomExerciseModel.create({ userId: owner, name: 'Cable Press', loadType: 'external', loading: 'paired', equipment: 'cable' })
      const before = await WorkoutSessionModel.create(
        sessionData(owner, { status: 'completed', finishedAt: at(5), exercises: [sessionExercise([doneSet(1, 2, { weightKg: 30, reps: 10 })], customExerciseIdentity(custom))] }),
      )
      custom.loading = 'bilateral'
      await custom.save()
      const after = await WorkoutSessionModel.create(
        sessionData(owner, { status: 'completed', finishedAt: at(5), exercises: [sessionExercise([doneSet(1, 2, { weightKg: 50, reps: 10 })], customExerciseIdentity(custom))] }),
      )
      const history = await WorkoutSessionModel.find({ userId: owner, status: 'completed', 'exercises.exerciseKey': `custom:${custom._id.toString()}` }).lean()
      expect(history.map((session) => session._id.toString()).sort()).toEqual([before._id.toString(), after._id.toString()].sort())
      const records = personalRecords(history.flatMap((session) => session.exercises))
      expect([...records.values()].map((record) => [record.loading, record.maxWeightKg]).sort()).toEqual([
        ['bilateral', 50],
        ['paired', 30],
      ])
    })

    it('protect snapshots on the same document instance after it was first saved', async () => {
      const owner = userId()
      const custom = await CustomExerciseModel.create({ userId: owner, name: 'Machine Variant', loadType: 'external', loading: 'unilateral', equipment: 'machine' })
      const session = await WorkoutSessionModel.create(sessionData(owner, { exercises: [sessionExercise([], { ...customExerciseIdentity(custom), itemId: 'same' })] }))
      session.exercises[0]!.loading = 'bilateral'
      expect(await errorMessages(session.save())).toMatch(/exercises\.0\.loading: cannot change once recorded/)
    })

    it('protect stored routine items the same way', async () => {
      const owner = userId()
      const routine = await WorkoutRoutineModel.create(routineData(owner, { exercises: [routineExercise({ ...catalog('biceps.hammer-curl'), itemId: 'hammer' })] }))
      const loaded = (await WorkoutRoutineModel.findById(routine._id))!
      loaded.set('exercises', loaded.toObject().exercises.map((item) => ({ ...item, loading: 'unilateral' as const, restSeconds: 120 })))
      expect(await errorMessages(loaded.save())).toMatch(/exercises\.0\.loading: cannot change once recorded/)
      const edited = (await WorkoutRoutineModel.findById(routine._id))!
      edited.set('exercises', edited.toObject().exercises.map((item) => ({ ...item, restSeconds: 120, notes: 'slow' })))
      await expect(edited.save()).resolves.toMatchObject({ exercises: [{ loading: 'paired', restSeconds: 120, notes: 'slow' }] })
    })

    it('reject query writes that would bypass the snapshot and loading rules', async () => {
      const owner = userId()
      const routine = await WorkoutRoutineModel.create(routineData(owner, { exercises: [routineExercise({ ...catalog('biceps.dumbbell-curl'), itemId: 'curl' })] }))
      const session = await WorkoutSessionModel.create(
        sessionData(owner, { status: 'completed', finishedAt: at(5), exercises: [sessionExercise([doneSet(1, 2)], { ...catalog('biceps.dumbbell-curl'), itemId: 'curl' })] }),
      )
      const custom = await CustomExerciseModel.create({ userId: owner, name: 'Guarded', loadType: 'external', loading: 'paired', equipment: 'cable' })
      const refused = /can only be changed by saving the document/
      await expect(WorkoutRoutineModel.updateOne({ _id: routine._id }, { $set: { 'exercises.0.loading': 'bilateral' } })).rejects.toThrow(refused)
      await expect(WorkoutRoutineModel.updateOne({ _id: routine._id }, { exercises: [] })).rejects.toThrow(refused)
      await expect(WorkoutRoutineModel.findOneAndUpdate({ _id: routine._id }, { $push: { exercises: routineExercise() } })).rejects.toThrow(refused)
      await expect(WorkoutRoutineModel.updateMany({ userId: owner }, { $rename: { name: 'exercises' } })).rejects.toThrow(refused)
      await expect(WorkoutRoutineModel.updateOne({ _id: routine._id }, [{ $set: { name: 'x' } }], { updatePipeline: true })).rejects.toThrow(refused)
      await expect(WorkoutRoutineModel.replaceOne({ _id: routine._id }, { userId: owner, name: 'Replaced', exercises: [] })).rejects.toThrow(refused)
      await expect(WorkoutSessionModel.updateOne({ _id: session._id }, { $set: { 'exercises.$[].loading': 'unilateral' } })).rejects.toThrow(refused)
      await expect(WorkoutSessionModel.updateOne({ _id: session._id }, { $set: { 'summary.volumeKg': 1 } })).rejects.toThrow(refused)
      await expect(WorkoutSessionModel.findOneAndReplace({ _id: session._id }, {})).rejects.toThrow(refused)
      await expect(WorkoutSessionModel.bulkWrite([{ updateOne: { filter: { _id: session._id }, update: { $set: { 'exercises.0.loading': 'bilateral' } } } }])).rejects.toThrow(refused)
      await expect(WorkoutSessionModel.insertMany([sessionData(owner)], { lean: true })).rejects.toThrow(refused)
      await expect(WorkoutRoutineModel.insertMany([routineData(owner)])).rejects.toThrow(refused)
      await expect(CustomExerciseModel.insertMany([{ userId: owner, name: 'Bulk', loadType: 'bodyweight', loading: 'paired' }], { lean: true })).rejects.toThrow(refused)
      await expect(CustomExerciseModel.updateOne({ _id: custom._id }, { $set: { equipment: 'barbell' } })).rejects.toThrow(refused)
      await expect(CustomExerciseModel.updateOne({ _id: custom._id }, { loadType: 'bodyweight' })).rejects.toThrow(refused)

      // Nothing changed; other fields can still be updated with a query (e.g. a revision-checked rename).
      expect((await WorkoutSessionModel.findById(session._id).lean())!.exercises[0]!.loading).toBe('paired')
      expect((await WorkoutRoutineModel.findById(routine._id).lean())!.exercises[0]!.loading).toBe('paired')
      await expect(WorkoutRoutineModel.updateOne({ _id: routine._id, revision: 0 }, { $set: { name: 'Arms' }, $inc: { revision: 1 } })).resolves.toMatchObject({ modifiedCount: 1 })
      await expect(CustomExerciseModel.updateOne({ _id: custom._id }, { $set: { name: 'Renamed' } })).resolves.toMatchObject({ modifiedCount: 1 })
      await expect(WorkoutSessionModel.deleteMany({ userId: owner })).resolves.toMatchObject({ deletedCount: 1 })
    })

    it('recalculate the summary from the stored loading on every save, ignoring a submitted summary', async () => {
      const owner = userId()
      const forged = { durationMs: 1, activeSetMs: 1, restMs: 1, transitionMs: 1, unattributedMs: 0, completedSets: 9, warmupSets: 0, totalReps: 9, volumeKg: 9, untimedSets: 0 }
      const session = await WorkoutSessionModel.create(
        sessionData(owner, {
          status: 'completed',
          finishedAt: at(10),
          summary: forged,
          exercises: [
            sessionExercise([doneSet(1, 2, { type: 'warmup', weightKg: 10, reps: 12 }), doneSet(3, 4, { weightKg: 30, reps: 10 })], { ...catalog('back.one-arm-dumbbell-row') }),
            sessionExercise([doneSet(5, 6, { weightKg: 15, reps: 12 })], { ...catalog('shoulders.dumbbell-lateral-raise') }),
            sessionExercise([doneSet(7, 8, { weightKg: null, reps: 15 })], { ...catalog('chest.push-up') }),
          ],
        }),
      )
      expect(session.exercises.map((item) => item.summary!.volumeKg)).toEqual([600, 360, 0])
      expect(session.exercises.map((item) => item.summary!.totalReps)).toEqual([20, 12, 15])
      expect(session.summary).toMatchObject({ completedSets: 3, warmupSets: 1, totalReps: 47, volumeKg: 960 })

      // A corrected set changes the summary on the next save.
      session.exercises[0]!.sets[1]!.reps = 8
      session.exercises[0]!.sets[1]!.corrected = true
      await session.save()
      const stored = (await WorkoutSessionModel.findById(session._id).lean())!
      expect(stored.exercises[0]!.summary).toMatchObject({ reps: 8, totalReps: 16, volumeKg: 480, maxWeightKg: 30, bestE1rmKg: 38 })
      expect(stored.summary).toMatchObject({ totalReps: 43, volumeKg: 840 })
    })
  })
})
