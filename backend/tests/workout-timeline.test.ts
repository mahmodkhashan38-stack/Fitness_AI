import { describe, expect, it } from 'vitest'
import { runningSet, summarizeSession, timelineProblems, type TimelineExercise, type TimelineSession, type TimelineSet } from '../src/workouts/timeline.js'

const START = new Date('2026-11-25T10:00:00Z')
const NOW = new Date('2026-11-25T14:00:00Z')
const min = (minutes: number) => new Date(START.getTime() + minutes * 60_000)
const MS = 60_000

let ids = 0
const set = (from: number | null, to: number | null, overrides: Partial<TimelineSet> = {}): TimelineSet => ({
  setId: `s${(ids += 1)}`,
  type: 'normal',
  weightKg: 60,
  reps: 10,
  startedAt: from === null ? null : min(from),
  endedAt: to === null ? null : min(to),
  ...overrides,
})
const exercise = (sets: TimelineSet[], overrides: Partial<TimelineExercise> = {}): TimelineExercise => ({
  itemId: `e${(ids += 1)}`,
  loadType: 'external',
  loading: 'bilateral',
  sets,
  ...overrides,
})
const active = (exercises: TimelineExercise[], overrides: Partial<TimelineSession> = {}): TimelineSession => ({
  status: 'active',
  startedAt: START,
  exercises,
  ...overrides,
})
const completed = (exercises: TimelineExercise[], finish: number, overrides: Partial<TimelineSession> = {}) =>
  ({ status: 'completed', startedAt: START, finishedAt: min(finish), exercises, ...overrides }) as TimelineSession & { finishedAt: Date }

