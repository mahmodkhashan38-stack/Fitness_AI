import { Schema, model, type Types } from 'mongoose'
import {
  EQUIPMENT,
  LOAD_TYPES,
  LOADING_MODES,
  loadingProblem,
  MUSCLE_GROUPS,
  normaliseWorkoutName,
  workoutNameKey,
  type Equipment,
  type Loading,
  type LoadType,
  type MuscleGroup,
} from '../workouts/rules.js'
import { nameField } from './workout-parts.js'
import { guardWrites } from './workout-write-guard.js'

/**
 * A user's private exercise (FIT-30, WM-1), reusable in their routines. Only its owner can read
 * or use it (every query filters by `userId`). Routines and sessions copy its name when it is
 * added, so renaming or deleting it never changes workout history. At most
 * WORKOUT_LIMITS.customExercisesPerUser per user (enforced by the service, WM-4).
 */
export interface CustomExercise {
  _id: Types.ObjectId
  userId: Types.ObjectId
  /** Normalised (NFC, trimmed, single spaces), 1–60 characters. */
  name: string
  /** Case- and compatibility-insensitive form of `name`, derived on every save; unique per user. */
  nameKey: string
  muscleGroup?: MuscleGroup
  equipment?: Equipment
  loadType: LoadType
  /**
   * The user's choice of how weight and reps are entered (FIT-31). It may be changed later: items
   * already in routines and sessions keep the loading they were added with, and personal records
   * never compare different loadings (rules.ts, recordKey).
   */
  loading: Loading
  /**
   * Incremented by every saved change (FIT-33). An update names the revision the client last saw,
   * so a stale edit gets 409 instead of overwriting a change it never saw (no lost updates).
   */
  revision: number
  createdAt: Date
  updatedAt: Date
}

const customExerciseSchema = new Schema<CustomExercise>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    name: nameField,
    nameKey: { type: String, required: true },
    muscleGroup: { type: String, enum: MUSCLE_GROUPS },
    equipment: { type: String, enum: EQUIPMENT },
    loadType: { type: String, enum: LOAD_TYPES, required: true },
    loading: { type: String, enum: LOADING_MODES, required: true },
    revision: { type: Number, required: true, default: 0, min: 0, validate: { validator: Number.isInteger, message: 'revision must be a whole number' } },
  },
  { timestamps: true, strict: 'throw' },
)

customExerciseSchema.pre('validate', function () {
  if (typeof this.name === 'string') {
    this.name = normaliseWorkoutName(this.name)
    this.nameKey = workoutNameKey(this.name)
  }
  if (LOADING_MODES.includes(this.loading)) {
    const problem = loadingProblem(this.loading, this.loadType, this.equipment)
    if (problem !== null) this.invalidate('loading', problem)
  }
})

// One name per user (case-insensitive), enforced by the database even when two requests race.
// Also serves "list my exercises by name".
customExerciseSchema.index({ userId: 1, nameKey: 1 }, { unique: true, name: 'unique_name_per_user' })

// The FIT-31 snapshot and loading rules run on save; query writes may not bypass them.
guardWrites(customExerciseSchema, ['loading', 'loadType', 'equipment'], 'Custom exercise loading, load type and equipment')

export const CustomExerciseModel = model<CustomExercise>('CustomExercise', customExerciseSchema, 'customexercises')
