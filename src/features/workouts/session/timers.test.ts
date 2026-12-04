import { describe, expect, it } from 'vitest'
import {
  adjustRest,
  clockOffset,
  describeDuration,
  dismissRest,
  formatDuration,
  nextClockOffset,
  pauseRest,
  restView,
  resumeRest,
  setElapsedMs,
  setState,
  startRest,
  workoutElapsedMs,
} from '@/features/workouts/session/timers'

const T = Date.parse('2026-11-28T10:00:00.000Z')
const at = (seconds: number) => new Date(T + seconds * 1000).toISOString()
const now = (seconds: number) => T + seconds * 1000

describe('workout and set timers', () => {
  it('derive everything from timestamps, so a jump of the clock (refresh, sleep) is simply caught up', () => {
    expect(workoutElapsedMs({ startedAt: at(0) }, now(90))).toBe(90_000)
    expect(workoutElapsedMs({ startedAt: at(0) }, now(3 * 3600))).toBe(3 * 3600_000)
    expect(workoutElapsedMs({ startedAt: at(0), finishedAt: at(600) }, now(5000))).toBe(600_000)
    expect(workoutElapsedMs({ startedAt: at(10) }, now(0))).toBe(0)
  })

  it.each([
    [{}, 'idle', null],
    [{ startedAt: at(0) }, 'running', 42_000],
    [{ startedAt: at(0), endedAt: at(30) }, 'done', 30_000],
    // Logged without the timer: done, duration unknown (never 0).
    [{ endedAt: at(30) }, 'done', null],
  ] as const)('set %o is %s', (set, state, elapsed) => {
    expect(setState(set)).toBe(state)
    expect(setElapsedMs(set, now(42))).toBe(elapsed)
  })

  it('measures the clock offset against the middle of the request', () => {
    expect(clockOffset(new Date(10_500).toISOString(), 1_000, 2_000)).toBe(9_000)
    expect(clockOffset('nonsense', 1_000, 2_000)).toBe(0)
  })

  it('keeps the previous offset when the round trip was too long to trust (suspended tab, clock jump)', () => {
    expect(nextClockOffset(300, new Date(10_500).toISOString(), 1_000, 2_000)).toBe(9_000)
    expect(nextClockOffset(300, new Date(10_500).toISOString(), 1_000, 47_000)).toBe(300)
    expect(nextClockOffset(300, new Date(10_500).toISOString(), 2_000, 1_000)).toBe(300)
  })
})

describe('rest countdown', () => {
  const timer = startRest('s1', at(0), 90)

  it('state table: none → counting → paused → counting → expired, and dismissed', () => {
    expect(restView(null, now(0)).state).toBe('none')
    expect(restView(timer, now(30))).toMatchObject({ state: 'counting', remainingMs: 60_000 })
    const paused = pauseRest(timer, now(30))
    // Time passes while paused (or the app is reloaded): the countdown stays.
    expect(restView(paused, now(300))).toMatchObject({ state: 'paused', remainingMs: 60_000 })
    const resumed = resumeRest(paused, now(300))
    expect(resumed.pausedMs).toBe(270_000)
    expect(restView(resumed, now(330))).toMatchObject({ state: 'counting', remainingMs: 30_000 })
    expect(restView(resumed, now(400))).toMatchObject({ state: 'expired', remainingMs: -40_000 })
    const skipped = dismissRest(resumed, now(310))
    expect(restView(skipped, now(1000))).toMatchObject({ state: 'dismissed', remainingMs: 50_000 })
  })

  it('±15 s changes only the countdown, within the API limits; dismissed countdowns don’t change', () => {
    expect(adjustRest(timer, 15).adjustSeconds).toBe(15)
    expect(restView(adjustRest(adjustRest(timer, -15), -15), now(30)).remainingMs).toBe(30_000)
    let big = timer
    for (let n = 0; n < 200; n += 1) big = adjustRest(big, 15)
    expect(big.adjustSeconds).toBe(1800)
    const dismissed = dismissRest(timer, now(5))
    expect(adjustRest(dismissed, 15)).toBe(dismissed)
    expect(pauseRest(dismissed, now(6))).toBe(dismissed)
  })

  it('a paused countdown is dismissed at its pause; pause and resume are idempotent', () => {
    const paused = pauseRest(timer, now(20))
    expect(pauseRest(paused, now(40))).toBe(paused)
    expect(resumeRest(timer, now(40))).toBe(timer)
    expect(dismissRest(paused, now(500)).dismissedAt).toBe(at(20))
  })
})

describe('formatting', () => {
  it.each([
    [0, '0:00'],
    [75_000, '1:15'],
    [3_723_000, '1:02:03'],
    [-12_400, '−0:12'],
    [-400, '0:00'],
  ])('%d ms → %s', (value, text) => expect(formatDuration(value)).toBe(text))

  it('spells durations out for screen readers', () => {
    expect(describeDuration(75_000)).toBe('1 minute 15 seconds')
    expect(describeDuration(3_600_000)).toBe('1 hour')
    expect(describeDuration(0)).toBe('0 seconds')
  })
})
