import type { Equipment, Loading, LoadType, MuscleGroup } from '@/constants/exercise-catalog'

/** Where an item's exercise comes from (same values as the API). */
export type ExerciseSource = 'catalog' | 'custom'
export type PlannedSetType = 'normal' | 'warmup'

export interface PlannedSet {
  setId: string
  type: PlannedSetType
  minReps: number
  maxReps: number
  /** Absent = no target weight. */
  weightKg?: number
}

/** A routine item as the API returns it: the exercise metadata is always built by the server. */
export interface RoutineExercise {
  itemId: string
  source: ExerciseSource
  exerciseId: string
  name: string
  muscleGroup?: MuscleGroup
  equipment?: Equipment
  loadType: LoadType
  loading: Loading
  restSeconds: number
  notes?: string
  sets: PlannedSet[]
}

/** A workout routine (FIT-34, WM-5). */
export interface WorkoutRoutine {
  id: string
  name: string
  exercises: RoutineExercise[]
  /** Incremented by every saved change; a replacement sends the revision it was based on. */
  revision: number
  lastPerformedAt?: string
  createdAt: string
  updatedAt: string
}

export interface RoutineSummary {
  id: string
  name: string
  exerciseCount: number
  revision: number
  lastPerformedAt?: string
  updatedAt: string
}

/** What the client sends for an item: which exercise (never its metadata), rest, notes and sets. */
export interface RoutineItemInput {
  itemId: string
  source: ExerciseSource
  exerciseId: string
  restSeconds: number
  notes?: string
  sets: PlannedSet[]
}

export interface RoutineInput {
  name: string
  exercises: RoutineItemInput[]
}
