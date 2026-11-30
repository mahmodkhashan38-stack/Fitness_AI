/**
 * The exercise catalog in the browser (FIT-32). One source of truth: the data and vocabulary are
 * the backend's own import-free files (backend/src/workouts), imported through the `@catalog`
 * alias; nothing is copied here. Only these two files may be imported (eslint enforces it), so no
 * backend runtime code reaches the bundle.
 */
import { EXERCISE_CATALOG_DATA } from '@catalog/exercise-catalog-data'
import {
  EQUIPMENT,
  EXERCISE_SOURCES,
  LOAD_TYPES,
  LOADING_MODES,
  MUSCLE_GROUPS,
  MUSCLES,
  ROUTINE_LIMITS,
  SET_TYPES,
  type Equipment,
  type ExerciseSource,
  type Loading,
  type LoadType,
  type Muscle,
  type MuscleGroup,
  type SetType,
} from '@catalog/vocabulary'

export { EQUIPMENT, EXERCISE_SOURCES, LOAD_TYPES, LOADING_MODES, MUSCLE_GROUPS, MUSCLES, ROUTINE_LIMITS, SET_TYPES }
export type { Equipment, ExerciseSource, Loading, LoadType, Muscle, MuscleGroup, SetType }

export interface CatalogExercise {
  readonly id: string
  readonly name: string
  readonly group: MuscleGroup
  readonly primaryMuscles: readonly Muscle[]
  readonly secondaryMuscles: readonly Muscle[]
  readonly equipment: Equipment
  readonly loadType: LoadType
  readonly loading: Loading
  readonly instructions: string
  readonly aliases: readonly string[]
  readonly illustration: { readonly src: string; readonly license: string; readonly author: string } | null
}

/** Typed against the vocabulary: a value outside it fails the frontend typecheck too. */
export const EXERCISE_CATALOG: readonly CatalogExercise[] = EXERCISE_CATALOG_DATA

// Built on first use, so a bundle that only needs the vocabulary (e.g. the main bundle's workout
// sync, FIT-40) doesn't keep the catalog data: no work at module load.
let byId: ReadonlyMap<string, CatalogExercise> | null = null

export function getCatalogExercise(id: string): CatalogExercise | undefined {
  byId ??= new Map(EXERCISE_CATALOG.map((exercise) => [exercise.id, exercise]))
  return byId.get(id)
}

export function catalogExercisesInGroup(group: MuscleGroup): CatalogExercise[] {
  return EXERCISE_CATALOG.filter((exercise) => exercise.group === group)
}
