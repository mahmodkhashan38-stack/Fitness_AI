import { afterEach, describe, expect, it } from 'vitest'
import { clearStoredWorkouts, readStoredWorkout, storedWorkoutUserId, workoutStorageKey, writeStoredWorkout, type StoredWorkout } from '@/features/workouts/session/session-store'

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

  it('finds the one stored workout while the session can’t be checked, and signing out removes all', () => {
    expect(storedWorkoutUserId()).toBeNull()
    writeStoredWorkout(stored('u1'))
    localStorage.setItem('fitness-ai-theme', 'dark')
    expect(storedWorkoutUserId()).toBe('u1')
    writeStoredWorkout(stored('u2'))
    expect(storedWorkoutUserId()).toBeNull()
    clearStoredWorkouts()
    expect(readStoredWorkout('u1')).toBeNull()
    expect(readStoredWorkout('u2')).toBeNull()
    expect(localStorage.getItem('fitness-ai-theme')).toBe('dark')
  })
})
