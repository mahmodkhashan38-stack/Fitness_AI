import { describe, expect, it } from 'vitest'
import { bestRepsByWeight, buildComparison, percentChange, sameWeightReps, type ComparisonWorkoutSource } from '../src/workouts/comparison.js'

/** FIT-55: the pure comparison calculations (no database). */
const DAY = 86_400_000
const T0 = Date.UTC(2026, 10, 2, 10)

type SetSpec = [weightKg: number | null, reps: number, type?: 'normal' | 'warmup']

/** One workout's sets of the exercise; the summary is worked out like the stored one (FIT-31 rules). */
function workout(n: number, sets: SetSpec[], overrides: Partial<ComparisonWorkoutSource> = {}): ComparisonWorkoutSource {
  const loadType = overrides.loadType ?? 'external'
  const loading = overrides.loading ?? 'bilateral'
  const factor = loading === 'bilateral' ? 1 : 2
  const working = sets.filter(([, , type]) => type !== 'warmup')
  const weights = working.filter(([weight, reps]) => weight !== null && weight > 0 && reps >= 1).map(([weight]) => weight as number)
  const e1rms = loadType === 'external' ? working.flatMap(([w, r]) => (w !== null && w > 0 && r >= 1 && r <= 12 ? [Math.round((r === 1 ? w : w * (1 + r / 30)) * 10) / 10] : [])) : []
  return {
    sessionId: `s${n}`,
    startedAt: new Date(T0 + n * DAY),
    localStartDate: new Date(T0 + n * DAY).toISOString().slice(0, 10),
    timeZone: 'UTC',
    routineId: 'r1',
    routineName: 'Push Day',
    name: 'Barbell Bench Press',
    loadType,
    loading,
    sets: sets.map(([weightKg, reps, type]) => ({ type: type ?? 'normal', weightKg, reps })),
    summary: {
      completedSets: working.length,
      warmupSets: sets.length - working.length,
      reps: working.reduce((sum, [, reps]) => sum + reps, 0),
      totalReps: working.reduce((sum, [, reps]) => sum + reps * (loading === 'unilateral' ? 2 : 1), 0),
      volumeKg: working.reduce((sum, [weight, reps]) => sum + (weight ?? 0) * reps * factor, 0),
      maxWeightKg: weights.length ? Math.max(...weights) : null,
      maxReps: working.length ? Math.max(...working.map(([, reps]) => reps)) : null,
      bestE1rmKg: e1rms.length ? Math.max(...e1rms) : null,
    },
    ...overrides,
  }
}

const inRoutine = (routineId: string | null) => (source: ComparisonWorkoutSource) => source.routineId === routineId

describe('percentChange', () => {
  it('is (current − previous) / previous × 100, one decimal, and null without a positive baseline', () => {
    expect(percentChange(110, 100)).toBe(10)
    expect(percentChange(90, 100)).toBe(-10)
    expect(percentChange(100, 100)).toBe(0)
    expect(percentChange(85, 82.5)).toBe(3)
    expect(percentChange(1, 3)).toBe(-66.7)
    for (const [current, previous] of [[10, 0], [10, null], [null, 10], [null, null], [0, 0], [10, -5]] as const) {
      expect(percentChange(current, previous), `${current} vs ${previous}`).toBeNull()
    }
    // Never "-0".
    expect(Object.is(percentChange(100.0001, 100), 0)).toBe(true)
    expect(Object.is(percentChange(99.9999, 100), 0)).toBe(true)
  })
})

