import { APP_LOCALE } from '@/constants/locale'
import type { Loading, LoadType } from '@/constants/exercise-catalog'
import { totalRepsLabel } from '@/features/workouts/progress/progress-format'
import { formatCount, formatKg } from '@/features/workouts/session/workout-format'
import type { ComparisonMetrics, ComparisonWorkout, ComparisonWorkoutCount, SameWeightReps } from '@/types/exercise-comparison'

/**
 * Labels, formats and chart normalisation for the exercise comparison (FIT-56, FIT-57). The figures
 * come from the server; this file only words and scales them. The normalisations are display aids
 * (documented in docs/exercise-progress.md), never a fitness score.
 */

export const PERIODS: readonly { value: ComparisonWorkoutCount; label: string; description: string }[] = [
  { value: 2, label: 'Last workout', description: 'Your latest workout against the one before it' },
  { value: 3, label: 'Last 3 workouts', description: 'Your three latest workouts' },
  { value: 6, label: 'Last 6 workouts', description: 'Your six latest workouts' },
]
export const DEFAULT_PERIOD: ComparisonWorkoutCount = 3
export const parsePeriod = (value: string | null): ComparisonWorkoutCount => PERIODS.find((period) => String(period.value) === value)?.value ?? DEFAULT_PERIOD

export type ChartMetric = 'maxWeightKg' | 'totalReps' | 'volumeKg' | 'bestE1rmKg'
export const CHART_METRIC_ORDER: readonly ChartMetric[] = ['maxWeightKg', 'totalReps', 'volumeKg', 'bestE1rmKg']

/**
 * One colour and line style per metric, the same in every chart (colour follows the metric). Slots
 * chart-1, 3, 4, 5 in this order pass the categorical palette checks on the light surface; the line
 * styles and the legend carry identity as well, never colour alone.
 */
export const METRIC_STYLE: Record<ChartMetric, { stroke: string; fill: string; swatch: string; dash?: string }> = {
  maxWeightKg: { stroke: 'stroke-chart-1', fill: 'fill-chart-1', swatch: 'bg-chart-1' },
  totalReps: { stroke: 'stroke-chart-3', fill: 'fill-chart-3', swatch: 'bg-chart-3', dash: '6 4' },
  volumeKg: { stroke: 'stroke-chart-4', fill: 'fill-chart-4', swatch: 'bg-chart-4', dash: '2 3' },
  bestE1rmKg: { stroke: 'stroke-chart-5', fill: 'fill-chart-5', swatch: 'bg-chart-5', dash: '10 3 2 3' },
}

export function metricLabel(metric: ChartMetric, loading: Loading, loadType: LoadType): string {
  switch (metric) {
    case 'maxWeightKg':
      if (loadType === 'bodyweight') return 'Added weight'
      return loading === 'paired' ? 'Working weight (each)' : loading === 'unilateral' ? 'Working weight (per side)' : 'Working weight'
    case 'totalReps':
      return totalRepsLabel(loading).replace('Total reps', 'Working reps')
    case 'volumeKg':
      return 'Volume'
    case 'bestE1rmKg':
      return 'Estimated 1RM'
  }
}

export const formatMetric = (metric: ChartMetric, value: number) => (metric === 'totalReps' ? formatCount(value) : formatKg(value))

/** Metrics with a value in at least one workout, in the fixed order. */
export function availableMetrics(workouts: readonly Pick<ComparisonWorkout, 'metrics'>[]): ChartMetric[] {
  return CHART_METRIC_ORDER.filter((metric) => workouts.some((workout) => workout.metrics[metric] !== null))
}

const round1 = (value: number) => Math.round(value * 10) / 10

/** "+3.2%", "−3.2%", "No change"; null without a baseline (never Infinity or NaN). */
export function formatPercentChange(percent: number | null): string | null {
  if (percent === null) return null
  if (percent === 0) return 'No change'
  return `${percent > 0 ? '+' : '−'}${Math.abs(percent)}%`
}

