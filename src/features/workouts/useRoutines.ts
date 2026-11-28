import { useCallback, useEffect, useState } from 'react'
import { deleteRoutine, duplicateRoutine, fetchRoutines } from '@/services/api/workout-routines'
import type { RoutineSummary, WorkoutRoutine } from '@/types/workout-routine'

export type RoutinesState =
  | { status: 'loading' }
  | { status: 'error'; error: unknown }
  | { status: 'ready'; routines: RoutineSummary[] }

const summaryOf = (routine: WorkoutRoutine): RoutineSummary => ({
  id: routine.id,
  name: routine.name,
  exerciseCount: routine.exercises.length,
  revision: routine.revision,
  ...(routine.lastPerformedAt ? { lastPerformedAt: routine.lastPerformedAt } : {}),
  updatedAt: routine.updatedAt,
})

/** The signed-in user's routines for the Workouts page (FIT-35): load, delete, duplicate. */
export function useRoutines() {
  const [state, setState] = useState<RoutinesState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    fetchRoutines({ signal: controller.signal }).then(
      (routines) => setState({ status: 'ready', routines }),
      (error: unknown) => {
        if (!controller.signal.aborted) setState({ status: 'error', error })
      },
    )
    return () => controller.abort()
  }, [attempt])

  const reload = useCallback(() => {
    setState({ status: 'loading' })
    setAttempt((value) => value + 1)
  }, [])

  const remove = useCallback(async (id: string) => {
    await deleteRoutine(id)
    setState((current) => (current.status === 'ready' ? { ...current, routines: current.routines.filter((routine) => routine.id !== id) } : current))
  }, [])

  /** Returns the new copy; it is listed first (the most recently changed). */
  const duplicate = useCallback(async (id: string): Promise<WorkoutRoutine> => {
    const copy = await duplicateRoutine(id)
    setState((current) => (current.status === 'ready' ? { ...current, routines: [summaryOf(copy), ...current.routines] } : current))
    return copy
  }, [])

  return { state, reload, remove, duplicate }
}
