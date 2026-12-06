import { describe, expect, it } from 'vitest'
import { addDays, exerciseSeries, exerciseWeeks, mondayOf, rangeWeeks, weeksBetween, weeklySummary, type ExerciseSessionSource } from '../src/workouts/analytics.js'
import { personalRecords } from '../src/workouts/records.js'
import { localDateIn, recordKey } from '../src/workouts/rules.js'
import { summarizeSession } from '../src/workouts/timeline.js'

const summary = (overrides: Partial<Parameters<typeof weeklySummary>[0][number]['summary']> = {}) => ({
  durationMs: 3_600_000,
  activeSetMs: 600_000,
  restMs: 1_200_000,
  transitionMs: 1_500_000,
  unattributedMs: 300_000,
  completedSets: 10,
  warmupSets: 2,
  totalReps: 80,
  volumeKg: 4000,
  untimedSets: 1,
  ...overrides,
})

describe('weeks (Monday–Sunday of the workout’s local start date)', () => {
  it.each([
    ['2026-11-23', '2026-11-23'], // Monday
    ['2026-11-29', '2026-11-23'], // Sunday
    ['2026-11-30', '2026-11-30'],
    ['2024-03-01', '2024-02-26'], // leap year
    ['2027-01-01', '2026-12-28'], // across a year
  ])('%s is in the week of %s', (date, monday) => expect(mondayOf(date)).toBe(monday))

  it('Sunday 23:59 and Monday 00:00 local fall in different weeks, whatever the UTC instant', () => {
    // Asia/Jerusalem is UTC+2 in November: Monday 00:00 local is Sunday 22:00 UTC.
    expect(mondayOf(localDateIn(new Date('2026-11-29T21:59:00Z'), 'Asia/Jerusalem'))).toBe('2026-11-23')
    expect(mondayOf(localDateIn(new Date('2026-11-29T22:00:00Z'), 'Asia/Jerusalem'))).toBe('2026-11-30')
    // Pacific/Auckland (UTC+13): a Sunday-UTC instant is already Monday locally.
    expect(mondayOf(localDateIn(new Date('2026-11-29T12:00:00Z'), 'Pacific/Auckland'))).toBe('2026-11-30')
  })

  it('daylight-saving changes don’t shift weeks (calendar arithmetic on local dates)', () => {
    // Europe/Berlin leaves DST on Sunday 2026-10-25 (UTC+1 afterwards): 23:30 that Sunday is still its week,
    // 00:30 on Monday is the next one.
    expect(mondayOf(localDateIn(new Date('2026-10-25T22:30:00Z'), 'Europe/Berlin'))).toBe('2026-10-19')
    expect(mondayOf(localDateIn(new Date('2026-10-25T23:30:00Z'), 'Europe/Berlin'))).toBe('2026-10-26')
    // US DST start (2027-03-14): weeks still step by exactly 7 days.
    expect(weeksBetween('2027-03-08', '2027-03-22')).toEqual(['2027-03-08', '2027-03-15', '2027-03-22'])
    expect(addDays('2027-03-14', 1)).toBe('2027-03-15')
  })

  it('ranges count back from the current week; all time starts at the first workout and is never truncated', () => {
    expect(rangeWeeks(4, '2026-11-23', null)).toEqual(['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23'])
    expect(rangeWeeks(12, '2026-11-23', null)).toHaveLength(12)
    expect(rangeWeeks('all', '2026-11-23', null)).toEqual(['2026-11-23'])
    const all = rangeWeeks('all', '2026-11-23', '2022-06-15')
    expect(all[0]).toBe('2022-06-13')
    expect(all.at(-1)).toBe('2026-11-23')
    expect(all.length).toBeGreaterThan(3 * 52)
  })
})

