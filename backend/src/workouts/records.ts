/**
 * Personal records from completed exercise summaries (FIT-31). Pure; the analytics and progress
 * tasks (WM-12 onwards) load the completed sessions and pass their exercises here.
 *
 * Records are grouped by recordKey (exercise + load type + loading), so a convention change on a
 * custom exercise starts new records instead of comparing different quantities. Values are the
 * entered ones: per dumbbell for paired, per side for unilateral, added weight for bodyweight.
 */
import { recordKey, type Loading, type LoadType } from './rules.js'
import type { ExerciseSummary } from './timeline.js'

export interface RecordSource {
  exerciseKey: string
  loadType: LoadType
  loading: Loading
  summary?: (Pick<ExerciseSummary, 'maxWeightKg' | 'bestE1rmKg' | 'maxReps'> & Partial<Pick<ExerciseSummary, 'volumeKg' | 'totalReps'>>) | null
}

export interface PersonalRecords {
  recordKey: string
  exerciseKey: string
  loadType: LoadType
  loading: Loading
  /** Heaviest entered weight with ≥ 1 rep (bodyweight: added weight); null if none. */
  maxWeightKg: number | null
  /** Best estimated 1RM; always null for bodyweight exercises. */
  bestE1rmKg: number | null
  /** Most entered repetitions in one working set; null if none. */
  maxReps: number | null
  /** Highest volume of the exercise in one workout (FIT-43: the summary's volumeKg, loading factor applied); null if none above 0. */
  maxVolumeKg: number | null
  /** Most working-set total reps in one workout (FIT-43, e.g. bodyweight progress); null if none above 0. */
  maxTotalReps: number | null
}

/** Zero volume or reps (no weight recorded, bodyweight without added load) is no record: never 0 kg. */
const positive = (value: number | null | undefined) => (typeof value === 'number' && value > 0 ? value : null)

const larger =(current: number | null, next: number | null | undefined) =>
  next === null || next === undefined ? current : current === null ? next : Math.max(current, next)

export function personalRecords(exercises: readonly RecordSource[]): Map<string, PersonalRecords> {
  const records = new Map<string, PersonalRecords>()
  for (const exercise of exercises) {
    if (!exercise.summary) continue
    const key = recordKey(exercise.exerciseKey, exercise.loadType, exercise.loading)
    const record = records.get(key) ?? {
      recordKey: key,
      exerciseKey: exercise.exerciseKey,
      loadType: exercise.loadType,
      loading: exercise.loading,
      maxWeightKg: null,
      bestE1rmKg: null,
      maxReps: null,
      maxVolumeKg: null,
      maxTotalReps: null,
    }
    record.maxWeightKg = larger(record.maxWeightKg, exercise.summary.maxWeightKg)
    if (exercise.loadType === 'external') record.bestE1rmKg = larger(record.bestE1rmKg, exercise.summary.bestE1rmKg)
    record.maxReps = larger(record.maxReps, exercise.summary.maxReps)
    record.maxVolumeKg = larger(record.maxVolumeKg, positive(exercise.summary.volumeKg))
    record.maxTotalReps = larger(record.maxTotalReps, positive(exercise.summary.totalReps))
    records.set(key, record)
  }
  return records
}
