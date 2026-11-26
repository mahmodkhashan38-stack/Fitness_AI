import { Schema, model, type Types } from 'mongoose'
import { EQUIPMENT, LOAD_TYPES, MUSCLE_GROUPS, normaliseWorkoutName, workoutNameKey, type Equipment, type LoadType, type MuscleGroup } from '../workouts/rules.js'
import { nameField } from './workout-parts.js'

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
  },
  { timestamps: true, strict: 'throw' },
)

customExerciseSchema.pre('validate', function () {
  if (typeof this.name === 'string') {
    this.name = normaliseWorkoutName(this.name)
    this.nameKey = workoutNameKey(this.name)
  }
})

// One name per user (case-insensitive), enforced by the database even when two requests race.
// Also serves "list my exercises by name".
customExerciseSchema.index({ userId: 1, nameKey: 1 }, { unique: true, name: 'unique_name_per_user' })

export const CustomExerciseModel = model<CustomExercise>('CustomExercise', customExerciseSchema, 'customexercises')
