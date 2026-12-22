/**
 * Exercise comparison (FIT-55): one exercise across the latest completed workouts of a routine,
 * workout by workout. Pure; the history service loads the workouts and passes them here.
 *
 * Rules (docs/exercise-progress.md):
 * - Figures come from each workout's stored exercise summary (warm-ups already left out, loading
 *   factor applied to volume, Epley estimate from 1–12 reps, external load only), through the same
 *   `workingMetrics` as the Progress records, so the two never disagree.
 * - The columns are the selected routine's workouts; each one is compared with the routine's
 *   previous workout with the exercise (also when that one is before the window).
 * - Records are exercise-level: worked out over the whole history of the exercise in every routine,
 *   with the same convention (load type + loading, FIT-31). A value above every earlier workout is a
 *   new record, an equal one a tie. The first workout with a value is the initial record: the
 *   baseline, never shown as an improvement. Repetition records start at the second workout with a
 *   weight (the first one at a weight is a baseline, not a record).
 * - Repetition records and changes count only at exactly the same weight: more reps at a lower
 *   weight is not a repetition improvement.
 * - Percent changes need a positive baseline; otherwise they are null, never Infinity or NaN.
 */
import { workingMetrics, type ExerciseSessionSource } from './analytics.js'
import { estimatedOneRepMax, type Loading, type LoadType } from './rules.js'

export interface ComparisonSetSource {
  type: 'normal' | 'warmup'
  /** As entered (per implement, per side, or added weight); null without a weight. */
  weightKg: number | null
  reps: number
}

/** One completed workout's view of the exercise (several items of the same exercise merged, sets in order). */
export interface ComparisonWorkoutSource {
  sessionId: string
  startedAt: Date
  localStartDate: string
  timeZone: string
  routineId: string | null
  routineName: string
  name: string
  loadType: LoadType
  loading: Loading
  /** Done sets only. */
  sets: ComparisonSetSource[]
  summary: ExerciseSessionSource['summary']
}

/** 'initial': the first workout with a value (the baseline, not an improvement). */
export type RecordStatus = 'new' | 'tie' | 'initial' | null

export interface ComparisonMetrics {
  /** Heaviest working-set weight with ≥ 1 rep (bodyweight: added weight); null without one. */
  maxWeightKg: number | null
  completedSets: number
  /** Working-set reps, both sides of unilateral sets counted; null without working sets. */
  totalReps: number | null
  /** Null when no working set carried a weight (never 0 kg). */
  volumeKg: number | null
  bestE1rmKg: number | null
}

export interface SameWeightReps {
  /** The weight compared (the current workout's heaviest working weight); null: bodyweight. */
  weightKg: number | null
  reps: number
  previousReps: number
  percent: number | null
}

export interface ComparisonChanges {
  /** The previous relevant workout the changes compare with; null for the first one. */
  baselineSessionId: string | null
  maxWeightKg: number | null
  totalReps: number | null
  volumeKg: number | null
  bestE1rmKg: number | null
  sameWeightReps: SameWeightReps | null
}

export interface ComparisonWorkout {
  sessionId: string
  startedAt: string
  localStartDate: string
  timeZone: string
  routineName: string
  sets: (ComparisonSetSource & { e1rmKg: number | null })[]
  metrics: ComparisonMetrics
  changes: ComparisonChanges
  records: { maxWeightKg: RecordStatus; bestE1rmKg: RecordStatus; volumeKg: RecordStatus; repsAtWeight: { weightKg: number | null; reps: number; status: 'new' | 'tie' }[] }
}

export interface RecordValue {
  value: number
  /** The first workout that reached it. */
  sessionId: string
  startedAt: string
}

export interface ComparisonResult {
  exercise: { name: string; loadType: LoadType; loading: Loading } | null
  /** Oldest first, latest last; at most the requested number. */
  workouts: ComparisonWorkout[]
  /** All-time records of the exercise (every routine, same convention). */
  records: { maxWeightKg: RecordValue | null; bestE1rmKg: RecordValue | null; maxVolumeKg: RecordValue | null; maxReps: RecordValue | null }
  /** Estimated strength change from the earliest to the latest displayed workout. */
  strength: { metric: 'bestE1rmKg'; available: boolean; reason: 'bodyweight' | 'single' | 'missing' | null; from: number | null; to: number | null; percent: number | null } | null
  /** Workouts of the routine logged another way (other load type or loading): not compared. */
  otherConventionWorkouts: number
}

