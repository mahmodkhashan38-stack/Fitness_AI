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