describe('repetitions at the same weight', () => {
  it('keeps the most reps per exact weight from working sets only; bodyweight sets share one key', () => {
    const best = bestRepsByWeight([
      { type: 'warmup', weightKg: 80, reps: 15 },
      { type: 'normal', weightKg: 80, reps: 8 },
      { type: 'normal', weightKg: 80, reps: 10 },
      { type: 'normal', weightKg: 82.5, reps: 6 },
      { type: 'normal', weightKg: null, reps: 12 },
    ])
    expect([...best]).toEqual([
      ['80', 10],
      ['82.5', 6],
      ['bodyweight', 12],
    ])
  })

  it('compares the heaviest working weight of the current workout with the same weight before; a lower weight never counts', () => {
    const previous = workout(1, [[80, 8], [80, 8], [75, 12]])
    expect(sameWeightReps(workout(2, [[80, 10], [80, 9]]), previous)).toEqual({ weightKg: 80, reps: 10, previousReps: 8, percent: 25 })
    expect(sameWeightReps(workout(2, [[80, 6]]), previous)).toEqual({ weightKg: 80, reps: 6, previousReps: 8, percent: -25 })
    // 75 kg × 12 before is not a same-weight baseline for 85 kg: nothing to compare.
    expect(sameWeightReps(workout(2, [[85, 5], [75, 14]]), previous)).toBeNull()
    expect(sameWeightReps(workout(2, [[80, 8]]), null)).toBeNull()
    // Bodyweight without added load: reps at bodyweight.
    const pushUps = (n: number, reps: number) => workout(n, [[null, reps]], { loadType: 'bodyweight' })
    expect(sameWeightReps(pushUps(2, 18), pushUps(1, 15))).toEqual({ weightKg: null, reps: 18, previousReps: 15, percent: 20 })
  })
})

