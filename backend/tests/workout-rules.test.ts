import { describe, expect, it } from 'vitest'
import {
  estimatedOneRepMax,
  exerciseKey,
  isExerciseId,
  isValidName,
  isValidNotes,
  isValidRestAdjustSeconds,
  isValidRestSeconds,
  isValidTimeZone,
  isValidWeightKg,
  localDateIn,
  normaliseWorkoutName,
  workoutNameKey,
} from '../src/workouts/rules.js'

describe('workout value rules (FIT-30)', () => {
  it('normalises names and compares them case- and compatibility-insensitively', () => {
    expect(normaliseWorkoutName('  Push   Day ')).toBe('Push Day')
    expect(workoutNameKey('Cable  FLY')).toBe(workoutNameKey('cable fly'))
    // Full-width letters (compatibility forms) compare equal to their ASCII forms.
    expect(workoutNameKey('Ｃａｂｌｅ Fly')).toBe('cable fly')
    expect(workoutNameKey('Push Day')).not.toBe(workoutNameKey('Pull Day'))
  })

  it('accepts 1–60 character names without control characters or lone surrogates', () => {
    expect(isValidName('Chest Day 💪')).toBe(true)
    expect(isValidName('x'.repeat(60))).toBe(true)
    expect(isValidName('x'.repeat(61))).toBe(false)
    expect(isValidName('')).toBe(false)
    expect(isValidName('tab\there')).toBe(false)
    expect(isValidName('line\nbreak')).toBe(false)
    expect(isValidName('\ud800')).toBe(false)
  })

  it('allows line breaks in notes but no other control characters', () => {
    expect(isValidNotes('Keep elbows in.\nSlow negative.')).toBe(true)
    expect(isValidNotes('')).toBe(true)
    expect(isValidNotes('x'.repeat(300))).toBe(true)
    expect(isValidNotes('x'.repeat(301))).toBe(false)
    expect(isValidNotes('bell\u0007')).toBe(false)
    expect(isValidNotes('tab\t')).toBe(false)
  })

  it('accepts weights from 0 to 1000 kg in 0.25 steps only', () => {
    for (const ok of [0, 0.25, 2.5, 61.25, 999.75, 1000]) expect(isValidWeightKg(ok)).toBe(true)
    for (const bad of [-0.25, 0.1, 60.3, 1000.25, Number.NaN, Number.POSITIVE_INFINITY]) expect(isValidWeightKg(bad)).toBe(false)
  })

  it('accepts rest from 0 to 600 s and adjustments from −600 to 1800 s, both in 5 s steps', () => {
    expect([0, 5, 90, 600].every(isValidRestSeconds)).toBe(true)
    expect([-5, 3, 605, 90.5].some(isValidRestSeconds)).toBe(false)
    expect([-600, -15, 0, 15, 1800].every(isValidRestAdjustSeconds)).toBe(true)
    expect([-605, 7, 1805].some(isValidRestAdjustSeconds)).toBe(false)
  })

  it('checks exercise ids by source and builds the history key', () => {
    expect(isExerciseId('catalog', 'chest.barbell-bench-press')).toBe(true)
    expect(isExerciseId('catalog', 'Chest.Bench')).toBe(false)
    expect(isExerciseId('catalog', 'chest..x')).toBe(false)
    expect(isExerciseId('catalog', '665f1c2e9b1d4a0012345678')).toBe(false)
    expect(isExerciseId('custom', '665f1c2e9b1d4a0012345678')).toBe(true)
    expect(isExerciseId('custom', 'chest.barbell-bench-press')).toBe(false)
    expect(isExerciseId('custom', '{"$ne":null}')).toBe(false)
    expect(exerciseKey('custom', '665f1c2e9b1d4a0012345678')).toBe('custom:665f1c2e9b1d4a0012345678')
  })

  it('accepts only IANA time zones the runtime knows', () => {
    expect(isValidTimeZone('Asia/Jerusalem')).toBe(true)
    expect(isValidTimeZone('UTC')).toBe(true)
    expect(isValidTimeZone('Mars/Olympus_Mons')).toBe(false)
    expect(isValidTimeZone('')).toBe(false)
    expect(isValidTimeZone('A'.repeat(65))).toBe(false)
  })

  it('gives the local calendar day of an instant, across midnight and daylight-saving changes', () => {
    // 22:30 UTC on Sunday is already Monday in Jerusalem (UTC+2 in winter).
    expect(localDateIn(new Date('2026-11-29T22:30:00Z'), 'Asia/Jerusalem')).toBe('2026-11-30')
    expect(localDateIn(new Date('2026-11-29T22:30:00Z'), 'UTC')).toBe('2026-11-29')
    expect(localDateIn(new Date('2026-11-30T04:00:00Z'), 'America/Los_Angeles')).toBe('2026-11-29')
    // Europe/Berlin switches to summer time at 01:00 UTC on 29 March 2026.
    expect(localDateIn(new Date('2026-03-28T23:30:00Z'), 'Europe/Berlin')).toBe('2026-03-29')
    expect(localDateIn(new Date('2026-03-29T21:59:00Z'), 'Europe/Berlin')).toBe('2026-03-29')
    expect(localDateIn(new Date('2026-03-29T22:01:00Z'), 'Europe/Berlin')).toBe('2026-03-30')
  })

  it('estimates the one-repetition maximum (Epley) only from 1–12 reps with a positive weight', () => {
    expect(estimatedOneRepMax(100, 1)).toBe(100)
    expect(estimatedOneRepMax(100, 10)).toBe(133.3)
    expect(estimatedOneRepMax(60, 12)).toBe(84)
    expect(estimatedOneRepMax(60, 13)).toBeNull()
    expect(estimatedOneRepMax(60, 0)).toBeNull()
    expect(estimatedOneRepMax(0, 10)).toBeNull()
  })
})
