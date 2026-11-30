import type { Equipment, ExerciseSource, Loading, LoadType, MuscleGroup, SetType } from '@/constants/exercise-catalog'

export type { ExerciseSource }
export type PlannedSetType = SetType

/**
 * A planned set as the API returns it (FIT-49). Exact sets have `reps`; during the expand phase the
 * API also mirrors them into `minReps = maxReps = reps`. Sets planned before FIT-49 have only their
 * rep range, which is kept as it is until the user sets exact reps.
 */
export interface PlannedSet {
  setId: string
  type: PlannedSetType
  /** Exact target reps. Absent: a rep range planned before FIT-49. */
  reps?: number
  minReps: number
  maxReps: number
  /** Absent = no target weight. */
  weightKg?: number
}

/** A planned set in a request: exact reps, or an unchanged pre-FIT-49 range sent back as it is. */
export type PlannedSetInput = { setId: string; type: PlannedSetType; weightKg?: number } & ({ reps: number } | { minReps: number; maxReps: number })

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
  sets: PlannedSetInput[]
}

export interface RoutineInput {
  name: string
  exercises: RoutineItemInput[]
}
