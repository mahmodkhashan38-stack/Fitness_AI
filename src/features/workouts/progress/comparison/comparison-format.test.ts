import { describe, expect, it } from 'vitest'
import {
  availableMetrics,
  labelLines,
  changeTone,
  formatPercentChange,
  formatSameWeightReps,
  indexedSeries,
  parsePeriod,
  radarAxes,
  splitSets,
} from '@/features/workouts/progress/comparison/comparison-format'
import type { ComparisonMetrics, ComparisonWorkout } from '@/types/exercise-comparison'

const metrics = (overrides: Partial<ComparisonMetrics> = {}): ComparisonMetrics => ({ maxWeightKg: 80, completedSets: 3, totalReps: 24, volumeKg: 1920, bestE1rmKg: 101.3, ...overrides })

describe('changes', () => {
  it('formats a percent change with its sign and says when nothing changed; no baseline is no text', () => {
    expect(formatPercentChange(3.2)).toBe('+3.2%')
    expect(formatPercentChange(-12.5)).toBe('−12.5%')
    expect(formatPercentChange(0)).toBe('No change')
    expect(formatPercentChange(null)).toBeNull()
    expect([changeTone(3), changeTone(-1), changeTone(0), changeTone(null)]).toEqual(['up', 'down', 'same', null])
  })

  it('describes reps at the same weight, including bodyweight', () => {
    expect(formatSameWeightReps({ weightKg: 80, reps: 10, previousReps: 8, percent: 25 }, 'external')).toBe('+2 reps at 80 kg (+25%)')
    expect(formatSameWeightReps({ weightKg: 80, reps: 6, previousReps: 8, percent: -25 }, 'external')).toBe('−2 reps at 80 kg (−25%)')
    expect(formatSameWeightReps({ weightKg: 80, reps: 8, previousReps: 8, percent: 0 }, 'external')).toBe('Same reps at 80 kg')
    expect(formatSameWeightReps({ weightKg: null, reps: 18, previousReps: 15, percent: 20 }, 'bodyweight')).toBe('+3 reps at bodyweight (+20%)')
    expect(formatSameWeightReps({ weightKg: 10, reps: 13, previousReps: 12, percent: 8.3 }, 'bodyweight')).toBe('+1 rep at BW + 10 kg (+8.3%)')
    expect(formatSameWeightReps(null, 'external')).toBeNull()
  })

  it('reads the period from the URL: 2, 3 or 6 workouts, 3 by default', () => {
    expect([parsePeriod('2'), parsePeriod('3'), parsePeriod('6'), parsePeriod('4'), parsePeriod(null)]).toEqual([2, 3, 6, 3, 3])
  })
})

describe('chart normalisation', () => {
  it('indexes a series to its first workout = 100; without a positive first value there is no index', () => {
    expect(indexedSeries([80, 84, 76, null, 80])).toEqual([100, 105, 95, null, 100])
    expect(indexedSeries([null, 80])).toEqual([null, null])
    expect(indexedSeries([0, 10])).toEqual([null, null])
    expect(indexedSeries([50])).toEqual([100])
    expect(indexedSeries([])).toEqual([])
  })

  it('radar: each axis scaled to the larger of the two workouts = 100; missing or zero axes are left out', () => {
    const axes = radarAxes(metrics({ maxWeightKg: 80, totalReps: 24, volumeKg: 1920, bestE1rmKg: 101.3 }), metrics({ maxWeightKg: 85, totalReps: 20, volumeKg: 1700, bestE1rmKg: 106.3 }), 'external', 'bilateral')
    expect(axes.map((axis) => [axis.metric, axis.earliest, axis.latest])).toEqual([
      ['maxWeightKg', 94.1, 100],
      ['totalReps', 100, 83.3],
      ['volumeKg', 100, 88.5],
      ['bestE1rmKg', 95.3, 100],
    ])
    // Identical values: both 100. Bodyweight without load: weight, volume and 1RM have no data.
    const same = radarAxes(metrics(), metrics(), 'external', 'bilateral')
    expect(same.every((axis) => axis.earliest === 100 && axis.latest === 100)).toBe(true)
    const pushUps = radarAxes(metrics({ maxWeightKg: null, volumeKg: null, bestE1rmKg: null, totalReps: 30 }), metrics({ maxWeightKg: null, volumeKg: null, bestE1rmKg: null, totalReps: 36 }), 'bodyweight', 'bilateral')
    expect(pushUps.map((axis) => axis.metric)).toEqual(['totalReps'])
    // One side missing: that value is null (not drawn as 0), the axis stays.
    const half = radarAxes(metrics({ bestE1rmKg: null }), metrics(), 'external', 'bilateral')
    expect(half.find((axis) => axis.metric === 'bestE1rmKg')).toMatchObject({ earliest: null, latest: 100 })
  })

  it('offers only metrics that have data in at least one workout', () => {
    const workout = (m: Partial<ComparisonMetrics>) => ({ metrics: metrics(m) }) as ComparisonWorkout
    expect(availableMetrics([workout({}), workout({})])).toEqual(['maxWeightKg', 'totalReps', 'volumeKg', 'bestE1rmKg'])
    expect(availableMetrics([workout({ maxWeightKg: null, volumeKg: null, bestE1rmKg: null })])).toEqual(['totalReps'])
  })
})

describe('sets', () => {
  it('numbers working sets on their own and keeps warm-ups apart, per workout', () => {
    const a = { sets: [{ type: 'warmup', weightKg: 40, reps: 10, e1rmKg: null }, { type: 'normal', weightKg: 80, reps: 8, e1rmKg: 101.3 }, { type: 'normal', weightKg: 80, reps: 7, e1rmKg: 98.7 }] } as ComparisonWorkout
    const b = { sets: [{ type: 'normal', weightKg: 82.5, reps: 6, e1rmKg: 99 }] } as ComparisonWorkout
    const split = splitSets([a, b])
    expect(split.workingRows).toBe(2)
    expect(split.warmups.map((sets) => sets.length)).toEqual([1, 0])
    expect(split.working[1]).toEqual([{ type: 'normal', weightKg: 82.5, reps: 6, e1rmKg: 99 }])
  })
})

describe('radar axis labels', () => {
  it('wrap at about 10 characters and keep a parenthesis whole', () => {
    expect(labelLines('Volume')).toEqual(['Volume'])
    expect(labelLines('Estimated 1RM')).toEqual(['Estimated', '1RM'])
    expect(labelLines('Working weight (per side)')).toEqual(['Working', 'weight', '(per side)'])
  })
})
