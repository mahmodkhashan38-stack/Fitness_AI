import type { Loading, LoadType, SetType } from '@/constants/exercise-catalog'

/** The exercise comparison (FIT-55), as the API returns it. Every figure is worked out by the server. */

export type ComparisonWorkoutCount = 2 | 3 | 6

export interface ComparisonOptionExercise {
  exerciseKey: string
  name: string
  /** In the routine as it is now; false: done in it before, no longer planned. */
  inRoutine: boolean
  workouts: number
  lastPerformedAt: string | null
}

export interface ComparisonOptionRoutine {
  /** Null: workouts started without a routine. */
  routineId: string | null
  name: string
  deleted: boolean
  lastPerformedAt: string | null
  exercises: ComparisonOptionExercise[]
}

/** 'initial': the first workout with a value — the baseline, not an improvement. */
export type RecordStatus = 'new' | 'tie' | 'initial' | null

export interface ComparisonMetrics {
  maxWeightKg: number | null
  completedSets: number
  totalReps: number | null
  volumeKg: number | null
  bestE1rmKg: number | null
}

export interface SameWeightReps {
  /** Null: bodyweight. */
  weightKg: number | null
  reps: number
  previousReps: number
  percent: number | null
}

export interface ComparisonWorkout {
  sessionId: string
  startedAt: string
  localStartDate: string
  timeZone: string
  routineName: string
  sets: { type: SetType; weightKg: number | null; reps: number; e1rmKg: number | null }[]
  metrics: ComparisonMetrics
  changes: {
    baselineSessionId: string | null
    maxWeightKg: number | null
    totalReps: number | null
    volumeKg: number | null
    bestE1rmKg: number | null
    sameWeightReps: SameWeightReps | null
  }
  records: {
    maxWeightKg: RecordStatus
    bestE1rmKg: RecordStatus
    volumeKg: RecordStatus
    repsAtWeight: { weightKg: number | null; reps: number; status: 'new' | 'tie' }[]
  }
}

export interface RecordValue {
  value: number
  sessionId: string
  startedAt: string
}

export interface ExerciseComparison {
  routine: { routineId: string | null; name: string; deleted: boolean }
  exerciseKey: string
  exercise: { name: string; loadType: LoadType; loading: Loading } | null
  workouts: ComparisonWorkout[]
  records: { maxWeightKg: RecordValue | null; bestE1rmKg: RecordValue | null; maxVolumeKg: RecordValue | null; maxReps: RecordValue | null }
  strength: { metric: 'bestE1rmKg'; available: boolean; reason: 'bodyweight' | 'single' | 'missing' | null; from: number | null; to: number | null; percent: number | null } | null
  otherConventionWorkouts: number
}