describe('buildComparison', () => {
  it('shows the latest N workouts of the routine oldest first; the first column compares with the workout before the window', () => {
    const history = [1, 2, 3, 4, 5].map((n) => workout(n, [[60 + n * 2.5, 8]]))
    const three = buildComparison(history, { relevant: inRoutine('r1'), workouts: 3 })
    expect(three.workouts.map((w) => w.sessionId)).toEqual(['s3', 's4', 's5'])
    expect(three.workouts[0]!.changes.baselineSessionId).toBe('s2')
    expect(three.workouts[0]!.changes.maxWeightKg).toBe(percentChange(67.5, 65))
    expect(three.workouts[2]!.changes.baselineSessionId).toBe('s4')

    const two = buildComparison(history, { relevant: inRoutine('r1'), workouts: 2 })
    expect(two.workouts.map((w) => w.sessionId)).toEqual(['s4', 's5'])
    const six = buildComparison(history, { relevant: inRoutine('r1'), workouts: 6 })
    // Fewer workouts than asked: only the real ones, the first without a baseline.
    expect(six.workouts.map((w) => w.sessionId)).toEqual(['s1', 's2', 's3', 's4', 's5'])
    expect(six.workouts[0]!.changes).toEqual({ baselineSessionId: null, maxWeightKg: null, totalReps: null, volumeKg: null, bestE1rmKg: null, sameWeightReps: null })
    expect(buildComparison([], { relevant: inRoutine('r1'), workouts: 3 })).toMatchObject({ workouts: [], exercise: null, strength: null })
  })

  it('orders by local date then start time, not by insertion', () => {
    const late = workout(3, [[70, 5]], { sessionId: 'late', startedAt: new Date(T0 + 3 * DAY + 8 * 3_600_000) })
    const early = workout(3, [[60, 5]], { sessionId: 'early' })
    const result = buildComparison([late, workout(1, [[50, 5]]), early], { relevant: inRoutine('r1'), workouts: 6 })
    expect(result.workouts.map((w) => w.sessionId)).toEqual(['s1', 'early', 'late'])
  })

  it('counts only the selected routine for the columns, but records over the whole history of the exercise', () => {
    const other = (n: number, sets: SetSpec[]) => workout(n, sets, { routineId: 'r2', routineName: 'Upper Body' })
    const history = [workout(1, [[80, 5]]), other(2, [[100, 3]]), workout(3, [[85, 5]]), other(4, [[90, 5]]), workout(5, [[100, 3]])]
    const result = buildComparison(history, { relevant: inRoutine('r1'), workouts: 2 })
    expect(result.workouts.map((w) => w.sessionId)).toEqual(['s3', 's5'])
    // The previous relevant workout is s3 (same routine), not s4.
    expect(result.workouts[1]!.changes.baselineSessionId).toBe('s3')
    expect(result.records.maxWeightKg).toEqual({ value: 100, sessionId: 's2', startedAt: new Date(T0 + 2 * DAY).toISOString() })
    // 100 kg in s5 equals the 100 kg of s2 in another routine: a tie, not a new record.
    expect(result.workouts[1]!.records.maxWeightKg).toBe('tie')
    expect(result.workouts[0]!.records.maxWeightKg).toBeNull()
  })

  it('records: initial for the first workout (the baseline), new above every earlier workout, tie when equal, none for a lower value', () => {
    const history = [workout(1, [[80, 8]]), workout(2, [[85, 6]]), workout(3, [[85, 6]]), workout(4, [[82.5, 10]])]
    const result = buildComparison(history, { relevant: inRoutine('r1'), workouts: 6 })
    expect(result.workouts.map((w) => w.records.maxWeightKg)).toEqual(['initial', 'new', 'tie', null])
    expect(result.workouts.map((w) => w.records.volumeKg)).toEqual(['initial', null, null, 'new'])
    // e1RM: 80×8 = 101.3; 85×6 = 102; 102 tie; 82.5×10 = 110 new.
    expect(result.workouts.map((w) => w.records.bestE1rmKg)).toEqual(['initial', 'new', 'tie', 'new'])
    // The baseline is not a repetition record either.
    expect(result.workouts[0]!.records.repsAtWeight).toEqual([])
    expect(result.records).toMatchObject({ maxWeightKg: { value: 85, sessionId: 's2' }, bestE1rmKg: { value: 110, sessionId: 's4' }, maxVolumeKg: { value: 825, sessionId: 's4' } })
  })

  it('initial record: only for the first workout with a value in the whole history, also from another routine', () => {
    const elsewhere = workout(1, [[70, 8]], { routineId: 'r2' })
    const result = buildComparison([elsewhere, workout(2, [[60, 8]]), workout(3, [[75, 5]])], { relevant: inRoutine('r1'), workouts: 6 })
    // r1's first workout is not the exercise's first: 60 kg is below the 70 kg done in r2 — no record, no baseline.
    expect(result.workouts.map((w) => w.records.maxWeightKg)).toEqual([null, 'new'])
    const pushUps = (n: number, sets: SetSpec[]) => workout(n, sets, { loadType: 'bodyweight', name: 'Push-up' })
    const bodyweight = buildComparison([pushUps(1, [[null, 15]]), pushUps(2, [[10, 8]]), pushUps(3, [[10, 8]])], { relevant: inRoutine('r1'), workouts: 6 })
    // No added weight in the first workout: the first workout with added weight is the baseline.
    expect(bodyweight.workouts.map((w) => w.records.maxWeightKg)).toEqual([null, 'initial', 'tie'])
    expect(bodyweight.workouts.map((w) => w.records.bestE1rmKg)).toEqual([null, null, null])
  })

  it('repetition records count only at the same weight; more reps at a lower weight is no record', () => {
    const history = [workout(1, [[80, 8], [70, 10]]), workout(2, [[80, 10], [70, 12]]), workout(3, [[60, 20]]), workout(4, [[80, 10]])]
    const result = buildComparison(history, { relevant: inRoutine('r1'), workouts: 6 })
    expect(result.workouts[1]!.records.repsAtWeight).toEqual([
      { weightKg: 80, reps: 10, status: 'new' },
      { weightKg: 70, reps: 12, status: 'new' },
    ])
    // 60 kg was never done before: nothing to beat, so no repetition record.
    expect(result.workouts[2]!.records.repsAtWeight).toEqual([])
    expect(result.workouts[3]!.records.repsAtWeight).toEqual([{ weightKg: 80, reps: 10, status: 'tie' }])
  })

  it('leaves warm-ups out of every metric and record but lists them as sets', () => {
    const history = [workout(1, [[60, 8]]), workout(2, [[100, 5, 'warmup'], [62.5, 8]])]
    const result = buildComparison(history, { relevant: inRoutine('r1'), workouts: 2 })
    const latest = result.workouts[1]!
    expect(latest.sets).toEqual([
      { type: 'warmup', weightKg: 100, reps: 5, e1rmKg: null },
      { type: 'normal', weightKg: 62.5, reps: 8, e1rmKg: 79.2 },
    ])
    expect(latest.metrics).toEqual({ maxWeightKg: 62.5, completedSets: 1, totalReps: 8, volumeKg: 500, bestE1rmKg: 79.2 })
    expect(latest.records.maxWeightKg).toBe('new')
  })

  it('bodyweight: added weight only, no estimated 1RM, no strength change, reps compared at bodyweight', () => {
    const pushUps = (n: number, sets: SetSpec[]) => workout(n, sets, { loadType: 'bodyweight', name: 'Push-up' })
    const result = buildComparison([pushUps(1, [[null, 15], [null, 12]]), pushUps(2, [[null, 18], [null, 14]])], { relevant: inRoutine('r1'), workouts: 2 })
    expect(result.workouts[1]!.metrics).toEqual({ maxWeightKg: null, completedSets: 2, totalReps: 32, volumeKg: null, bestE1rmKg: null })
    expect(result.workouts[1]!.changes).toMatchObject({ maxWeightKg: null, volumeKg: null, bestE1rmKg: null, totalReps: percentChange(32, 27), sameWeightReps: { weightKg: null, reps: 18, previousReps: 15 } })
    expect(result.strength).toEqual({ metric: 'bestE1rmKg', available: false, reason: 'bodyweight', from: null, to: null, percent: null })
    expect(result.exercise).toMatchObject({ name: 'Push-up', loadType: 'bodyweight' })
  })

  it('unilateral: weight per side as entered, volume and total reps from the stored summary (both sides)', () => {
    const rows = (n: number) => workout(n, [[20, 10]], { loading: 'unilateral', name: 'One-arm Row' })
    const result = buildComparison([rows(1), rows(2)], { relevant: inRoutine('r1'), workouts: 2 })
    expect(result.workouts[1]!.metrics).toMatchObject({ maxWeightKg: 20, totalReps: 20, volumeKg: 400 })
  })

  it('strength change: earliest to latest displayed estimated 1RM; one workout or a missing value is "not available"', () => {
    const history = [workout(1, [[80, 8]]), workout(2, [[85, 6]]), workout(3, [[80, 5]])]
    const result = buildComparison(history, { relevant: inRoutine('r1'), workouts: 3 })
    expect(result.strength).toEqual({ metric: 'bestE1rmKg', available: true, reason: null, from: 101.3, to: 93.3, percent: percentChange(93.3, 101.3) })
    expect(result.strength!.percent).toBeLessThan(0)
    expect(buildComparison([workout(1, [[80, 8]])], { relevant: inRoutine('r1'), workouts: 2 }).strength).toMatchObject({ available: false, reason: 'single' })
    // 15 reps: outside the 1–12 range of the estimate.
    expect(buildComparison([workout(1, [[50, 15]]), workout(2, [[80, 8]])], { relevant: inRoutine('r1'), workouts: 2 }).strength).toMatchObject({ available: false, reason: 'missing' })
  })

  it('compares only workouts logged the same way as the latest one, and says how many were left out', () => {
    const paired = (n: number) => workout(n, [[20, 10]], { loading: 'paired' })
    const result = buildComparison([workout(1, [[40, 10]]), workout(2, [[42.5, 10]]), paired(3), paired(4)], { relevant: inRoutine('r1'), workouts: 6 })
    expect(result.workouts.map((w) => w.sessionId)).toEqual(['s3', 's4'])
    expect(result.otherConventionWorkouts).toBe(2)
    expect(result.exercise).toMatchObject({ loading: 'paired' })
  })

  it('a workout without the routine (routineId null) is its own group', () => {
    const free = (n: number) => workout(n, [[50, 5]], { routineId: null, routineName: 'Workout' })
    const result = buildComparison([free(1), workout(2, [[60, 5]]), free(3)], { relevant: inRoutine(null), workouts: 6 })
    expect(result.workouts.map((w) => w.sessionId)).toEqual(['s1', 's3'])
  })
})
