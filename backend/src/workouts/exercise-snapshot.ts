/**
 * Trusted exercise metadata for routine items and session exercises (FIT-31). The workout
 * endpoints (WM-4, WM-10) build every new item from these, never from metadata the client sent:
 * the client only says which exercise it means (source and id).
 */
import type { CustomExercise } from '../models/custom-exercise.js'
import type { ExerciseSnapshot } from '../models/workout-parts.js'
import { getCatalogExercise } from './exercise-catalog.js'

export type ExerciseIdentity = Pick<ExerciseSnapshot, 'source' | 'exerciseId' | 'name' | 'muscleGroup' | 'equipment' | 'loadType' | 'loading'>

/** The catalog's metadata for an id, or null if the catalog has no such exercise. */
export function catalogExerciseIdentity(id: unknown): ExerciseIdentity | null {
  const entry = getCatalogExercise(id)
  if (!entry) return null
  return {
    source: 'catalog',
    exerciseId: entry.id,
    name: entry.name,
    muscleGroup: entry.group,
    equipment: entry.equipment,
    loadType: entry.loadType,
    loading: entry.loading,
  }
}

/** The metadata of the user's own custom exercise as stored now (the caller loads it by id and userId). */
export function customExerciseIdentity(
  exercise: Pick<CustomExercise, '_id' | 'name' | 'muscleGroup' | 'equipment' | 'loadType' | 'loading'>,
): ExerciseIdentity {
  return {
    source: 'custom',
    exerciseId: exercise._id.toString(),
    name: exercise.name,
    ...(exercise.muscleGroup ? { muscleGroup: exercise.muscleGroup } : {}),
    ...(exercise.equipment ? { equipment: exercise.equipment } : {}),
    loadType: exercise.loadType,
    loading: exercise.loading,
  }
}
