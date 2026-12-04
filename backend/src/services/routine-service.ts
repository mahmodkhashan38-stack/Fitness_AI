import { randomUUID } from 'node:crypto'
import mongoose, { type ClientSession, type Types } from 'mongoose'
import { CustomExerciseModel } from '../models/custom-exercise.js'
import type { ExerciseSnapshot } from '../models/workout-parts.js'
import { WorkoutRoutineModel, type PlannedSet, type RoutineExercise, type WorkoutRoutine } from '../models/workout-routine.js'
import { HttpError } from '../utils/http-error.js'
import { validationError } from '../utils/validation.js'
import { catalogExerciseIdentity, customExerciseIdentity, type ExerciseIdentity } from '../workouts/exercise-snapshot.js'
import { routineNotFound, type PlannedSetInput, type RoutineInput, type RoutineItemInput, type RoutineReplacement } from '../workouts/routine-validation.js'
import { normaliseWorkoutName, WORKOUT_LIMITS, type Equipment, type ExerciseSource, type Loading, type LoadType, type MuscleGroup, type SetType } from '../workouts/rules.js'
import { lockAccountForWrite } from './account-write-guard.js'

/**
 * A user's workout routines (FIT-34, WM-5). Every query is filtered by the session's user id, so
 * another user's routine is reported exactly like one that doesn't exist (404).
 *
 * - Exercise metadata is built here (FIT-31): catalog items from the catalog, custom items from the
 *   user's own custom exercise. An item whose itemId is already stored keeps its stored snapshot.
 * - Create, replace and duplicate run in a transaction that first calls `lockAccountForWrite`: no
 *   write survives a concurrent account deletion, the 50-routine limit is counted reliably, and
 *   concurrent replacements conflict and retry, so a stale revision is always detected.
 * - Replacing loads the document, checks the revision, applies the new items and `save()`s it.
 *   Query writes are never used (the model refuses them for `exercises`).
 * - Deleting a routine never changes a workout session (sessions keep their own copies).
 */

/**
 * A planned set in a response (FIT-49). Exact sets carry `reps`; during the expand phase they also
 * carry `minReps = maxReps = reps`, so a cached previous app (which requires the range) still reads
 * them as an "N–N" range. Sets stored before FIT-49 carry only their range.
 */
export interface PublicPlannedSet {
  setId: string
  type: SetType
  reps?: number
  minReps: number
  maxReps: number
  weightKg?: number
}

export interface PublicRoutineExercise {
  itemId: string
  source: ExerciseSource
  exerciseId: string
  name: string
  muscleGroup?: MuscleGroup
  equipment?: Equipment
  loadType: LoadType
  loading: Loading
  restSeconds: number
  notes?: string
  sets: PublicPlannedSet[]
}

export interface PublicRoutine {
  id: string
  name: string
  exercises: PublicRoutineExercise[]
  revision: number
  lastPerformedAt?: string
  createdAt: string
  updatedAt: string
}

export interface RoutineSummary {
  id: string
  name: string
  exerciseCount: number
  revision: number
  lastPerformedAt?: string
  updatedAt: string
}

/** Documents stored before revisions were used may lack `revision`; lean reads don't apply defaults. */
type StoredRoutine = Omit<WorkoutRoutine, 'revision'> & { revision?: number }

function toPublicSet(set: PlannedSet): PublicPlannedSet {
  return {
    setId: set.setId,
    type: set.type,
    ...(typeof set.reps === 'number' ? { reps: set.reps } : {}),
    minReps: set.minReps,
    maxReps: set.maxReps,
    ...(typeof set.weightKg === 'number' ? { weightKg: set.weightKg } : {}),
  }
}

/**
 * The stored form of a requested set (FIT-49, expand phase). Exact reps are stored as `reps` plus
 * the mirrored range the previous release requires. A range is stored as a range and never
 * converted, with one exception that keeps data, not changes it: a cached previous app sends an
 * exact set back as its "N–N" mirror, so a range whose set is stored as exactly N stays exact.
 */