describe('timelineProblems (FIT-30)', () => {
  it('accepts a normal workout: timed sets in order, a running set last, a rest countdown', () => {
    const bench = exercise([set(2, 3), set(5, 6), set(8, null)])
    const done = bench.sets[1]!
    expect(timelineProblems(active([bench], { restTimer: { afterSetId: done.setId, startedAt: done.endedAt!, pausedAt: min(6.5) } }), NOW)).toEqual([])
  })

  it('allows only one running set', () => {
    const problems = timelineProblems(active([exercise([set(1, null)]), exercise([set(2, null)])]), NOW)
    expect(problems.some((problem) => problem.includes('another set is already running'))).toBe(true)
  })

  it('rejects overlapping sets, also across exercises', () => {
    expect(timelineProblems(active([exercise([set(1, 4), set(3, 5)])]), NOW).join()).toMatch(/overlaps another set/)
    expect(timelineProblems(active([exercise([set(1, 4)]), exercise([set(2, 3)])]), NOW).join()).toMatch(/overlaps another set/)
    // A set may start the moment the previous one ended.
    expect(timelineProblems(active([exercise([set(1, 4), set(4, 5)])]), NOW)).toEqual([])
  })

  it('rejects a set started before another running set ended (the running set must be the latest)', () => {
    expect(timelineProblems(active([exercise([set(5, null), set(6, 7)])]), NOW).join()).toMatch(/overlaps/)
  })

  it('rejects an untimed set logged inside a timed set, but accepts one logged at its edge', () => {
    expect(timelineProblems(active([exercise([set(1, 4), set(null, 2)])]), NOW).join()).toMatch(/overlaps/)
    expect(timelineProblems(active([exercise([set(1, 4), set(null, 4), set(null, 4)])]), NOW)).toEqual([])
    expect(timelineProblems(active([exercise([set(null, 1), set(1, 4)])]), NOW)).toEqual([])
  })

  it('rejects ends before starts, sets over 60 minutes and missing reps on done sets', () => {
    expect(timelineProblems(active([exercise([set(5, 4)])]), NOW).join()).toMatch(/before the set started/)
    expect(timelineProblems(active([exercise([set(1, 62)])]), NOW).join()).toMatch(/longer than 60 minutes/)
    expect(timelineProblems(active([exercise([set(1, 61)])]), NOW)).toEqual([])
    expect(timelineProblems(active([exercise([set(1, 2, { reps: null })])]), NOW).join()).toMatch(/reps: is required/)
  })

  it('keeps every timestamp inside the workout, tolerating 2 minutes of clock skew', () => {
    expect(timelineProblems(active([exercise([set(-1, 1)])]), NOW).join()).toMatch(/startedAt: is outside the workout/)
    const nearNow = (START.getTime() - NOW.getTime()) / -MS // minutes from START to NOW
    expect(timelineProblems(active([exercise([set(nearNow, nearNow + 1.9)])]), NOW)).toEqual([])
    expect(timelineProblems(active([exercise([set(nearNow, nearNow + 2.1)])]), NOW).join()).toMatch(/endedAt: is outside the workout/)
    expect(timelineProblems(active([], { startedAt: new Date(NOW.getTime() + 3 * MS) }), NOW).join()).toMatch(/startedAt: is in the future/)
  })

  it('checks the finish: required when completed, after the last set, at most 12 hours, no running set', () => {
    expect(timelineProblems({ ...active([]), status: 'completed' }, NOW).join()).toMatch(/finishedAt: is required/)
    expect(timelineProblems(active([], { finishedAt: min(1) }), NOW).join()).toMatch(/finishedAt: must be empty/)
    expect(timelineProblems(completed([exercise([set(1, 10)])], 5), NOW).join()).toMatch(/after the workout finished/)
    expect(timelineProblems(completed([exercise([set(1, null)])], 5), NOW).join()).toMatch(/can't have a running set/)
    const longAgo = new Date(NOW.getTime() - 13 * 60 * MS)
    expect(
      timelineProblems({ status: 'completed', startedAt: longAgo, finishedAt: new Date(longAgo.getTime() + 12 * 60 * MS + 1), exercises: [] }, NOW).join(),
    ).toMatch(/longer than 12 hours/)
  })

  it('ties the rest countdown to a done set and its end', () => {
    const done = set(1, 2)
    const bench = exercise([done, set(3, null)])
    expect(timelineProblems(active([bench], { restTimer: { afterSetId: 'missing', startedAt: min(2) } }), NOW).join()).toMatch(/must be a completed set/)
    expect(timelineProblems(active([bench], { restTimer: { afterSetId: done.setId, startedAt: min(2.5) } }), NOW).join()).toMatch(/must be the end of that set/)
    expect(
      timelineProblems(active([bench], { restTimer: { afterSetId: done.setId, startedAt: min(2), dismissedAt: min(1) } }), NOW).join(),
    ).toMatch(/dismissedAt: is outside the rest period/)
  })

  it('finds the running set', () => {
    expect(runningSet(active([exercise([set(1, 2)]), exercise([set(3, 4), set(5, null)])]))).toEqual({ exercise: 1, set: 1 })
    expect(runningSet(active([exercise([set(1, 2)])]))).toBeNull()
  })
})

describe('summarizeSession: time split (FIT-30)', () => {
  it('splits the workout into active set time, rest and transition without overlap', () => {
    // Bench: sets 2–3, 5–6. Row: sets 9–10, 12–13. Finish at 15.
    const bench = exercise([set(2, 3), set(5, 6)])
    const row = exercise([set(9, 10), set(12, 13)])
    const { session, exercises } = summarizeSession(completed([bench, row], 15))
    expect(session).toMatchObject({ durationMs: 15 * MS, activeSetMs: 4 * MS, restMs: 4 * MS, transitionMs: 7 * MS, unattributedMs: 0 })
    // Transition: 0–2 (before the first set), 6–9 (between exercises), 13–15 (after the last set).
    expect(exercises[0]).toMatchObject({ activeSetMs: 2 * MS, restMs: 2 * MS })
    expect(exercises[1]).toMatchObject({ activeSetMs: 2 * MS, restMs: 2 * MS })
  })

  it('treats the time before an untimed set as unknown, never as set time, rest or transition', () => {
    // Timed 1–2, untimed logged at 6 (duration unknown), timed 8–9, finish 10.
    const bench = exercise([set(1, 2), set(null, 6), set(8, 9)])
    const { session, exercises } = summarizeSession(completed([bench], 10))
    expect(session).toMatchObject({ activeSetMs: 2 * MS, unattributedMs: 4 * MS, restMs: 2 * MS, transitionMs: 2 * MS, untimedSets: 1 })
    expect(exercises[0]!.untimedSets).toBe(1)
    expect(session.activeSetMs + session.restMs + session.transitionMs + session.unattributedMs).toBe(session.durationMs)
  })

  it('counts interleaved exercises (A, B, A) as transitions, not rest', () => {
    const a = exercise([set(1, 2), set(5, 6)])
    const b = exercise([set(3, 4)])
    const { session } = summarizeSession(completed([a, b], 7))
    expect(session.restMs).toBe(0)
    expect(session.transitionMs).toBe(7 * MS - 3 * MS)
  })

  it('ignores sets that were not done', () => {
    const { session } = summarizeSession(completed([exercise([set(1, 2), set(null, null, { reps: null, weightKg: null })])], 3))
    expect(session).toMatchObject({ completedSets: 1, activeSetMs: MS })
  })

  it('always adds up exactly, for many random valid timelines', () => {
    let seed = 42
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    for (let run = 0; run < 300; run += 1) {
      const exercises = Array.from({ length: 1 + Math.floor(random() * 4) }, () => exercise([]))
      let cursor = random() * 5
      const count = Math.floor(random() * 12)
      for (let i = 0; i < count; i += 1) {
        const target = exercises[Math.floor(random() * exercises.length)]!
        const length = random() * 3
        const timed = random() > 0.2
        target.sets.push(set(timed ? cursor : null, cursor + length))
        cursor += length + random() * 4
      }
      const session = completed(exercises, cursor + random() * 3)
      expect(timelineProblems(session, NOW)).toEqual([])
      const { session: summary } = summarizeSession(session)
      for (const value of [summary.activeSetMs, summary.restMs, summary.transitionMs, summary.unattributedMs]) expect(value).toBeGreaterThanOrEqual(0)
      expect(Math.abs(summary.activeSetMs + summary.restMs + summary.transitionMs + summary.unattributedMs - summary.durationMs)).toBeLessThan(1e-6)
    }
  })
})

describe('summarizeSession: performance figures (FIT-30)', () => {
  it('counts working sets only for reps, volume, records and the 1RM estimate', () => {
    const bench = exercise([
      set(1, 2, { type: 'warmup', weightKg: 100, reps: 10 }),
      set(3, 4, { weightKg: 60, reps: 10 }),
      set(5, 6, { weightKg: 70, reps: 6 }),
    ])
    const { session, exercises } = summarizeSession(completed([bench], 7))
    expect(exercises[0]).toMatchObject({ completedSets: 2, warmupSets: 1, reps: 16, volumeKg: 1020, maxWeightKg: 70, maxReps: 10, bestE1rmKg: 84 })
    expect(session).toMatchObject({ completedSets: 2, warmupSets: 1, totalReps: 16, volumeKg: 1020 })
  })

  it('handles bodyweight exercises separately: reps, added weight only, no 1RM estimate', () => {
    const pushUps = exercise([set(1, 2, { weightKg: null, reps: 20 }), set(3, 4, { weightKg: null, reps: 18 })], { loadType: 'bodyweight' })
    const dips = exercise([set(6, 7, { weightKg: 10, reps: 8 })], { loadType: 'bodyweight' })
    const { exercises } = summarizeSession(completed([pushUps, dips], 8))
    expect(exercises[0]).toMatchObject({ reps: 38, volumeKg: 0, maxWeightKg: null, maxReps: 20, bestE1rmKg: null })
    expect(exercises[1]).toMatchObject({ reps: 8, volumeKg: 80, maxWeightKg: 10, bestE1rmKg: null })
  })

  it('does not count a weight lifted for zero reps as the heaviest weight', () => {
    const { exercises } = summarizeSession(completed([exercise([set(1, 2, { weightKg: 120, reps: 0 }), set(3, 4, { weightKg: 100, reps: 3 })])], 5))
    expect(exercises[0]).toMatchObject({ maxWeightKg: 100, volumeKg: 300, bestE1rmKg: 110 })
  })

  it('never turns a longer set into better performance (duration is not part of any record)', () => {
    const quick = summarizeSession(completed([exercise([set(1, 1.5, { weightKg: 80, reps: 5 })])], 3)).exercises[0]!
    const slow = summarizeSession(completed([exercise([set(1, 2.5, { weightKg: 80, reps: 5 })])], 3)).exercises[0]!
    expect({ ...quick, activeSetMs: 0 }).toEqual({ ...slow, activeSetMs: 0 })
  })
})
