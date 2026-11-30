import type { Loading, LoadType, SetType } from '@/constants/exercise-catalog'
import type { SessionSummary } from '@/types/workout-session'

/** Workout history (FIT-42), exercise progress and records (FIT-43), weekly analytics (FIT-44), as the API returns them. */

export interface HistoryItem {
  id: string
  routineId: string | null
  /** The name when the workout was done (never updated afterwards). */
  routineName: string
  startedAt: string
  finishedAt: string
  /** Where it was done: its date and time are shown in this zone. */
  timeZone: string
  localStartDate: string
  exerciseCount: number
  summary: SessionSummary
}

export interface HistoryPage {
  sessions: HistoryItem[]
  nextCursor: string | null
}

export type WeekRange = '4' | '8' | '12' | 'all'

export interface RecordFlags {
  maxWeightKg: boolean
  maxReps: boolean
  volumeKg: boolean
  bestE1rmKg: boolean
}

export interface SeriesRecords {
  /** Null: no data (e.g. bodyweight without added load) — never shown as 0 kg. */
  maxWeightKg: number | null
  maxReps: number | null
  maxVolumeKg: number | null
  /** Estimated (Epley, 1–12 reps); external load only. */
  bestE1rmKg: number | null
  maxTotalReps: number | null
}

export interface ExercisePoint {
  sessionId: string
  startedAt: string
  localStartDate: string
  routineName: string
  completedSets: number
  reps: number | null
  totalReps: number | null
  maxWeightKg: number | null
  maxReps: number | null
  volumeKg: number | null
  bestE1rmKg: number | null
  newRecords: RecordFlags
}

export interface ExerciseSeries {
  /** One series per convention (exercise + load type + loading), never joined. */
  recordKey: string
  loadType: LoadType
  loading: Loading
  records: SeriesRecords
  /** The newest points (oldest first); records cover the whole history. */
  points: ExercisePoint[]
  /** Workouts with this exercise and convention in the whole history. */
  totalPoints: number
}

export interface ExerciseProgress {
  exerciseKey: string
  name: string | null
  series: ExerciseSeries[]
  previous: { sessionId: string; startedAt: string; loadType: LoadType; loading: Loading; sets: { type: SetType; weightKg?: number; reps: number }[] } | null
}

export interface RecordListEntry {
  recordKey: string
  exerciseKey: string
  name: string
  loadType: LoadType
  loading: Loading
  workouts: number
  lastPerformedAt: string
  maxWeightKg: number | null
  bestE1rmKg: number | null
  maxReps: number | null
  maxVolumeKg: number | null
  maxTotalReps: number | null
}

export interface WeeklySummaryRow {
  weekStart: string
  weekEnd: string
  /** The current week ("so far"). */
  partial: boolean
  workouts: number
  durationMs: number
  averageDurationMs: number | null
  completedSets: number
  warmupSets: number
  totalReps: number
  volumeKg: number
  activeSetMs: number
  restMs: number
  transitionMs: number
  unattributedMs: number
  untimedSets: number
}

export interface WeeklyAnalytics {
  range: WeekRange
  currentWeek: string
  firstWeek: string
  weeks: WeeklySummaryRow[]
}

export interface ExerciseWeek {
  weekStart: string
  partial: boolean
  workouts: number
  /** Null for a week without the exercise: a gap, never 0. */
  maxWeightKg: number | null
  totalReps: number | null
  volumeKg: number | null
  bestE1rmKg: number | null
  newRecords: RecordFlags
}

export interface ExerciseWeekly {
  exerciseKey: string
  name: string | null
  range: WeekRange
  currentWeek: string
  firstWeek: string
  series: { recordKey: string; loadType: LoadType; loading: Loading; records: SeriesRecords; weeks: ExerciseWeek[] }[]
}
