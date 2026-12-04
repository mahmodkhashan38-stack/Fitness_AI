import type { Equipment, ExerciseSource, Loading, LoadType, MuscleGroup, SetType } from '@/constants/exercise-catalog'

/**
 * Workout sessions as the API returns them (FIT-39). Times are ISO 8601 instants. The app keeps
 * its working copy in this same shape (see features/workouts/session), so a stored copy and a
 * server copy can be compared directly.
 */

/** The routine set's target, copied when the workout started: exact reps (FIT-49) or a pre-FIT-49 range. */
export interface PlannedTarget {
  reps?: number
  minReps: number
  maxReps: number
  weightKg?: number
}

export interface SessionSet {
  setId: string
  type: SetType
  /** Absent for sets added during the workout. */
  planned?: PlannedTarget
  /** Actual weight (added weight for bodyweight exercises). */
  weightKg?: number
  /** Actual repetitions (0 = failed attempt); present once the set is done. */
  reps?: number
  /** "Start Set". Absent for a set logged without the timer. */
  startedAt?: string
  /** "Finish Set" (or the moment an untimed set was logged). Present = the set is done. */
  endedAt?: string
  /** The rest target when the set ended. */
  restTargetSeconds?: number
  /** Weight or reps were changed after the set was recorded (set by the server). */
  corrected: boolean
}

export interface ExerciseSummary {
  completedSets: number
  warmupSets: number
  reps: number
  totalReps: number
  volumeKg: number
  maxWeightKg: number | null
  maxReps: number | null
  bestE1rmKg: number | null
  activeSetMs: number
  restMs: number
  untimedSets: number
}

export interface SessionSummary {
  durationMs: number
  activeSetMs: number
  restMs: number
  transitionMs: number
  unattributedMs: number
  completedSets: number
  warmupSets: number
  totalReps: number
  volumeKg: number
  untimedSets: number
}

export interface SessionExercise {
  itemId: string
  source: ExerciseSource
  exerciseId: string
  exerciseKey: string
  name: string
  muscleGroup?: MuscleGroup
  equipment?: Equipment
  loadType: LoadType
  loading: Loading
  restSeconds: number
  notes?: string
  sets: SessionSet[]
  summary?: ExerciseSummary
}

/** The rest countdown after a set (FIT-41). Recorded rest comes from set times, never from this. */
export interface RestTimer {
  afterSetId: string
  /** The end of that set. */
  startedAt: string
  targetSeconds: number
  adjustSeconds: number
  pausedAt?: string
  /** Paused time before the current pause. */
  pausedMs: number
  /** Skipped, or ended by starting the next set. */
  dismissedAt?: string
}

export type SessionStatus = 'active' | 'completed'

export interface WorkoutSession {
  id: string
  routineId: string | null
  routineName: string
  status: SessionStatus
  revision: number
  startedAt: string
  finishedAt?: string
  timeZone: string
  localStartDate: string
  exercises: SessionExercise[]
  restTimer?: RestTimer
  summary?: SessionSummary
  createdAt: string
  updatedAt: string
}

export interface PersonalRecords {
  recordKey: string
  exerciseKey: string
  loadType: LoadType
  loading: Loading
  maxWeightKg: number | null
  bestE1rmKg: number | null
  maxReps: number | null
}

/** What the user did last time with an exercise, and their records. */
export interface ExerciseContext {
  exerciseKey: string
  previous: {
    sessionId: string
    startedAt: string
    loadType: LoadType
    loading: Loading
    sets: { type: SetType; weightKg?: number; reps: number }[]
  } | null
  records: PersonalRecords[]
}

export interface SessionResponse {
  session: WorkoutSession
  context: ExerciseContext[]
  serverNow: string
}

/** What the app sends on autosave: no metadata, planned targets, corrected flags or summaries. */
export interface AutosaveInput {
  revision: number
  exercises: {
    itemId: string
    source: ExerciseSource
    exerciseId: string
    restSeconds: number
    notes?: string
    sets: { setId: string; type: SetType; weightKg?: number; reps?: number; startedAt?: string; endedAt?: string; restTargetSeconds?: number }[]
  }[]
  restTimer: RestTimer | null
}

export interface AutosaveResult {
  revision: number
  updatedAt: string
  serverNow: string
}
