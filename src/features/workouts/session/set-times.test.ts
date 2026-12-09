import { describe, expect, it } from 'vitest'
import { instantDuring, parseTimeOfDay, setTimesProblem, timeOfDayIn } from '@/features/workouts/session/set-times'
import type { SessionSet, WorkoutSession } from '@/types/workout-session'

const T = Date.parse('2026-11-28T21:30:00.000Z')
const at = (minutes: number) => new Date(T + minutes * 60_000).toISOString()
const ms = (minutes: number) => T + minutes * 60_000

const done = (setId: string, from: number | null, to: number | null, extra: Partial<SessionSet> = {}): SessionSet => ({
  setId,
  type: 'normal',
  reps: 8,
  ...(from === null ? {} : { startedAt: at(from) }),
  ...(to === null ? {} : { endedAt: at(to) }),
  corrected: false,
  ...extra,
})

const session = (sets: SessionSet[], other: SessionSet[] = []): WorkoutSession => ({
  id: 'w1',
  routineId: null,
  routineName: 'Push Day',
  status: 'completed',
  revision: 1,
  startedAt: at(0),
  finishedAt: at(60),
  timeZone: 'Asia/Jerusalem',
  localStartDate: '2026-11-28',
  exercises: [
    { itemId: 'a', source: 'catalog', exerciseId: 'chest.barbell-bench-press', exerciseKey: 'catalog:chest.barbell-bench-press', name: 'Bench', loadType: 'external', loading: 'bilateral', restSeconds: 90, sets },
    { itemId: 'b', source: 'catalog', exerciseId: 'biceps.dumbbell-curl', exerciseKey: 'catalog:biceps.dumbbell-curl', name: 'Curl', loadType: 'external', loading: 'paired', restSeconds: 60, sets: other },
  ],
  createdAt: at(0),
  updatedAt: at(60),
})

describe('times of day in the workout’s zone (FIT-52)', () => {
  it('reads and parses times of day', () => {
    // 21:30 UTC is 23:30 in Jerusalem (UTC+2 in November).
    expect(timeOfDayIn(at(0), 'Asia/Jerusalem')).toBe('23:30:00')
    expect(timeOfDayIn(at(0.25), 'UTC')).toBe('21:30:15')
    expect(parseTimeOfDay('7:05')).toBe(7 * 3600 + 5 * 60)
    expect(parseTimeOfDay('23:59:59')).toBe(86_399)
    for (const bad of ['', '24:00', '12:60', '1230', 'ab:cd', '12:30:61']) expect(parseTimeOfDay(bad), bad).toBeNull()
  })

  it('places a time on the day that puts it inside the workout, also across midnight; an unknown zone falls back to the device’s', () => {
    const window = { from: ms(0), to: ms(60) } // 23:30 → 00:30 in Jerusalem
    expect(instantDuring('23:45', 'Asia/Jerusalem', window.from, window.to)).toBe(ms(15))
    expect(instantDuring('00:10:30', 'Asia/Jerusalem', window.from, window.to)).toBe(ms(40.5))
    // Outside the workout: the start day (the caller reports it).
    expect(instantDuring('12:00', 'Asia/Jerusalem', window.from, window.to)).toBe(Date.parse('2026-11-28T10:00:00.000Z'))
    expect(instantDuring('nope', 'Asia/Jerusalem', window.from, window.to)).toBeNull()
    expect(instantDuring('21:45', 'UTC', window.from, window.to)).toBe(ms(15))
    expect(typeof instantDuring('21:45', 'Not/AZone', window.from, window.to)).toBe('number')
  })

  it('handles a daylight-saving change during the workout', () => {
    // Europe/Berlin leaves summer time on 25 Oct 2026 at 03:00 (→ 02:00). A workout 00:30–02:30 UTC.
    const from = Date.parse('2026-10-24T23:30:00.000Z')
    const to = Date.parse('2026-10-25T01:30:00.000Z')
    expect(timeOfDayIn('2026-10-25T00:30:00.000Z', 'Europe/Berlin')).toBe('02:30:00')
    expect(timeOfDayIn('2026-10-25T01:30:00.000Z', 'Europe/Berlin')).toBe('02:30:00')
    const instant = instantDuring('02:15', 'Europe/Berlin', from, to)!
    expect([Date.parse('2026-10-25T00:15:00.000Z'), Date.parse('2026-10-25T01:15:00.000Z')]).toContain(instant)
  })
})