/** ((current − previous) / previous) × 100, rounded to 0.1; null unless both exist and the baseline is above 0. */
export function percentChange(current: number | null | undefined, previous: number | null | undefined): number | null {
  if (typeof current !== 'number' || typeof previous !== 'number' || !Number.isFinite(current) || !Number.isFinite(previous) || previous <= 0) return null
  const value = Math.round(((current - previous) / previous) * 1000) / 10
  return value === 0 ? 0 : value
}

const BODYWEIGHT_KEY = 'bodyweight'
const weightKey = (weightKg: number | null) => (weightKg === null ? BODYWEIGHT_KEY : String(weightKg))
const weightOf = (key: string) => (key === BODYWEIGHT_KEY ? null : Number(key))

/** The most reps per exact weight among working sets (insertion order: first appearance). */
export function bestRepsByWeight(sets: readonly ComparisonSetSource[]): Map<string, number> {
  const best = new Map<string, number>()
  for (const set of sets) {
    if (set.type !== 'normal' || !(set.reps >= 1)) continue
    const key = weightKey(set.weightKg)
    best.set(key, Math.max(best.get(key) ?? 0, set.reps))
  }
  return best
}

/**
 * Reps at the current workout's heaviest working weight against the previous workout at exactly that
 * weight; null when the previous workout has no working set at that weight.
 */
export function sameWeightReps(current: ComparisonWorkoutSource, previous: ComparisonWorkoutSource | null): SameWeightReps | null {
  if (!previous) return null
  const now = bestRepsByWeight(current.sets)
  if (now.size === 0) return null
  const heaviest = [...now.keys()].reduce((top, key) => ((weightOf(key) ?? 0) > (weightOf(top) ?? 0) ? key : top))
  const before = bestRepsByWeight(previous.sets).get(heaviest)
  if (before === undefined) return null
  const reps = now.get(heaviest)!
  return { weightKg: weightOf(heaviest), reps, previousReps: before, percent: percentChange(reps, before) }
}

const chronological = (a: ComparisonWorkoutSource, b: ComparisonWorkoutSource) =>
  a.localStartDate.localeCompare(b.localStartDate) || a.startedAt.getTime() - b.startedAt.getTime() || a.sessionId.localeCompare(b.sessionId)

const convention = (source: ComparisonWorkoutSource) => `${source.loadType}/${source.loading}`

const statusOf = (value: number | null, best: number | null): RecordStatus => (value === null ? null : best === null ? 'initial' : value > best ? 'new' : value === best ? 'tie' : null)

function metricsOf(source: ComparisonWorkoutSource): ComparisonMetrics {
  const { maxWeightKg, completedSets, totalReps, volumeKg, bestE1rmKg } = workingMetrics(source.loadType, source.summary)
  return { maxWeightKg, completedSets, totalReps, volumeKg, bestE1rmKg }
}

/**
 * The comparison for the workouts that `relevant` selects (the routine), `workouts` at most.
 * `history` is every completed workout with the exercise, in any order and any routine.
 */