describe('weekly summary', () => {
  it('sums stored summaries by week; empty weeks are true zeros with no average; the current week is partial', () => {
    const weeks = ['2026-11-09', '2026-11-16', '2026-11-23']
    const rows = weeklySummary(
      [
        { localStartDate: '2026-11-09', summary: summary() },
        { localStartDate: '2026-11-15', summary: summary({ durationMs: 1_800_000, volumeKg: 1000.25 }) },
        { localStartDate: '2026-11-24', summary: summary({ completedSets: 4, totalReps: 30 }) },
        // Outside the range: ignored.
        { localStartDate: '2026-10-01', summary: summary() },
      ],
      weeks,
      '2026-11-23',
    )
    expect(rows.map((row) => [row.weekStart, row.weekEnd, row.partial, row.workouts, row.durationMs, row.averageDurationMs, row.volumeKg])).toEqual([
      ['2026-11-09', '2026-11-15', false, 2, 5_400_000, 2_700_000, 5000.25],
      ['2026-11-16', '2026-11-22', false, 0, 0, null, 0],
      ['2026-11-23', '2026-11-29', true, 1, 3_600_000, 3_600_000, 4000],
    ])
    // Unknown time around untimed sets stays separate from set time and rest.
    expect(rows[0]).toMatchObject({ activeSetMs: 1_200_000, restMs: 2_400_000, unattributedMs: 600_000, untimedSets: 2, warmupSets: 4 })
  })
})

const T = (date: string, hour = 10) => new Date(`${date}T${String(hour).padStart(2, '0')}:00:00Z`)

function source(date: string, overrides: Partial<ExerciseSessionSource> = {}, summaryOverrides: Partial<ExerciseSessionSource['summary']> = {}): ExerciseSessionSource {
  return {
    sessionId: `s-${date}-${overrides.loading ?? 'bilateral'}`,
    startedAt: T(date),
    localStartDate: date,
    routineName: 'Push Day',
    exerciseKey: 'catalog:chest.barbell-bench-press',
    name: 'Barbell Bench Press',
    loadType: 'external',
    loading: 'bilateral',
    ...overrides,
    summary: { completedSets: 3, warmupSets: 1, reps: 24, totalReps: 24, volumeKg: 1440, maxWeightKg: 60, maxReps: 8, bestE1rmKg: 76, ...summaryOverrides },
  }
}

