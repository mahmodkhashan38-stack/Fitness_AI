import { afterEach, describe, expect, it } from 'vitest'
import { hasStoredWorkouts, pruneSyncedWorkouts, readStoredWorkout, removeStoredWorkout, storedWorkoutUserIds, SYNCED_COPY_MAX_AGE_MS, workoutStorageKey, writeStoredWorkout, type StoredWorkout } from '@/features/workouts/session/session-store'

const stored = (userId: string): StoredWorkout => ({
  version: 1,
  userId,
  session: {
    id: 'w1',
    routineId: null,
    routineName: 'Workout',
    status: 'active',
    revision: 2,
    startedAt: '2026-11-28T10:00:00.000Z',
    timeZone: 'UTC',
    localStartDate: '2026-11-28',
    exercises: [],
    createdAt: '2026-11-28T10:00:00.000Z',
    updatedAt: '2026-11-28T10:00:00.000Z',
  },
  dirty: true,
  changeId: 3,
  context: [],
  clockOffsetMs: -120,
  finishing: { finishedAt: '2026-11-28T11:00:00.000Z' },
})

afterEach(() => localStorage.clear())

describe('the workout kept on the device', () => {
  it('round-trips under a key per user and only for that user', () => {
    expect(writeStoredWorkout(stored('u1'))).toBe(true)
    expect(readStoredWorkout('u1')).toEqual(stored('u1'))
    expect(readStoredWorkout('u2')).toBeNull()
    // A copy filed under another user's key is never used.
    localStorage.setItem(workoutStorageKey('u2'), JSON.stringify(stored('u1')))
    expect(readStoredWorkout('u2')).toBeNull()
  })

  it('treats stored values as untrusted: malformed copies are ignored', () => {
    for (const raw of ['not json', '{}', JSON.stringify({ ...stored('u1'), version: 2 }), JSON.stringify({ ...stored('u1'), session: { id: 1 } }), JSON.stringify({ ...stored('u1'), dirty: 'yes' })]) {
      localStorage.setItem(workoutStorageKey('u1'), raw)
      expect(readStoredWorkout('u1'), raw).toBeNull()
    }
  })

  it('lists whose copies are stored; removing one user’s copy leaves the others (FIT-51)', () => {
    expect(storedWorkoutUserIds()).toEqual([])
    expect(hasStoredWorkouts()).toBe(false)
    writeStoredWorkout(stored('u1'))
    writeStoredWorkout(stored('u2'))
    localStorage.setItem('fitness-ai-theme', 'dark')
    expect(storedWorkoutUserIds().sort()).toEqual(['u1', 'u2'])
    expect(hasStoredWorkouts()).toBe(true)
    // u2 signs out: only u2's copy goes; u1's (unsent changes included) stays.
    removeStoredWorkout('u2')
    expect(readStoredWorkout('u1')).toEqual(stored('u1'))
    expect(readStoredWorkout('u2')).toBeNull()
    expect(localStorage.getItem('fitness-ai-theme')).toBe('dark')
  })

  it('removes by age only a copy the server already has in full; never unsent changes', () => {
    const synced = (userId: string, updatedAt: string): StoredWorkout => {
      const base: StoredWorkout = { ...stored(userId), dirty: false }
      delete base.finishing
      return { ...base, session: { ...base.session, updatedAt } }
    }
    const now = Date.parse('2026-11-28T10:00:00.000Z') + SYNCED_COPY_MAX_AGE_MS
    writeStoredWorkout(synced('old', '2026-11-28T10:00:00.000Z'))
    writeStoredWorkout(synced('recent', '2026-12-20T10:00:00.000Z'))
    writeStoredWorkout(stored('unsent'))
    pruneSyncedWorkouts(now)
    expect(readStoredWorkout('old')).toBeNull()
    expect(readStoredWorkout('recent')).not.toBeNull()
    expect(readStoredWorkout('unsent')).not.toBeNull()
    pruneSyncedWorkouts(now + 365 * 24 * 3_600_000)
    expect(readStoredWorkout('unsent')).toEqual(stored('unsent'))
  })
})
