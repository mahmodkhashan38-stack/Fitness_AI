import type { Equipment, Loading, LoadType, MuscleGroup } from '@/constants/exercise-catalog'

/** One of the user's own exercises, as the custom exercises API returns it (FIT-33, WM-4). */
export interface CustomExercise {
  id: string
  name: string
  muscleGroup?: MuscleGroup
  equipment?: Equipment
  loadType: LoadType
  loading: Loading
  /** Incremented by every saved change; an update sends the revision it was based on. */
  revision: number
  createdAt: string
  updatedAt: string
}

export interface CustomExerciseInput {
  name: string
  muscleGroup?: MuscleGroup
  equipment?: Equipment
  loadType: LoadType
  loading: Loading
}

/** Fields to change. `null` clears an optional field; omitted fields stay as they are. */
export interface CustomExerciseChanges {
  name?: string
  muscleGroup?: MuscleGroup | null
  equipment?: Equipment | null
  loadType?: LoadType
  loading?: Loading
}

export type CustomExerciseField = keyof CustomExerciseInput
