import { Types } from 'mongoose'
import { WorkoutRoutineModel } from '../models/workout-routine.js'
import { WorkoutSessionModel, type SessionExercise } from '../models/workout-session.js'
import { HttpError } from '../utils/http-error.js'
import { validationError } from '../utils/validation.js'
import { buildComparison, type ComparisonResult, type ComparisonWorkoutSource } from '../workouts/comparison.js'
import { exerciseKey, type Loading, type LoadType } from '../workouts/rules.js'
import { parseExerciseKeys } from '../workouts/session-validation.js'

/**
 * Exercise comparison (FIT-55): which routines and exercises can be compared, and one exercise
 * across the latest completed workouts of one routine. Read-only; every query filters by `userId`.
 * Like the rest of the history analytics (workout-history-service), everything is worked out from
 * the completed workouts on each request, so completing, editing (FIT-52) or deleting a workout is
 * reflected at once and nothing derived is stored.
 *
 * Routines are identified by `routineId` (stable across renames); a deleted routine keeps its
 * workouts and is shown with the name of its most recent one. Workouts started without a routine
 * form the group "none". Exercises are identified by `exerciseKey` (`catalog:<id>`/`custom:<id>`).
 */

export const NO_ROUTINE = 'none'
export const NO_ROUTINE_NAME = 'Without a routine'
export const COMPARISON_WORKOUTS = [2, 3, 6] as const
export type ComparisonWorkouts = (typeof COMPARISON_WORKOUTS)[number]

const OBJECT_ID = /^[a-f\d]{24}$/i
const routineNotFound = () => new HttpError(404, 'ROUTINE_NOT_FOUND', 'That routine isn’t in your workouts.')

// ---------------------------------------------------------------------------------------------
// Options

export interface ComparisonOptionExercise {
  exerciseKey: string
  name: string
  /** In the routine as it is now (false: done in it before, no longer planned). */
  inRoutine: boolean
  /** Completed workouts of this routine with the exercise. */
  workouts: number
  lastPerformedAt: string | null
}

export interface ComparisonOptionRoutine {
  /** Null: workouts started without a routine (query value "none"). */
  routineId: string | null
  name: string
  deleted: boolean
  lastPerformedAt: string | null
  exercises: ComparisonOptionExercise[]
}

