import type { ReactNode } from 'react'
import { vi } from 'vitest'
import { ActiveWorkoutContext, type ActiveWorkoutContextValue } from '@/features/workouts/session/active-workout-context'

/** A stand-in for the active-workout context (FIT-40), for screens that only read it or start a workout. */
export function fakeActiveWorkout(overrides: Partial<ActiveWorkoutContextValue> = {}): ActiveWorkoutContextValue {
  return {
    stored: null,
    workout: null,
    status: 'saved',
    storageFailed: false,
    conflict: null,
    ending: null,
    message: null,
    checking: false,
    start: vi.fn(async () => ({ ok: true }) as const),
    change: vi.fn(),
    finish: vi.fn(),
    discard: vi.fn(),
    resolveConflict: vi.fn(),
    retry: vi.fn(),
    clearEnding: vi.fn(),
    ...overrides,
  }
}

export function WithActiveWorkout({ value, children }: { value: ActiveWorkoutContextValue; children: ReactNode }) {
  return <ActiveWorkoutContext.Provider value={value}>{children}</ActiveWorkoutContext.Provider>
}