function toStoredSet(set: PlannedSetInput, stored: ReadonlyMap<string, PlannedSet>): PlannedSet {
  const base = { setId: set.setId, type: set.type, ...(set.weightKg !== undefined ? { weightKg: set.weightKg } : {}) }
  if (typeof set.reps === 'number') return { ...base, reps: set.reps, minReps: set.reps, maxReps: set.reps }
  const before = stored.get(set.setId)
  if (typeof before?.reps === 'number' && set.minReps === before.reps && set.maxReps === before.reps) {
    return { ...base, reps: before.reps, minReps: before.reps, maxReps: before.reps }
  }
  return { ...base, minReps: set.minReps!, maxReps: set.maxReps! }
}

function toPublicExercise(exercise: RoutineExercise): PublicRoutineExercise {
  return {
    itemId: exercise.itemId,
    source: exercise.source,
    exerciseId: exercise.exerciseId,
    name: exercise.name,
    ...(exercise.muscleGroup ? { muscleGroup: exercise.muscleGroup } : {}),
    ...(exercise.equipment ? { equipment: exercise.equipment } : {}),
    loadType: exercise.loadType,
    loading: exercise.loading,
    restSeconds: exercise.restSeconds,
    ...(exercise.notes ? { notes: exercise.notes } : {}),
    sets: exercise.sets.map(toPublicSet),
  }
}

export function toPublicRoutine(routine: StoredRoutine): PublicRoutine {
  return {
    id: routine._id.toString(),
    name: routine.name,
    exercises: routine.exercises.map(toPublicExercise),
    revision: routine.revision ?? 0,
    ...(routine.lastPerformedAt ? { lastPerformedAt: routine.lastPerformedAt.toISOString() } : {}),
    createdAt: routine.createdAt.toISOString(),
    updatedAt: routine.updatedAt.toISOString(),
  }
}

const limitReached = () =>
  new HttpError(409, 'ROUTINE_LIMIT', `You can have at most ${WORKOUT_LIMITS.routinesPerUser} routines. Delete one to add another.`)

/** Friendly messages for the model's FIT-31 rules (shared with the session service); anything else gets a generic one (Mongoose messages may echo values). */
function modelMessage(message: string): string {
  if (message.includes('cannot change once recorded')) return 'This item already holds another exercise. Add it as a new item.'
  if (message.includes('is not in the exercise catalog') || message.includes("must be the catalog's")) return 'Choose an exercise from the catalog.'
  return 'Check this field.'
}

/**
 * A model validation error (defence in depth: the request validation and identity building run
 * first) is 400 VALIDATION_FAILED. Anything else, e.g. a GuardedWriteError, is a server bug (500).
 */
export async function mapWriteErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof mongoose.Error.ValidationError) {
      throw validationError(Object.fromEntries(Object.entries(error.errors).map(([path, item]) => [path, modelMessage(item.message)])))
    }
    throw error
  }
}

export const identityOf = (snapshot: ExerciseSnapshot): ExerciseIdentity => ({
  source: snapshot.source,
  exerciseId: snapshot.exerciseId,
  name: snapshot.name,
  ...(snapshot.muscleGroup ? { muscleGroup: snapshot.muscleGroup } : {}),
  ...(snapshot.equipment ? { equipment: snapshot.equipment } : {}),
  loadType: snapshot.loadType,
  loading: snapshot.loading,
})

/** The user's own custom exercises among `ids`, by id (one query). */
export async function ownCustomExercises(userId: Types.ObjectId, ids: string[], session: ClientSession): Promise<Map<string, ExerciseIdentity>> {
  if (ids.length === 0) return new Map()
  const exercises = await CustomExerciseModel.find({ _id: { $in: [...new Set(ids)] }, userId }).session(session)
  return new Map(exercises.map((exercise) => [exercise._id.toString(), customExerciseIdentity(exercise)]))
}

/**
 * The stored items for a create or replacement. An itemId that is already stored keeps its stored
 * exercise (FIT-31: reusing it for another exercise is a 400); a new item gets trusted metadata
 * from the catalog or the user's own custom exercise (an unknown or foreign id is a 400).
 */
