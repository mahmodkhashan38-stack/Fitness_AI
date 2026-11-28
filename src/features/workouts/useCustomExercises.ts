import { useCallback, useEffect, useState } from 'react'
import { fetchCustomExercises } from '@/services/api/custom-exercises'
import type { CustomExercise } from '@/types/custom-exercise'

export type CustomExercisesState =
  | { status: 'loading' }
  | { status: 'error'; error: unknown }
  | { status: 'ready'; exercises: CustomExercise[] }

/** The user's own exercises for the Add Exercise sheet (FIT-37), loaded while `enabled`. */
export function useCustomExercises(enabled: boolean) {
  const [state, setState] = useState<CustomExercisesState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    fetchCustomExercises({ signal: controller.signal }).then(
      (exercises) => setState({ status: 'ready', exercises }),
      (error: unknown) => {
        if (!controller.signal.aborted) setState({ status: 'error', error })
      },
    )
    return () => controller.abort()
  }, [enabled, attempt])

  const reload = useCallback(() => {
    setState({ status: 'loading' })
    setAttempt((value) => value + 1)
  }, [])

  /** A newly created exercise, shown without reloading the list. */
  const add = useCallback((exercise: CustomExercise) => {
    setState((current) =>
      current.status === 'ready' ? { ...current, exercises: [...current.exercises, exercise].sort((a, b) => a.name.localeCompare(b.name, 'en')) } : current,
    )
  }, [])

  return { state, reload, add }
}