export function buildComparison(history: readonly ComparisonWorkoutSource[], { relevant, workouts }: { relevant: (source: ComparisonWorkoutSource) => boolean; workouts: number }): ComparisonResult {
  const sorted = [...history].sort(chronological)
  const latestRelevant = [...sorted].reverse().find(relevant)
  const empty: ComparisonResult = { exercise: null, workouts: [], records: { maxWeightKg: null, bestE1rmKg: null, maxVolumeKg: null, maxReps: null }, strength: null, otherConventionWorkouts: 0 }
  if (!latestRelevant) return empty
  const target = convention(latestRelevant)
  const same = sorted.filter((source) => convention(source) === target)

  // Records over the whole history of this convention, in order: each workout against the best before it.
  type Best = { value: number; sessionId: string; startedAt: string } | null
  const best: Record<'maxWeightKg' | 'bestE1rmKg' | 'maxVolumeKg' | 'maxReps', Best> = { maxWeightKg: null, bestE1rmKg: null, maxVolumeKg: null, maxReps: null }
  const repsBest = new Map<string, number>()
  const statuses = new Map<string, ComparisonWorkout['records']>()
  for (const source of same) {
    const metrics = workingMetrics(source.loadType, source.summary)
    const repsNow = bestRepsByWeight(source.sets)
    statuses.set(source.sessionId, {
      maxWeightKg: statusOf(metrics.maxWeightKg, best.maxWeightKg?.value ?? null),
      bestE1rmKg: statusOf(metrics.bestE1rmKg, best.bestE1rmKg?.value ?? null),
      volumeKg: statusOf(metrics.volumeKg, best.maxVolumeKg?.value ?? null),
      repsAtWeight: [...repsNow].flatMap(([key, reps]) => {
        const before = repsBest.get(key)
        const status = before === undefined ? null : reps > before ? 'new' : reps === before ? 'tie' : null
        return status ? [{ weightKg: weightOf(key), reps, status }] : []
      }),
    })
    const raise = (field: keyof typeof best, value: number | null) => {
      if (value !== null && (best[field] === null || value > best[field]!.value)) best[field] = { value, sessionId: source.sessionId, startedAt: source.startedAt.toISOString() }
    }
    raise('maxWeightKg', metrics.maxWeightKg)
    raise('bestE1rmKg', metrics.bestE1rmKg)
    raise('maxVolumeKg', metrics.volumeKg)
    raise('maxReps', metrics.maxReps)
    for (const [key, reps] of repsNow) repsBest.set(key, Math.max(repsBest.get(key) ?? 0, reps))
  }

  const routineWorkouts = same.filter(relevant)
  const window = routineWorkouts.slice(-(workouts + 1))
  const shown = window.length > workouts ? window.slice(1) : window
  const external = latestRelevant.loadType === 'external'

  const columns: ComparisonWorkout[] = shown.map((source) => {
    const index = routineWorkouts.indexOf(source)
    const previous = index > 0 ? routineWorkouts[index - 1]! : null
    const now = metricsOf(source)
    const before = previous ? metricsOf(previous) : null
    return {
      sessionId: source.sessionId,
      startedAt: source.startedAt.toISOString(),
      localStartDate: source.localStartDate,
      timeZone: source.timeZone,
      routineName: source.routineName,
      sets: source.sets.map((set) => ({
        ...set,
        e1rmKg: external && set.type === 'normal' && set.weightKg !== null ? estimatedOneRepMax(set.weightKg, set.reps) : null,
      })),
      metrics: now,
      changes: {
        baselineSessionId: previous?.sessionId ?? null,
        maxWeightKg: percentChange(now.maxWeightKg, before?.maxWeightKg),
        totalReps: percentChange(now.totalReps, before?.totalReps),
        volumeKg: percentChange(now.volumeKg, before?.volumeKg),
        bestE1rmKg: percentChange(now.bestE1rmKg, before?.bestE1rmKg),
        sameWeightReps: sameWeightReps(source, previous),
      },
      records: statuses.get(source.sessionId)!,
    }
  })

  const first = columns[0]?.metrics.bestE1rmKg ?? null
  const last = columns.at(-1)?.metrics.bestE1rmKg ?? null
  const reason: 'bodyweight' | 'single' | 'missing' | null = !external ? 'bodyweight' : columns.length < 2 ? 'single' : first === null || last === null ? 'missing' : null
  return {
    exercise: { name: latestRelevant.name, loadType: latestRelevant.loadType, loading: latestRelevant.loading },
    workouts: columns,
    records: best,
    strength: {
      metric: 'bestE1rmKg',
      available: reason === null,
      reason,
      from: reason === null || reason === 'missing' ? first : null,
      to: reason === null || reason === 'missing' ? last : null,
      percent: reason === null ? percentChange(last, first) : null,
    },
    otherConventionWorkouts: sorted.filter((source) => relevant(source) && convention(source) !== target).length,
  }
}