async function buildItems(
  userId: Types.ObjectId,
  items: RoutineItemInput[],
  stored: ReadonlyMap<string, ExerciseSnapshot>,
  storedSets: ReadonlyMap<string, PlannedSet>,
  session: ClientSession,
): Promise<RoutineExercise[]> {
  const custom = await ownCustomExercises(
    userId,
    items.filter((item) => item.source === 'custom' && !stored.has(item.itemId)).map((item) => item.exerciseId),
    session,
  )
  const fields: Record<string, string> = {}
  const built = items.map((item, e): RoutineExercise | undefined => {
    const before = stored.get(item.itemId)
    let identity: ExerciseIdentity | null
    if (before) {
      if (before.source !== item.source || before.exerciseId !== item.exerciseId) {
        fields[`exercises.${e}.exerciseId`] = 'This item already holds another exercise. Add it as a new item.'
        return undefined
      }
      identity = identityOf(before)
    } else {
      identity = item.source === 'catalog' ? catalogExerciseIdentity(item.exerciseId) : (custom.get(item.exerciseId) ?? null)
      if (!identity) {
        fields[`exercises.${e}.exerciseId`] = 'Choose an exercise from the catalog or your own exercises.'
        return undefined
      }
    }
    return {
      itemId: item.itemId,
      ...identity,
      restSeconds: item.restSeconds,
      ...(item.notes ? { notes: item.notes } : {}),
      sets: item.sets.map((set) => toStoredSet(set, storedSets)),
    }
  })
  if (Object.keys(fields).length > 0) throw validationError(fields)
  return built as RoutineExercise[]
}

/** Same JSON as the response, so "nothing changed" means exactly what the client would see. */
const contentKey = (name: string, exercises: RoutineExercise[]) => JSON.stringify({ name, exercises: exercises.map(toPublicExercise) })

export async function listRoutines(userId: Types.ObjectId): Promise<{ routines: RoutineSummary[] }> {
  // At most WORKOUT_LIMITS.routinesPerUser documents, newest change first ({ userId, updatedAt } index).
  const routines = await WorkoutRoutineModel.aggregate<{
    _id: Types.ObjectId
    name: string
    exerciseCount: number
    revision?: number
    lastPerformedAt?: Date
    updatedAt: Date
  }>([
    { $match: { userId } },
    { $sort: { updatedAt: -1, _id: -1 } },
    { $project: { name: 1, exerciseCount: { $size: '$exercises' }, revision: 1, lastPerformedAt: 1, updatedAt: 1 } },
  ])
  return {
    routines: routines.map((routine) => ({
      id: routine._id.toString(),
      name: routine.name,
      exerciseCount: routine.exerciseCount,
      revision: routine.revision ?? 0,
      ...(routine.lastPerformedAt ? { lastPerformedAt: routine.lastPerformedAt.toISOString() } : {}),
      updatedAt: routine.updatedAt.toISOString(),
    })),
  }
}

export async function getRoutine(userId: Types.ObjectId, id: string): Promise<PublicRoutine> {
  const routine = await WorkoutRoutineModel.findOne({ _id: id, userId }).lean()
  if (!routine) throw routineNotFound()
  return toPublicRoutine(routine)
}

async function createInTransaction(userId: Types.ObjectId, session: ClientSession, data: { name: string; exercises: RoutineExercise[] }) {
  const count = await WorkoutRoutineModel.countDocuments({ userId }).session(session)
  if (count >= WORKOUT_LIMITS.routinesPerUser) throw limitReached()
  const [routine] = await WorkoutRoutineModel.create([{ userId, ...data }], { session })
  return toPublicRoutine(routine!)
}

export async function createRoutine(userId: Types.ObjectId, input: RoutineInput): Promise<PublicRoutine> {
  return mapWriteErrors(() =>
    mongoose.connection.transaction(async (session) => {
      await lockAccountForWrite(userId, session)
      const exercises = await buildItems(userId, input.exercises, new Map(), new Map(), session)
      return createInTransaction(userId, session, { name: input.name, exercises })
    }),
  )
}

