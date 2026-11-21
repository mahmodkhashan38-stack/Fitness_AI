import { useCallback, useEffect, useRef, useState } from 'react'
import { apiErrorCode } from '@/services/api/auth'
import { addWeightEntry, deleteWeightEntry, fetchWeightHistory, updateWeightEntry } from '@/services/api/weight-entries'
import type { FitnessProfile } from '@/types/fitness-profile'
import type { WeightEntry, WeightEntryInput } from '@/types/weight'
import { sortEntries } from '@/utils/weight'

export type WeightHistoryState =
  | { status: 'loading' }
  | { status: 'error'; error: unknown }
  | { status: 'ready'; entries: WeightEntry[]; total: number }

/**
 * The signed-in user's weight history (FIT-16), loaded once and kept in step with each change.
 * Every change also returns the profile, because the latest entry is the current weight: it is
 * passed to `onProfileChange` so the rest of the page shows it. Mutations throw on failure (the
 * forms map the error); an entry that no longer exists triggers a reload.
 */
export function useWeightHistory(onProfileChange: (profile: FitnessProfile) => void) {
  const [state, setState] = useState<WeightHistoryState>({ status: 'loading' })
  const controller = useRef<AbortController | null>(null)
  const profileChanged = useRef(onProfileChange)
  useEffect(() => {
    profileChanged.current = onProfileChange
  })

  /** Fetches the history; the state changes only when the response arrives (in the promise callbacks). */
  const load = useCallback(() => {
    controller.current?.abort()
    const current = new AbortController()
    controller.current = current
    return fetchWeightHistory({ signal: current.signal }).then(
      (history) => {
        if (!current.signal.aborted) setState({ status: 'ready', ...history })
      },
      (error: unknown) => {
        if (!current.signal.aborted) setState({ status: 'error', error })
      },
    )
  }, [])

  useEffect(() => {
    void load()
    return () => controller.current?.abort()
  }, [load])

  /** Loads again (after an error, or when a weight was saved elsewhere on the page). A loaded list stays visible meanwhile. */
  const reload = useCallback(async () => {
    setState((previous) => (previous.status === 'ready' ? previous : { status: 'loading' }))
    await load()
  }, [load])

  const apply = (update: (entries: WeightEntry[], total: number) => { entries: WeightEntry[]; total: number }) =>
    setState((previous) => (previous.status === 'ready' ? { status: 'ready', ...update(previous.entries, previous.total) } : previous))

  const reloadIfGone = (error: unknown) => {
    if (apiErrorCode(error) === 'WEIGHT_ENTRY_NOT_FOUND') void reload()
  }

  const add = async (input: WeightEntryInput) => {
    const { entry, profile } = await addWeightEntry(input)
    apply((entries, total) => ({ entries: sortEntries([...entries, entry]), total: total + 1 }))
    profileChanged.current(profile)
    return entry
  }

  const update = async (id: string, changes: Partial<WeightEntryInput>) => {
    try {
      const { entry, profile } = await updateWeightEntry(id, changes)
      apply((entries, total) => ({ entries: sortEntries(entries.map((item) => (item.id === id ? entry : item))), total }))
      profileChanged.current(profile)
      return entry
    } catch (error) {
      reloadIfGone(error)
      throw error
    }
  }

  const remove = async (id: string) => {
    try {
      const profile = await deleteWeightEntry(id)
      apply((entries, total) => ({ entries: entries.filter((item) => item.id !== id), total: total - 1 }))
      profileChanged.current(profile)
    } catch (error) {
      reloadIfGone(error)
      throw error
    }
  }

  return { state, reload, add, update, remove }
}

export type WeightHistory = ReturnType<typeof useWeightHistory>
