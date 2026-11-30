import type { StoredWorkout } from '@/features/workouts/session/session-store'
import type { SyncSnapshot, WorkoutSync } from '@/features/workouts/session/workout-sync'
import { createStrictContext } from '@/utils/create-strict-context'

export type StartResult = { ok: true } | { ok: false; reason: 'active-exists' | 'offline' | 'unavailable' | 'error'; message: string }

export interface ActiveWorkoutContextValue extends SyncSnapshot {
  /** The workout being done, or null. Includes one that is still finishing (sending its completion). */
  workout: StoredWorkout | null
  /** True until the stored copy and the server's active workout have been compared once. */
  checking: boolean
  start: (routineId: string | null) => Promise<StartResult>
  change: WorkoutSync['change']
  finish: WorkoutSync['finish']
  discard: WorkoutSync['discard']
  resolveConflict: WorkoutSync['resolveConflict']
  retry: () => void
  clearEnding: () => void
}

const [ActiveWorkoutContext, useActiveWorkout] = createStrictContext<ActiveWorkoutContextValue>('ActiveWorkout')

/** The active workout and its actions (see ActiveWorkoutProvider). */
export { ActiveWorkoutContext, useActiveWorkout }