export async function replaceRoutine(userId: Types.ObjectId, id: string, input: RoutineReplacement): Promise<PublicRoutine> {
  return mapWriteErrors(() =>
    mongoose.connection.transaction(async (session) => {
      await lockAccountForWrite(userId, session)
      const routine = await WorkoutRoutineModel.findOne({ _id: id, userId }).session(session)
      if (!routine) throw routineNotFound()
      const current = toPublicRoutine(routine)
      if (current.revision !== input.revision) {
        throw new HttpError(409, 'ROUTINE_REVISION_CONFLICT', 'This routine was changed somewhere else. Review the latest version and try again.', { current })
      }

      const stored = new Map(routine.exercises.map((exercise) => [exercise.itemId, exercise as ExerciseSnapshot]))
      const storedSets = new Map(routine.exercises.flatMap((exercise) => exercise.sets.map((set) => [set.setId, set] as const)))
      const exercises = await buildItems(userId, input.exercises, stored, storedSets, session)
      // Nothing changed: no write, the revision stays the same.
      if (contentKey(input.name, exercises) === contentKey(routine.name, routine.exercises)) return current

      routine.name = input.name
      routine.set('exercises', exercises)
      routine.revision = current.revision + 1
      await routine.save({ session })
      return toPublicRoutine(routine)
    }),
  )
}

/** "<name> (copy)", shortened at a character boundary so it stays within the name limit. */
export function copyName(name: string): string {
  const suffix = ' (copy)'
  let base = ''
  for (const character of name) {
    if (base.length + character.length > WORKOUT_LIMITS.nameMaxLength - suffix.length) break
    base += character
  }
  return normaliseWorkoutName(`${base.trimEnd()}${suffix}`)
}

/**
 * A new, independent routine: fresh item and set ids, no `lastPerformedAt`, revision 0. Catalog
 * items are rebuilt from the current catalog; an exercise the catalog no longer has is a 409
 * (never dropped silently). Custom items are rebuilt from the user's current custom exercise, or
 * keep the stored snapshot if it was deleted.
 */
export async function duplicateRoutine(userId: Types.ObjectId, id: string): Promise<PublicRoutine> {
  return mapWriteErrors(() =>
    mongoose.connection.transaction(async (session) => {
      await lockAccountForWrite(userId, session)
      const source = await WorkoutRoutineModel.findOne({ _id: id, userId }).session(session)
      if (!source) throw routineNotFound()
      const custom = await ownCustomExercises(
        userId,
        source.exercises.filter((item) => item.source === 'custom').map((item) => item.exerciseId),
        session,
      )
      const unavailable: Record<string, string> = {}
      const exercises = source.exercises.map((item, e): RoutineExercise => {
        const identity = item.source === 'catalog' ? catalogExerciseIdentity(item.exerciseId) : (custom.get(item.exerciseId) ?? identityOf(item))
        if (!identity) unavailable[`exercises.${e}.exerciseId`] = 'This exercise is no longer in the catalog.'
        return {
          itemId: randomUUID(),
          ...(identity ?? identityOf(item)),
          restSeconds: item.restSeconds,
          ...(item.notes ? { notes: item.notes } : {}),
          sets: item.sets.map((set) => ({ ...toPublicSet(set), setId: randomUUID() })),
        }
      })
      if (Object.keys(unavailable).length > 0) {
        throw new HttpError(409, 'ROUTINE_EXERCISE_UNAVAILABLE', 'Some exercises in this routine are no longer available. Replace them, then duplicate the routine.', {
          fields: unavailable,
        })
      }
      return createInTransaction(userId, session, { name: copyName(source.name), exercises })
    }),
  )
}

/** Deletes the routine. Workout sessions started from it keep their own copies and are never changed. */
export async function deleteRoutine(userId: Types.ObjectId, id: string): Promise<void> {
  const { deletedCount } = await WorkoutRoutineModel.deleteOne({ _id: id, userId })
  if (deletedCount !== 1) throw routineNotFound()
}
