/**
 * Schema building blocks shared by workout routines and sessions (FIT-30, WM-1). Validation
 * messages never contain {VALUE}: a validation error that reaches the logs must not echo user data.
 */
import {
  EQUIPMENT,
  EXERCISE_SOURCES,
  ITEM_ID_PATTERN,
  isExerciseId,
  isValidName,
  isValidNotes,
  isValidRestSeconds,
  isValidWeightKg,
  LOAD_TYPES,
  MUSCLE_GROUPS,
  SET_TYPES,
  WORKOUT_LIMITS,
  type Equipment,
  type ExerciseSource,
  type LoadType,
  type MuscleGroup,
} from '../workouts/rules.js'

const isInteger = (min: number, max: number) => (value: number) => Number.isInteger(value) && value >= min && value <= max

export const nameField = {
  type: String,
  required: true,
  validate: { validator: isValidName, message: 'name must be 1–60 characters without control characters' },
}

export const notesField = {
  type: String,
  validate: { validator: isValidNotes, message: `notes must be at most ${WORKOUT_LIMITS.notesMaxLength} characters` },
}

export const itemIdField = {
  type: String,
  required: true,
  match: [ITEM_ID_PATTERN, 'id must be 1–36 letters, digits, "-" or "_"'] as [RegExp, string],
}

/** Optional kilograms in 0.25 steps; null means "no weight" (no target, or none recorded). */
export const optionalWeightField = {
  type: Number,
  default: undefined,
  validate: {
    validator: (value: number | null) => value === null || value === undefined || isValidWeightKg(value),
    message: 'weightKg must be 0–1000 in steps of 0.25',
  },
}

export const restSecondsField = {
  type: Number,
  validate: { validator: isValidRestSeconds, message: 'rest must be 0–600 seconds in steps of 5' },
}

/** Target repetitions of a planned set. */
export interface PlannedTarget {
  minReps: number
  maxReps: number
  weightKg?: number | null
}

const plannedReps = {
  type: Number,
  required: true,
  validate: { validator: isInteger(WORKOUT_LIMITS.plannedReps.min, WORKOUT_LIMITS.plannedReps.max), message: 'reps must be a whole number from 1 to 100' },
}

export const plannedTargetFields = {
  minReps: plannedReps,
  maxReps: plannedReps,
  weightKg: optionalWeightField,
}

export function checkRepRange(target: PlannedTarget): boolean {
  return target.maxReps >= target.minReps
}

/**
 * What a routine item or session exercise knows about its exercise, copied when it was added:
 * the copy is what history shows if the custom exercise is later renamed or deleted.
 */
export interface ExerciseSnapshot {
  itemId: string
  source: ExerciseSource
  exerciseId: string
  name: string
  muscleGroup?: MuscleGroup
  equipment?: Equipment
  loadType: LoadType
  restSeconds: number
  notes?: string
}

export const exerciseSnapshotFields = {
  itemId: itemIdField,
  source: { type: String, enum: EXERCISE_SOURCES, required: true },
  exerciseId: { type: String, required: true, maxlength: 80 },
  name: nameField,
  muscleGroup: { type: String, enum: MUSCLE_GROUPS },
  equipment: { type: String, enum: EQUIPMENT },
  loadType: { type: String, enum: LOAD_TYPES, required: true },
  restSeconds: { ...restSecondsField, required: true },
  notes: notesField,
}

export const setTypeField = { type: String, enum: SET_TYPES, required: true }

/** Problems shared by routines and sessions: exercise ids, unique item and set ids, set count limits. */
export function exerciseListProblems(exercises: { source: ExerciseSource; exerciseId: string; itemId: string; sets: { setId: string }[] }[]): string[] {
  const problems: string[] = []
  const itemIds = new Set<string>()
  const setIds = new Set<string>()
  let sets = 0
  exercises.forEach((exercise, e) => {
    if (!isExerciseId(exercise.source, exercise.exerciseId)) problems.push(`exercises.${e}.exerciseId: is not a valid ${exercise.source} exercise id`)
    if (itemIds.has(exercise.itemId)) problems.push(`exercises.${e}.itemId: is used twice`)
    itemIds.add(exercise.itemId)
    exercise.sets.forEach((set, s) => {
      if (setIds.has(set.setId)) problems.push(`exercises.${e}.sets.${s}.setId: is used twice`)
      setIds.add(set.setId)
    })
    sets += exercise.sets.length
  })
  if (sets > WORKOUT_LIMITS.setsPerWorkout) problems.push(`exercises: at most ${WORKOUT_LIMITS.setsPerWorkout} sets in one workout`)
  return problems
}

export const arrayLength = (min: number, max: number, what: string) => ({
  validator: (value: unknown[]) => value.length >= min && value.length <= max,
  message: `${what} must have ${min}–${max} entries`,
})

/** Schema options for embedded parts: no _id (the parts carry their own ids), unknown fields rejected. */
export const PART_OPTIONS = { _id: false, strict: 'throw' } as const

