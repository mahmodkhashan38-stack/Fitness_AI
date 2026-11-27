import mongoose, { type Types } from 'mongoose'
import { CustomExerciseModel, type CustomExercise } from '../models/custom-exercise.js'
import { HttpError } from '../utils/http-error.js'
import { isDuplicateKeyError } from '../utils/mongo-errors.js'
import { validationError } from '../utils/validation.js'
import {
  customExerciseNotFound,
  loadingMessage,
  type CustomExerciseInput,
  type CustomExerciseUpdate,
} from '../workouts/custom-exercise-validation.js'
import { loadingProblem, WORKOUT_LIMITS, type Equipment, type Loading, type LoadType, type MuscleGroup } from '../workouts/rules.js'
import { lockAccountForWrite } from './account-write-guard.js'

/**
 * A user's custom exercises (FIT-33, WM-4). Every query is filtered by the session's user id, so
 * another user's exercise is reported exactly like one that doesn't exist (404).
 *
 * - Creates and updates run in a transaction that first calls `lockAccountForWrite`: a create can
 *   never outlive a concurrent account deletion, and the per-user limit is counted inside the same
 *   transaction, so concurrent creates can't pass it (they conflict on the user document and retry).
 * - Updates load the document, check the client's `revision`, change it and `save()` it (never a
 *   query update: the model refuses those for the loading fields). A stale revision is 409, so a
 *   change made by another tab or device is never silently overwritten.
 * - Deleting removes the exercise from the library only: routines and sessions keep their copies.
 */

export interface PublicCustomExercise {
  id: string
  name: string
  muscleGroup?: MuscleGroup
  equipment?: Equipment
  loadType: LoadType
  loading: Loading
  revision: number
  createdAt: string
  updatedAt: string
}

/**
 * Documents stored before FIT-33 have no `revision`. Hydrated documents get the schema default (0),
 * but lean reads (the list) don't apply defaults, so the fallback lives here: they read as revision
 * 0, and the first update stores revision 1.
 */
type StoredCustomExercise = Omit<CustomExercise, 'revision'> & { revision?: number }

export function toPublicCustomExercise(exercise: StoredCustomExercise): PublicCustomExercise {
  return {
    id: exercise._id.toString(),
    name: exercise.name,
    ...(exercise.muscleGroup ? { muscleGroup: exercise.muscleGroup } : {}),
    ...(exercise.equipment ? { equipment: exercise.equipment } : {}),
    loadType: exercise.loadType,
    loading: exercise.loading,
    revision: exercise.revision ?? 0,
    createdAt: exercise.createdAt.toISOString(),
    updatedAt: exercise.updatedAt.toISOString(),
  }
}

const duplicateName = () =>
  new HttpError(409, 'CUSTOM_EXERCISE_EXISTS', 'You already have an exercise with that name.', {
    fields: { name: 'You already have an exercise with this name.' },
  })
const limitReached = () =>
  new HttpError(
    409,
    'CUSTOM_EXERCISE_LIMIT',
    `You can have at most ${WORKOUT_LIMITS.customExercisesPerUser} custom exercises. Delete one to add another.`,
  )
const staleRevision = () =>
  new HttpError(409, 'CUSTOM_EXERCISE_CONFLICT', 'This exercise was changed somewhere else. Reload it and try again.')

/**
 * Maps database outcomes to API errors: a duplicate name is 409, and a model validation error
 * (defence in depth; the request validation runs first) is 400 with a generic message per field,
 * because Mongoose messages may echo the stored value. Anything else, e.g. a GuardedWriteError,
 * is a server bug and stays a 500.
 */
async function mapWriteErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (isDuplicateKeyError(error)) throw duplicateName()
    if (error instanceof mongoose.Error.ValidationError) {
      throw validationError(Object.fromEntries(Object.keys(error.errors).map((path) => [path, 'Check this field.'])))
    }
    throw error
  }
}

export async function listCustomExercises(userId: Types.ObjectId): Promise<{ exercises: PublicCustomExercise[] }> {
  // At most WORKOUT_LIMITS.customExercisesPerUser documents; the unique { userId, nameKey } index serves the sort.
  const exercises = await CustomExerciseModel.find({ userId }).sort({ nameKey: 1 }).lean()
  return { exercises: exercises.map(toPublicCustomExercise) }
}

export async function createCustomExercise(userId: Types.ObjectId, input: CustomExerciseInput): Promise<PublicCustomExercise> {
  return mapWriteErrors(() =>
    mongoose.connection.transaction(async (session) => {
      await lockAccountForWrite(userId, session)
      const count = await CustomExerciseModel.countDocuments({ userId }).session(session)
      if (count >= WORKOUT_LIMITS.customExercisesPerUser) throw limitReached()
      const [exercise] = await CustomExerciseModel.create([{ userId, ...input }], { session })
      return toPublicCustomExercise(exercise!)
    }),
  )
}

export async function updateCustomExercise(userId: Types.ObjectId, id: string, update: CustomExerciseUpdate): Promise<PublicCustomExercise> {
  return mapWriteErrors(() =>
    mongoose.connection.transaction(async (session) => {
      await lockAccountForWrite(userId, session)
      const exercise = await CustomExerciseModel.findOne({ _id: id, userId }).session(session)
      if (!exercise) throw customExerciseNotFound()
      if (exercise.revision !== update.revision) throw staleRevision()

      for (const [key, value] of Object.entries(update.changes)) exercise.set(key, value === null ? undefined : value)
      // Nothing changed: no write, the revision stays the same.
      if (!exercise.isModified()) return toPublicCustomExercise(exercise)

      // The combination is checked on the result, so changing one field can't make the others invalid.
      const problem = loadingProblem(exercise.loading, exercise.loadType, exercise.equipment)
      if (problem !== null) throw validationError({ loading: loadingMessage(problem) })

      exercise.revision += 1
      await exercise.save({ session })
      return toPublicCustomExercise(exercise)
    }),
  )
}

/** Removes the exercise from the user's library. Routines and workout history keep their copies. */
export async function deleteCustomExercise(userId: Types.ObjectId, id: string): Promise<void> {
  const { deletedCount } = await CustomExerciseModel.deleteOne({ _id: id, userId })
  if (deletedCount !== 1) throw customExerciseNotFound()
}
