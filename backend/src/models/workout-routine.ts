import { Schema, model, type Types } from 'mongoose'
import { normaliseWorkoutName, WORKOUT_LIMITS, type SetType } from '../workouts/rules.js'
import {
  arrayLength,
  plannedTargetProblem,
  exerciseListProblems,
  exerciseMetadataProblems,
  exerciseSnapshotFields,
  itemIdField,
  nameField,
  PART_OPTIONS,
  rememberStoredExercises,
  plannedTargetFields,
  setTypeField,
  storedIdentities,
  type ExerciseSnapshot,
  type PlannedTarget,
} from './workout-parts.js'
import { guardWrites } from './workout-write-guard.js'

/**
 * A workout template (FIT-30, WM-1): the plan, never a record of what was done. Starting a workout
 * copies it into a WorkoutSession, so editing or deleting a routine never changes history.
 * Exercises and planned sets are embedded: they are always read and written together, and their
 * number is bounded (WORKOUT_LIMITS).
 */
/** A planned set: exact `reps` (FIT-49, mirrored into the range) or a pre-FIT-49 range. See PlannedTarget. */
export interface PlannedSet extends PlannedTarget {
  setId: string
  type: SetType
}

export interface RoutineExercise extends ExerciseSnapshot {
  sets: PlannedSet[]
}

export interface WorkoutRoutine {
  _id: Types.ObjectId
  userId: Types.ObjectId
  name: string
  exercises: RoutineExercise[]
  /**
   * Incremented by every saved change. Writes are conditional on the revision the client last saw,
   * so a stale edit gets 409 instead of overwriting: `updateOne({ _id, userId, revision }, …)` for
   * other fields; changes to `exercises` load the document with that filter and `save()` it in the
   * transaction (FIT-31: query writes may not touch exercises).
   */
  revision: number
  /** When a workout started from this routine was last completed. */
  lastPerformedAt?: Date
  createdAt: Date
  updatedAt: Date
}

const plannedSetSchema = new Schema<PlannedSet>({ setId: itemIdField, type: setTypeField, ...plannedTargetFields }, PART_OPTIONS)

const routineExerciseSchema = new Schema<RoutineExercise>(
  {
    ...exerciseSnapshotFields,
    sets: { type: [plannedSetSchema], validate: arrayLength(1, WORKOUT_LIMITS.setsPerExercise, 'sets') },
  },
  PART_OPTIONS,
)

const workoutRoutineSchema = new Schema<WorkoutRoutine>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    name: nameField,
    exercises: { type: [routineExerciseSchema], validate: arrayLength(1, WORKOUT_LIMITS.exercisesPerWorkout, 'exercises') },
    revision: { type: Number, required: true, default: 0, min: 0, validate: { validator: Number.isInteger, message: 'revision must be a whole number' } },
    lastPerformedAt: { type: Date },
  },
  { timestamps: true, strict: 'throw' },
)

workoutRoutineSchema.pre('validate', function () {
  if (typeof this.name === 'string') this.name = normaliseWorkoutName(this.name)
  for (const exercise of this.exercises) if (typeof exercise.name === 'string') exercise.name = normaliseWorkoutName(exercise.name)
  for (const problem of [...exerciseListProblems(this.exercises), ...exerciseMetadataProblems(this.exercises, storedIdentities(this))]) {
    this.invalidate(problem.split(':')[0]!, problem)
  }
  this.exercises.forEach((exercise, e) =>
    exercise.sets.forEach((set, s) => {
      const problem = plannedTargetProblem(set)
      if (problem) this.invalidate(`exercises.${e}.sets.${s}.${problem.path}`, problem.message)
    }),
  )
})

// Remember the stored exercise snapshots (FIT-31), so a save can't change a recorded item's identity.
workoutRoutineSchema.post('init', function () {
  rememberStoredExercises(this)
})
workoutRoutineSchema.post('save', function () {
  rememberStoredExercises(this)
})

// "My routines, recently changed first".
workoutRoutineSchema.index({ userId: 1, updatedAt: -1 })

// The FIT-31 snapshot and loading rules run on save; query writes may not bypass them.
guardWrites(workoutRoutineSchema, ['exercises'], 'Routine exercises')

export const WorkoutRoutineModel = model<WorkoutRoutine>('WorkoutRoutine', workoutRoutineSchema, 'workoutroutines')
