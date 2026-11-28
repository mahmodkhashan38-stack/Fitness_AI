/**
 * The exercise catalog vocabulary (FIT-30, FIT-31; extracted in FIT-32): the fixed lists that the
 * catalog, the workout models and the frontend muscle diagrams share.
 *
 * This file must stay free of imports: the frontend imports it (with exercise-catalog-data.ts)
 * directly, so nothing from the backend runtime can reach the browser bundle. The backend uses it
 * through ./rules.ts and ./exercise-catalog.ts, which re-export these names unchanged.
 */

/** The eight muscle groups of the exercise library. */
export const MUSCLE_GROUPS = ['chest', 'back', 'shoulders', 'biceps', 'triceps', 'legs', 'abs', 'forearms'] as const
export type MuscleGroup = (typeof MUSCLE_GROUPS)[number]

export const EQUIPMENT = ['barbell', 'dumbbell', 'cable', 'machine', 'smith-machine', 'ez-bar', 'kettlebell', 'band', 'bodyweight', 'other'] as const
export type Equipment = (typeof EQUIPMENT)[number]

/**
 * `external`: the load is the weight entered (barbell, dumbbells, machine).
 * `bodyweight`: the body is the load; `weightKg` is optional *added* weight. Body weight itself is
 * never multiplied into volume (product owner decision, 25 Nov 2026).
 */
export const LOAD_TYPES = ['external', 'bodyweight'] as const
export type LoadType = (typeof LOAD_TYPES)[number]

/**
 * How a set's weight and repetitions are entered, and how its volume is counted (FIT-31). See
 * loadingConvention in ./rules.ts and docs/workout-architecture.md, section 9.
 */
export const LOADING_MODES = ['bilateral', 'paired', 'unilateral'] as const
export type Loading = (typeof LOADING_MODES)[number]

/** Individual muscles used for primary and secondary classification (23 regions). */
export const MUSCLES = [
  'upper-chest',
  'chest',
  'front-delts',
  'side-delts',
  'rear-delts',
  'lats',
  'upper-back',
  'traps',
  'lower-back',
  'biceps',
  'brachialis',
  'brachioradialis',
  'triceps',
  'forearm-flexors',
  'forearm-extensors',
  'abs',
  'obliques',
  'hip-flexors',
  'quads',
  'hamstrings',
  'glutes',
  'adductors',
  'calves',
] as const
export type Muscle = (typeof MUSCLES)[number]

/** Initial release: normal (working) and warm-up sets. Drop, failure and superset sets come later. */
export const SET_TYPES = ['normal', 'warmup'] as const
export type SetType = (typeof SET_TYPES)[number]

/** Where a routine item or session exercise comes from. */
export const EXERCISE_SOURCES = ['catalog', 'custom'] as const
export type ExerciseSource = (typeof EXERCISE_SOURCES)[number]

/**
 * The routine limits the routine editor checks before saving (FIT-36, FIT-38). The server's
 * WORKOUT_LIMITS (./rules.ts) uses these same values, so the app and the API apply one set of rules.
 */
export const ROUTINE_LIMITS = {
  /** Routine and exercise names (characters, after normalisation). */
  nameMaxLength: 60,
  notesMaxLength: 300,
  exercisesPerWorkout: 30,
  setsPerExercise: 20,
  /** All sets of one routine or session together (keeps the largest request under 100 KB). */
  setsPerWorkout: 150,
  plannedReps: { min: 1, max: 100 },
  /** Kilograms in steps of 0.25 (the smallest common plate pair). */
  weightKg: { min: 0, max: 1000, step: 0.25 },
  restSeconds: { min: 0, max: 600, step: 5 },
  routinesPerUser: 50,
  customExercisesPerUser: 200,
} as const
