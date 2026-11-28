/**
 * Schema building blocks shared by workout routines and sessions (FIT-30, WM-1). Validation
 * messages never contain {VALUE}: a validation error that reaches the logs must not echo user data.
 */
import { getCatalogExercise } from '../workouts/exercise-catalog.js'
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
  LOADING_MODES,
  loadingProblem,
  MUSCLE_GROUPS,
  SET_TYPES,
  WORKOUT_LIMITS,
  type Equipment,
  type ExerciseSource,
  type Loading,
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

/**
 * Target of a planned set (FIT-49): an exact number of reps, or a rep range stored before FIT-49.
 *
 * Expand phase of an expand/contract change, so the release can be rolled back: an exact set is
 * stored as `reps` *and* mirrored into `minReps = maxReps = reps`, the fields the previous release
 * requires. The previous release (and a cached previous app) then reads it as an "N–N" range; this
 * release reads `reps`. A set stored before FIT-49 has only the range and keeps it unchanged (never
 * converted). Dropping the mirror and the range is the later contract phase.
 */
export interface PlannedTarget {
  /** Exact target reps (FIT-49). Absent: a rep range stored before FIT-49. */
  reps?: number | null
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
  reps: {
    type: Number,
    validate: {
      validator: (value: unknown) => value === null || value === undefined || isInteger(WORKOUT_LIMITS.plannedReps.min, WORKOUT_LIMITS.plannedReps.max)(value as number),
      message: 'reps must be a whole number from 1 to 100',
    },
  },
  minReps: plannedReps,
  maxReps: plannedReps,
  weightKg: optionalWeightField,
}

/** Problem with a planned target, by field, or null: the range must be ordered, and an exact set must mirror its reps. */
export function plannedTargetProblem(target: PlannedTarget): { path: 'maxReps' | 'reps'; message: string } | null {
  if (target.maxReps < target.minReps) return { path: 'maxReps', message: 'maxReps must not be below minReps' }
  if (typeof target.reps === 'number' && (target.minReps !== target.reps || target.maxReps !== target.reps)) {
    return { path: 'reps', message: 'an exact set must store minReps = maxReps = reps' }
  }
  return null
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
  /**
   * How weight and reps were entered and how volume is counted (FIT-31). Catalog items: always the
   * catalog's value when added; custom items: the custom exercise's value when added. Fixed once
   * stored, so history keeps the convention it was recorded with.
   */
  loading: Loading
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
  loading: { type: String, enum: LOADING_MODES, required: true },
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

/**
 * The parts of an exercise snapshot that never change once stored (FIT-31): which exercise it is and
 * how its sets were entered. Rest, notes and sets stay editable. To use another exercise, add a new
 * item with a new itemId.
 */
export const SNAPSHOT_IDENTITY_FIELDS = ['source', 'exerciseId', 'name', 'muscleGroup', 'equipment', 'loadType', 'loading'] as const
type IdentityField = (typeof SNAPSHOT_IDENTITY_FIELDS)[number]
type Identity = Readonly<Record<IdentityField, unknown>>
/** Stored identities by itemId, as last read from or written to the database. */
export type StoredIdentities = ReadonlyMap<string, Identity>

const STORED_IDENTITIES = 'storedExerciseIdentities'

function identityOf(exercise: ExerciseSnapshot): Identity {
  return Object.fromEntries(SNAPSHOT_IDENTITY_FIELDS.map((field) => [field, exercise[field] ?? null])) as Identity
}

/**
 * Remembers the stored snapshots of a document, keyed by itemId. Called after the document is
 * loaded (`init`) and after every successful save, so the check below compares with what the
 * database holds, however the exercises array was changed in between (replaced, reordered, items
 * removed and re-added).
 */
export function rememberStoredExercises(doc: { $locals: Record<string, unknown>; exercises?: readonly ExerciseSnapshot[] | null }): void {
  doc.$locals[STORED_IDENTITIES] = new Map((doc.exercises ?? []).map((exercise) => [exercise.itemId, identityOf(exercise)]))
}

export function storedIdentities(doc: { $locals: Record<string, unknown> }): StoredIdentities {
  const value = doc.$locals[STORED_IDENTITIES]
  return value instanceof Map ? (value as StoredIdentities) : new Map()
}

/**
 * Rules for the metadata that volume and records depend on (FIT-31):
 * - loading must suit the load type and equipment (no paired barbell, no paired bodyweight);
 * - an item whose itemId is already stored keeps its stored identity exactly (any change, by editing,
 *   replacing the array or reusing the itemId for another exercise, is rejected) and is never
 *   re-checked against the current catalog, so later catalog or custom-exercise changes can't
 *   rewrite or invalidate history;
 * - a new item from the catalog must exist there and carry the catalog's loading and load type,
 *   whatever the client sent (the service copies them; this is defence in depth).
 * Only document saves run these rules: writes must go through `save()` (see the API requirements).
 */
export function exerciseMetadataProblems(exercises: readonly ExerciseSnapshot[], stored: StoredIdentities = new Map()): string[] {
  const problems: string[] = []
  exercises.forEach((exercise, e) => {
    const path = `exercises.${e}`
    const problem = loadingProblem(exercise.loading, exercise.loadType, exercise.equipment)
    if (problem !== null) problems.push(`${path}.loading: ${problem}`)

    const before = stored.get(exercise.itemId)
    if (before) {
      for (const field of SNAPSHOT_IDENTITY_FIELDS) {
        if ((exercise[field] ?? null) !== before[field]) problems.push(`${path}.${field}: cannot change once recorded`)
      }
      return
    }
    if (exercise.source !== 'catalog' || !isExerciseId('catalog', exercise.exerciseId)) return
    const entry = getCatalogExercise(exercise.exerciseId)
    if (!entry) {
      problems.push(`${path}.exerciseId: is not in the exercise catalog`)
      return
    }
    if (exercise.loading !== entry.loading) problems.push(`${path}.loading: must be the catalog's loading`)
    if (exercise.loadType !== entry.loadType) problems.push(`${path}.loadType: must be the catalog's load type`)
  })
  return problems
}

export const arrayLength = (min: number, max: number, what: string) => ({
  validator: (value: unknown[]) => value.length >= min && value.length <= max,
  message: `${what} must have ${min}–${max} entries`,
})

/** Schema options for embedded parts: no _id (the parts carry their own ids), unknown fields rejected. */
export const PART_OPTIONS = { _id: false, strict: 'throw' } as const