describe('checking corrected set times (same rules as the server)', () => {
  const window = { from: ms(0), to: ms(60) }
  const s = session([done('a1', 1, 2), done('a2', 4, 5), done('a3', null, 10)], [done('b1', 20, 21), { setId: 'b2', type: 'normal', corrected: false }])

  it('accepts times inside the workout without overlap, timed or untimed', () => {
    expect(setTimesProblem(s, 0, 0, ms(0.5), ms(3), window)).toBeNull()
    expect(setTimesProblem(s, 0, 0, null, ms(3), window)).toBeNull()
    // Touching another set is fine.
    expect(setTimesProblem(s, 0, 0, ms(2), ms(4), window)).toBeNull()
    expect(setTimesProblem(s, 0, 0, ms(0), ms(60), { from: ms(0), to: ms(60) })).toBe('These times overlap another set.')
  })

  it('refuses a missing end, an end before the start, more than 60 minutes and times outside the workout', () => {
    expect(setTimesProblem(s, 0, 0, ms(1), null, window)).toBe('Enter when the set finished.')
    expect(setTimesProblem(s, 0, 0, ms(3), ms(2), window)).toBe('The set can’t finish before it started.')
    expect(setTimesProblem(s, 1, 0, ms(22), ms(83), { from: ms(0), to: ms(120) })).toBe('A set can be at most 60 minutes.')
    expect(setTimesProblem(s, 0, 0, ms(-1), ms(2), window)).toBe('Use a time during the workout.')
    expect(setTimesProblem(s, 0, 0, ms(1), ms(61), window)).toBe('Use a time during the workout.')
    // Outside the workout is reported first, not as a long set or an end before the start.
    expect(setTimesProblem(s, 0, 0, ms(1), ms(-60), window)).toBe('Use a time during the workout.')
    expect(setTimesProblem(s, 1, 0, ms(-30), ms(40), window)).toBe('Use a time during the workout.')
  })

  it('refuses overlaps: timed with timed, an untimed end inside a timed set, a timed set around an untimed end', () => {
    expect(setTimesProblem(s, 0, 0, ms(1), ms(4.5), window)).toBe('These times overlap another set.')
    expect(setTimesProblem(s, 0, 0, null, ms(20.5), window)).toBe('These times overlap another set.')
    expect(setTimesProblem(s, 0, 0, ms(9), ms(11), window)).toBe('These times overlap another set.')
    // An untimed end exactly at a timed set's start or end is not inside it.
    expect(setTimesProblem(s, 0, 2, null, ms(20), window)).toBeNull()
    expect(setTimesProblem(s, 0, 2, null, ms(21), window)).toBeNull()
  })

  it('asks to resume or skip a paused rest that follows the set', () => {
    const paused = { ...s, status: 'active' as const, finishedAt: undefined, restTimer: { afterSetId: 'a2', startedAt: at(5), targetSeconds: 90, adjustSeconds: 0, pausedAt: at(5.5), pausedMs: 0 } }
    expect(setTimesProblem(paused, 0, 1, ms(4), ms(5.2), window)).toBe('Resume or skip the rest after this set first.')
    expect(setTimesProblem({ ...paused, restTimer: { ...paused.restTimer, dismissedAt: at(6) } }, 0, 1, ms(4), ms(5.2), window)).toBeNull()
  })
})