export async function comparisonOptions(userId: Types.ObjectId): Promise<{ routines: ComparisonOptionRoutine[] }> {
  const [routines, history, pairs] = await Promise.all([
    WorkoutRoutineModel.find({ userId }, { name: 1, 'exercises.source': 1, 'exercises.exerciseId': 1, 'exercises.name': 1 })
      .sort({ createdAt: 1 })
      .lean<{ _id: Types.ObjectId; name: string; exercises: Pick<SessionExercise, 'source' | 'exerciseId' | 'name'>[] }[]>(),
    // Each routine's most recent workout (its latest name, when the routine is gone).
    WorkoutSessionModel.aggregate<{ _id: Types.ObjectId | null; name: string; last: Date }>([
      { $match: { userId, status: 'completed' } },
      { $sort: { localStartDate: -1, startedAt: -1 } },
      { $group: { _id: '$routineId', name: { $first: '$routineName' }, last: { $first: '$startedAt' } } },
    ]),
    // Routine × exercise: workouts (each counted once, also with the exercise twice), latest name and date.
    WorkoutSessionModel.aggregate<{ _id: { routine: Types.ObjectId | null; key: string }; name: string; last: Date; workouts: number }>([
      { $match: { userId, status: 'completed' } },
      { $project: { routineId: 1, startedAt: 1, localStartDate: 1, exercises: { exerciseKey: 1, name: 1 } } },
      { $unwind: '$exercises' },
      { $group: { _id: { routine: '$routineId', key: '$exercises.exerciseKey', session: '$_id' }, name: { $first: '$exercises.name' }, startedAt: { $first: '$startedAt' }, localStartDate: { $first: '$localStartDate' } } },
      { $sort: { localStartDate: -1, startedAt: -1 } },
      { $group: { _id: { routine: '$_id.routine', key: '$_id.key' }, name: { $first: '$name' }, last: { $first: '$startedAt' }, workouts: { $sum: 1 } } },
    ]),
  ])

  const idOf = (value: Types.ObjectId | null | undefined) => (value ? value.toString() : null)
  const done = new Map<string, Map<string, { name: string; last: Date; workouts: number }>>()
  for (const pair of pairs) {
    const routine = String(idOf(pair._id.routine))
    if (!done.has(routine)) done.set(routine, new Map())
    done.get(routine)!.set(pair._id.key, { name: pair.name, last: pair.last, workouts: pair.workouts })
  }
  const lastOf = new Map(history.map((row) => [String(idOf(row._id)), row]))

  const entry = (routineId: string | null, name: string, deleted: boolean, planned: { key: string; name: string }[]): ComparisonOptionRoutine => {
    const history = done.get(String(routineId)) ?? new Map()
    const seen = new Set<string>()
    const exercises: ComparisonOptionExercise[] = []
    for (const item of planned) {
      if (seen.has(item.key)) continue
      seen.add(item.key)
      const past = history.get(item.key)
      exercises.push({ exerciseKey: item.key, name: item.name, inRoutine: true, workouts: past?.workouts ?? 0, lastPerformedAt: past ? past.last.toISOString() : null })
    }
    const former = [...history].filter(([key]) => !seen.has(key)).sort((a, b) => b[1].last.getTime() - a[1].last.getTime() || a[1].name.localeCompare(b[1].name))
    for (const [key, past] of former) exercises.push({ exerciseKey: key, name: past.name, inRoutine: false, workouts: past.workouts, lastPerformedAt: past.last.toISOString() })
    const last = lastOf.get(String(routineId))?.last ?? null
    return { routineId, name, deleted, lastPerformedAt: last ? last.toISOString() : null, exercises }
  }

  const current = new Set(routines.map((routine) => routine._id.toString()))
  const options = routines.map((routine) =>
    entry(
      routine._id.toString(),
      routine.name,
      false,
      routine.exercises.map((exercise) => ({ key: exerciseKey(exercise.source, exercise.exerciseId), name: exercise.name })),
    ),
  )
  for (const row of history) {
    const id = idOf(row._id)
    if (id !== null && current.has(id)) continue
    options.push(entry(id, id === null ? NO_ROUTINE_NAME : row.name, id !== null, []))
  }
  options.sort((a, b) => (b.lastPerformedAt ?? '').localeCompare(a.lastPerformedAt ?? '') || a.name.localeCompare(b.name))
  return { routines: options }
}

// ---------------------------------------------------------------------------------------------
// Comparison

export interface ComparisonQuery {
  /** Null: workouts without a routine. */
  routineId: string | null
  exerciseKey: string
  workouts: ComparisonWorkouts
}

/** `routineId` (an id or "none"), `exerciseKey` (exactly one) and `workouts` (2, 3 or 6); anything else is 400. */
export function parseComparisonQuery(query: Record<string, unknown>): ComparisonQuery {
  const fields: Record<string, string> = {}
  const { routineId, exerciseKey: key, workouts } = query
  if (!(typeof routineId === 'string' && (routineId === NO_ROUTINE || OBJECT_ID.test(routineId)))) fields.routineId = 'Choose one of your routines.'
  let exercise = ''
  try {
    const keys = parseExerciseKeys(key)
    if (keys.length !== 1 || keys[0] !== key) throw new Error('one key')
    exercise = keys[0]!
  } catch {
    fields.exerciseKey = 'Choose one exercise.'
  }
  const count = typeof workouts === 'string' ? Number(workouts) : NaN
  if (!(COMPARISON_WORKOUTS as readonly number[]).includes(count) || String(count) !== workouts) fields.workouts = 'Compare the last 2, 3 or 6 workouts.'
  if (Object.keys(fields).length > 0) throw validationError(fields)
  return { routineId: routineId === NO_ROUTINE ? null : (routineId as string), exerciseKey: exercise, workouts: count as ComparisonWorkouts }
}

export interface ExerciseComparison extends ComparisonResult {
  routine: { routineId: string | null; name: string; deleted: boolean }
  exerciseKey: string
}

type HistoryRow = {
  _id: Types.ObjectId
  startedAt: Date
  localStartDate: string
  timeZone: string
  routineId: Types.ObjectId | null
  routineName: string
  exercises: Pick<SessionExercise, 'name' | 'loadType' | 'loading' | 'summary' | 'sets'>[]
}