export const changeTone = (percent: number | null): 'up' | 'down' | 'same' | null => (percent === null ? null : percent > 0 ? 'up' : percent < 0 ? 'down' : 'same')

const loadAt = (weightKg: number | null, loadType: LoadType) => (weightKg === null ? 'bodyweight' : loadType === 'bodyweight' ? `BW + ${formatKg(weightKg)}` : formatKg(weightKg))

/** "+2 reps at 80 kg (+25%)", "Same reps at 80 kg"; null when the previous workout had no set at that weight. */
export function formatSameWeightReps(change: SameWeightReps | null, loadType: LoadType): string | null {
  if (!change) return null
  const difference = change.reps - change.previousReps
  const at = loadAt(change.weightKg, loadType)
  if (difference === 0) return `Same reps at ${at}`
  const percent = formatPercentChange(change.percent)
  return `${difference > 0 ? '+' : '−'}${Math.abs(difference)} ${Math.abs(difference) === 1 ? 'rep' : 'reps'} at ${at}${percent ? ` (${percent})` : ''}`
}

/**
 * Index to the first workout = 100 (multi-line chart): metrics in kg, reps and kg·reps share one axis
 * without mixing units. Without a positive first value the series has no index (all null).
 */
export function indexedSeries(values: readonly (number | null)[]): (number | null)[] {
  const base = values[0]
  if (base === null || base === undefined || !(base > 0)) return values.map(() => null)
  return values.map((value) => (value === null ? null : round1((value / base) * 100)))
}

export interface RadarAxis {
  metric: ChartMetric
  label: string
  /** Scaled 0–100: the larger of the two workouts is 100. Null: no value in that workout. */
  earliest: number | null
  latest: number | null
  rawEarliest: number | null
  rawLatest: number | null
}

/**
 * Radar profile of the earliest and latest workout: each axis is divided by the larger of its two
 * values, so the larger one reaches the edge (100) and the other shows its share. Axes without a
 * positive value in either workout are left out. A relative picture of two workouts, not a score.
 */
export function radarAxes(earliest: ComparisonMetrics, latest: ComparisonMetrics, loadType: LoadType, loading: Loading): RadarAxis[] {
  return CHART_METRIC_ORDER.flatMap((metric) => {
    const a = earliest[metric]
    const b = latest[metric]
    const top = Math.max(a ?? 0, b ?? 0)
    if (!(top > 0)) return []
    return [{ metric, label: metricLabel(metric, loading, loadType), earliest: a === null ? null : round1((a / top) * 100), latest: b === null ? null : round1((b / top) * 100), rawEarliest: a, rawLatest: b }]
  })
}

type ComparisonSet = ComparisonWorkout['sets'][number]

/** Working sets numbered on their own (set 1 = the first working set); warm-ups listed apart, per workout. */
export function splitSets(workouts: readonly Pick<ComparisonWorkout, 'sets'>[]): { working: ComparisonSet[][]; warmups: ComparisonSet[][]; workingRows: number } {
  const working = workouts.map((workout) => workout.sets.filter((set) => set.type === 'normal'))
  const warmups = workouts.map((workout) => workout.sets.filter((set) => set.type === 'warmup'))
  return { working, warmups, workingRows: Math.max(0, ...working.map((sets) => sets.length)) }
}

/** The calendar day of an instant on this device ("3 Dec 2026"). */
export const formatDay = (iso: string) => new Intl.DateTimeFormat(APP_LOCALE, { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso))

/** An axis label in short lines (about 10 characters), a parenthesis kept whole: "Working weight (per side)" → 3 lines. */
export function labelLines(label: string): string[] {
  const words = label.match(/\([^)]*\)|\S+/g) ?? [label]
  const lines: string[] = []
  for (const word of words) {
    const last = lines.at(-1)
    if (last !== undefined && `${last} ${word}`.length <= 10) lines[lines.length - 1] = `${last} ${word}`
    else lines.push(word)
  }
  return lines
}