describe('exercise progress and records', () => {
  it('hand-worked example: warm-ups excluded, Epley 1–12 reps, volume with the loading factor', () => {
    const t = (minute: number) => new Date(Date.UTC(2026, 10, 23, 10, minute))
    const exercise = (loading: 'bilateral' | 'paired' | 'unilateral', loadType: 'external' | 'bodyweight' = 'external') => ({
      itemId: 'item',
      loadType,
      loading,
      sets: [
        { setId: 'a', type: 'warmup' as const, weightKg: loadType === 'external' ? 100 : 0, reps: 20, startedAt: t(1), endedAt: t(2) },
        { setId: 'b', type: 'normal' as const, weightKg: loadType === 'external' ? 60 : 10, reps: 8, startedAt: t(3), endedAt: t(4) },
        { setId: 'c', type: 'normal' as const, weightKg: loadType === 'external' ? 62.5 : 0, reps: 15, endedAt: t(6) },
      ],
    })
    const run = (entry: ReturnType<typeof exercise>) => summarizeSession({ status: 'completed', startedAt: t(0), finishedAt: t(10), exercises: [entry] }).exercises[0]!
    // Bilateral: 60×8 + 62.5×15 = 1417.5; e1RM only from ≤ 12 reps: 60 × (1 + 8/30) = 76.
    expect(run(exercise('bilateral'))).toMatchObject({ completedSets: 2, warmupSets: 1, reps: 23, totalReps: 23, volumeKg: 1417.5, maxWeightKg: 62.5, maxReps: 15, bestE1rmKg: 76 })
    // Paired: volume ×2, reps per arm (totalReps not doubled).
    expect(run(exercise('paired'))).toMatchObject({ reps: 23, totalReps: 23, volumeKg: 2835 })
    // Unilateral: volume ×2 and total reps both sides.
    expect(run(exercise('unilateral'))).toMatchObject({ reps: 23, totalReps: 46, volumeKg: 2835 })
    // Bodyweight: added weight only, no e1RM, no 0 kg weight record.
    expect(run(exercise('bilateral', 'bodyweight'))).toMatchObject({ maxWeightKg: 10, bestE1rmKg: null, volumeKg: 80, maxReps: 15, totalReps: 23 })
  })

  it('series per convention, records over the whole history, and which workout set a record', () => {
    const series = exerciseSeries([
      source('2026-11-20', {}, { maxWeightKg: 65, volumeKg: 1500, bestE1rmKg: 80, maxReps: 8 }),
      source('2026-11-02'),
      source('2026-11-09', {}, { maxWeightKg: 60, volumeKg: 1600, maxReps: 10 }),
      // The same custom exercise after its loading changed: a separate series, never joined.
      source('2026-11-25', { loading: 'paired' }, { maxWeightKg: 30, volumeKg: 1800 }),
    ])
    expect(series.map((entry) => entry.recordKey)).toEqual([recordKey('catalog:chest.barbell-bench-press', 'external', 'bilateral'), recordKey('catalog:chest.barbell-bench-press', 'external', 'paired')])
    const [bilateral, paired] = series
    expect(bilateral!.points.map((point) => point.localStartDate)).toEqual(['2026-11-02', '2026-11-09', '2026-11-20'])
    expect(bilateral!.records).toEqual({ maxWeightKg: 65, maxReps: 10, maxVolumeKg: 1600, bestE1rmKg: 80, maxTotalReps: 24 })
    expect(bilateral!.points.map((point) => point.newRecords)).toEqual([
      { maxWeightKg: false, maxReps: false, volumeKg: false, bestE1rmKg: false },
      { maxWeightKg: false, maxReps: true, volumeKg: true, bestE1rmKg: false },
      { maxWeightKg: true, maxReps: false, volumeKg: false, bestE1rmKg: true },
    ])
    expect(paired!.records.maxWeightKg).toBe(30)
  })

  it('bodyweight without added load and workouts with only warm-ups never show as 0 kg', () => {
    const [series] = exerciseSeries([
      source('2026-11-02', { loadType: 'bodyweight', exerciseKey: 'catalog:chest.push-up' }, { maxWeightKg: null, volumeKg: 0, bestE1rmKg: null, maxReps: 20, totalReps: 50, reps: 50 }),
      source('2026-11-09', { loadType: 'bodyweight', exerciseKey: 'catalog:chest.push-up' }, { completedSets: 0, warmupSets: 2, maxWeightKg: null, volumeKg: 0, bestE1rmKg: null, maxReps: null, totalReps: 0, reps: 0 }),
    ])
    expect(series!.points.map((point) => [point.maxWeightKg, point.volumeKg, point.bestE1rmKg, point.maxReps, point.totalReps])).toEqual([
      [null, null, null, 20, 50],
      [null, null, null, null, null],
    ])
    expect(series!.records).toEqual({ maxWeightKg: null, maxReps: 20, maxVolumeKg: null, bestE1rmKg: null, maxTotalReps: 50 })
  })

  it('weekly exercise trends: gaps for weeks without the exercise, PR markers by week', () => {
    const [series] = exerciseSeries([source('2026-11-02'), source('2026-11-04', {}, { maxWeightKg: 70, volumeKg: 700 }), source('2026-11-20')])
    const weeks = exerciseWeeks(series!, ['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23'], '2026-11-23')
    expect(weeks.map((week) => [week.weekStart, week.workouts, week.maxWeightKg, week.volumeKg, week.totalReps, week.newRecords.maxWeightKg])).toEqual([
      ['2026-11-02', 2, 70, 2140, 48, true],
      ['2026-11-09', 0, null, null, null, false],
      ['2026-11-16', 1, 60, 1440, 24, false],
      ['2026-11-23', 0, null, null, null, false],
    ])
    expect(weeks.at(-1)!.partial).toBe(true)
  })

  it('personalRecords adds the session volume and total-reps records, never 0', () => {
    const records = personalRecords([
      { exerciseKey: 'k', loadType: 'bodyweight', loading: 'bilateral', summary: { maxWeightKg: null, bestE1rmKg: null, maxReps: 12, volumeKg: 0, totalReps: 30 } },
      { exerciseKey: 'k', loadType: 'bodyweight', loading: 'bilateral', summary: { maxWeightKg: 5, bestE1rmKg: null, maxReps: 10, volumeKg: 150, totalReps: 25 } },
    ])
    expect([...records.values()][0]).toMatchObject({ maxWeightKg: 5, maxReps: 12, maxVolumeKg: 150, maxTotalReps: 30, bestE1rmKg: null })
  })
})
