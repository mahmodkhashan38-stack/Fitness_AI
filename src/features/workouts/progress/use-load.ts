import { useEffect, useState } from 'react'

export type Load<T> = { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'ready'; data: T }

/**
 * Loads `load()` again whenever it changes (pass a useCallback); the returned `retry` loads again.
 * New inputs or a retry show loading until their own answer arrives, and an answer for older inputs
 * is never shown (the request is aborted).
 */
export function useLoad<T>(load: ((signal: AbortSignal) => Promise<T>) | null): [Load<T>, () => void] {
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<{ load: typeof load; attempt: number; value: Load<T> }>({ load: null, attempt: -1, value: { status: 'loading' } })
  useEffect(() => {
    if (!load) return
    const controller = new AbortController()
    load(controller.signal).then(
      (data) => setState({ load, attempt, value: { status: 'ready', data } }),
      (error: unknown) => {
        if (!controller.signal.aborted) setState({ load, attempt, value: { status: 'error', error } })
      },
    )
    return () => controller.abort()
  }, [load, attempt])
  const value: Load<T> = state.load === load && state.attempt === attempt ? state.value : { status: 'loading' }
  return [value, () => setAttempt((current) => current + 1)]
}