const round2 = (value: number) => Math.round(value * 100) / 100
const larger = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b))

/**
 * One source per workout and convention: items of the same exercise in one workout are merged (sets in
 * order, summaries added up; maxima kept), as one exercise of that workout.
 */
function sourcesOf(row: HistoryRow): ComparisonWorkoutSource[] {
  const byConvention = new Map<string, ComparisonWorkoutSource>()
  for (const item of row.exercises) {
    if (!item.summary) continue
    const conventionKey = `${item.loadType}/${item.loading}`
    const sets = item.sets
      .filter((set) => set.endedAt instanceof Date)
      .map((set) => ({ type: set.type, weightKg: typeof set.weightKg === 'number' ? set.weightKg : null, reps: set.reps ?? 0 }))
    const existing = byConvention.get(conventionKey)
    if (!existing) {
      const s = item.summary
      byConvention.set(conventionKey, {
        sessionId: row._id.toString(),
        startedAt: row.startedAt,
        localStartDate: row.localStartDate,
        timeZone: row.timeZone,
        routineId: row.routineId ? row.routineId.toString() : null,
        routineName: row.routineName,
        name: item.name,
        loadType: item.loadType as LoadType,
        loading: item.loading as Loading,
        sets,
        summary: { completedSets: s.completedSets, warmupSets: s.warmupSets, reps: s.reps, totalReps: s.totalReps, volumeKg: s.volumeKg, maxWeightKg: s.maxWeightKg, maxReps: s.maxReps, bestE1rmKg: s.bestE1rmKg },
      })
      continue
    }
    const a = existing.summary
    const b = item.summary
    existing.sets.push(...sets)
    existing.summary = {
      completedSets: a.completedSets + b.completedSets,
      warmupSets: a.warmupSets + b.warmupSets,
      reps: a.reps + b.reps,
      totalReps: a.totalReps + b.totalReps,
      volumeKg: round2(a.volumeKg + b.volumeKg),
      maxWeightKg: larger(a.maxWeightKg, b.maxWeightKg),
      maxReps: larger(a.maxReps, b.maxReps),
      bestE1rmKg: larger(a.bestE1rmKg, b.bestE1rmKg),
    }
  }
  return [...byConvention.values()]
}

async function resolveRoutine(userId: Types.ObjectId, routineId: string | null): Promise<ExerciseComparison['routine']> {
  if (routineId === null) return { routineId: null, name: NO_ROUTINE_NAME, deleted: false }
  const routine = await WorkoutRoutineModel.findOne({ _id: routineId, userId }, { name: 1 }).lean()
  if (routine) return { routineId, name: routine.name, deleted: false }
  const latest = await WorkoutSessionModel.findOne({ userId, routineId: new Types.ObjectId(routineId), status: 'completed' }, { routineName: 1 }).sort({ localStartDate: -1, startedAt: -1 }).lean()
  if (!latest) throw routineNotFound()
  return { routineId, name: latest.routineName, deleted: true }
}

export async function exerciseComparison(userId: Types.ObjectId, { routineId, exerciseKey: key, workouts }: ComparisonQuery): Promise<ExerciseComparison> {
  const routine = await resolveRoutine(userId, routineId)
  // Every completed workout with the exercise (records are all-time), through the completed_by_exercise
  // index; only that exercise's items and the fields the comparison reads.
  const rows = await WorkoutSessionModel.aggregate<HistoryRow>([
    { $match: { userId, 'exercises.exerciseKey': key, status: 'completed' } },
    {
      $project: {
        startedAt: 1,
        localStartDate: 1,
        timeZone: 1,
        routineId: 1,
        routineName: 1,
        exercises: { $filter: { input: '$exercises', as: 'item', cond: { $eq: ['$$item.exerciseKey', key] } } },
      },
    },
    { $project: { startedAt: 1, localStartDate: 1, timeZone: 1, routineId: 1, routineName: 1, exercises: { name: 1, loadType: 1, loading: 1, summary: 1, sets: { type: 1, weightKg: 1, reps: 1, endedAt: 1 } } } },
  ])
  const comparison = buildComparison(rows.flatMap(sourcesOf), { relevant: (source) => source.routineId === routineId, workouts })
  return { routine, exerciseKey: key, ...comparison }
}
