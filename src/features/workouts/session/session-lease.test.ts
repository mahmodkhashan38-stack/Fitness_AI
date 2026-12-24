import { afterEach, describe, expect, it } from 'vitest'
import { writeStoredWorkout, type StoredWorkout } from '@/features/workouts/session/session-store'
import {
  CLOCK_SKEW_MS,
  forgetVerifiedSession,
  LEASE_STORAGE_KEY,
  OFFLINE_ACCESS_MAX_MS,
  offlineWorkoutAccess,
  readVerifiedSession,
  recordVerifiedSession,
} from '@/features/workouts/session/session-lease'

const HOUR = 3_600_000
const NOW = Date.parse('2026-12-24T12:00:00.000Z')

const stored = (userId: string): StoredWorkout => ({
  version: 1,
  userId,
  session: {
    id: `w-${userId}`,
    routineId: null,
    routineName: 'Push Day',
    status: 'active',
    revision: 2,
    startedAt: '2026-12-24T10:00:00.000Z',
    timeZone: 'UTC',
    localStartDate: '2026-12-24',
    exercises: [],
    createdAt: '2026-12-24T10:00:00.000Z',
    updatedAt: '2026-12-24T10:00:00.000Z',
  },
  dirty: true,
  changeId: 3,
  context: [],
  clockOffsetMs: 0,
})

afterEach(() => localStorage.clear())

describe('the verified session kept on this device (FIT-51)', () => {
  it('records who the server confirmed, when, and when the session ends; nothing secret', () => {
    recordVerifiedSession('u1', '2027-01-07T12:00:00.000Z', NOW)
    expect(readVerifiedSession()).toEqual({ userId: 'u1', verifiedAt: NOW, expiresAt: Date.parse('2027-01-07T12:00:00.000Z') })
    expect(localStorage.getItem(LEASE_STORAGE_KEY)).not.toMatch(/token|cookie|password|email/i)
    // An older API without the expiry: kept, with the time limit alone.
    recordVerifiedSession('u2', null, NOW)
    expect(readVerifiedSession()).toEqual({ userId: 'u2', verifiedAt: NOW, expiresAt: null })
    forgetVerifiedSession()
    expect(readVerifiedSession()).toBeNull()
  })

  it('treats the stored value as untrusted', () => {
    for (const raw of ['not json', '{}', JSON.stringify({ userId: 'u1', verifiedAt: 'now', expiresAt: null }), JSON.stringify({ userId: '', verifiedAt: NOW, expiresAt: null })]) {
      localStorage.setItem(LEASE_STORAGE_KEY, raw)
      expect(readVerifiedSession(), raw).toBeNull()
    }
    recordVerifiedSession('u1', 'not a date', NOW)
    expect(readVerifiedSession()?.expiresAt).toBeNull()
  })
})

describe('who may continue a stored workout while the session can’t be checked (FIT-51)', () => {
  it('none: no workout is stored on this device', () => {
    recordVerifiedSession('u1', '2027-01-07T12:00:00.000Z', NOW)
    expect(offlineWorkoutAccess(NOW)).toEqual({ kind: 'none' })
  })

  it('allowed: the user the server last confirmed, within the time limit and before the session ends', () => {
    writeStoredWorkout(stored('u1'))
    recordVerifiedSession('u1', '2027-01-07T12:00:00.000Z', NOW)
    expect(offlineWorkoutAccess(NOW + 2 * HOUR)).toEqual({ kind: 'allowed', userId: 'u1' })
    expect(offlineWorkoutAccess(NOW + OFFLINE_ACCESS_MAX_MS - 1)).toEqual({ kind: 'allowed', userId: 'u1' })
  })

  it('locked, nothing lost: the session has expired (offline the server can’t be asked)', () => {
    writeStoredWorkout(stored('u1'))
    recordVerifiedSession('u1', new Date(NOW + HOUR).toISOString(), NOW)
    expect(offlineWorkoutAccess(NOW + HOUR - CLOCK_SKEW_MS - 1)).toEqual({ kind: 'allowed', userId: 'u1' })
    // Close to the end (device clocks drift) and after it: locked.
    expect(offlineWorkoutAccess(NOW + HOUR - CLOCK_SKEW_MS)).toEqual({ kind: 'locked' })
    expect(offlineWorkoutAccess(NOW + 2 * HOUR)).toEqual({ kind: 'locked' })
    expect(localStorage.getItem('fitness-ai:workout:v1:u1')).not.toBeNull()
  })

  it('locked: too long since the server last confirmed the user (a session can be ended elsewhere)', () => {
    writeStoredWorkout(stored('u1'))
    recordVerifiedSession('u1', '2027-01-07T12:00:00.000Z', NOW)
    expect(offlineWorkoutAccess(NOW + OFFLINE_ACCESS_MAX_MS)).toEqual({ kind: 'locked' })
  })

  it('locked: the device clock is behind the last confirmation (moved back)', () => {
    writeStoredWorkout(stored('u1'))
    recordVerifiedSession('u1', '2027-01-07T12:00:00.000Z', NOW)
    expect(offlineWorkoutAccess(NOW - CLOCK_SKEW_MS - 1)).toEqual({ kind: 'locked' })
  })

  it('locked: signed out or never confirmed (an expired session online, a sign-out elsewhere)', () => {
    writeStoredWorkout(stored('u1'))
    expect(offlineWorkoutAccess(NOW)).toEqual({ kind: 'locked' })
    recordVerifiedSession('u1', '2027-01-07T12:00:00.000Z', NOW)
    forgetVerifiedSession()
    expect(offlineWorkoutAccess(NOW)).toEqual({ kind: 'locked' })
  })

  it('a different user: never another account’s workout, even when it is the only one stored', () => {
    writeStoredWorkout(stored('u1'))
    recordVerifiedSession('u2', '2027-01-07T12:00:00.000Z', NOW)
    expect(offlineWorkoutAccess(NOW)).toEqual({ kind: 'locked' })
    writeStoredWorkout(stored('u2'))
    expect(offlineWorkoutAccess(NOW)).toEqual({ kind: 'allowed', userId: 'u2' })
  })
})
