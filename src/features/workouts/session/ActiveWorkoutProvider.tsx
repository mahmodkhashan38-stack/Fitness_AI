import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { APP_LOCALE } from '@/constants/locale'
import { useAuth } from '@/hooks/useAuth'
import { apiErrorCode } from '@/services/api/auth'
import { isApiError } from '@/services/api/errors'
import { fetchActiveSession, fetchExerciseContext, fetchSession, sessionConflict, startSession } from '@/services/api/workout-sessions'
import { parseStoredWorkout, readStoredWorkout, workoutStorageKey, type StoredWorkout } from '@/features/workouts/session/session-store'
import { nextClockOffset } from '@/features/workouts/session/timers'
import SignOutWorkoutDialog from '@/features/workouts/session/SignOutWorkoutDialog'
import { confirmOwnerWithServer, WorkoutSync } from '@/features/workouts/session/workout-sync'
import type { SessionResponse, WorkoutSession } from '@/types/workout-session'
import { ActiveWorkoutContext, type ActiveWorkoutContextValue, type StartResult } from '@/features/workouts/session/active-workout-context'
import { registerSignOutGuard } from '@/utils/sign-out-guard'

const browserTimeZone = () => {
  try {
    return new Intl.DateTimeFormat(APP_LOCALE).resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/** A random start key (16–64 of `[A-Za-z0-9_-]`), one per "Start Workout" press. */
const newStartKey = () => crypto.randomUUID().replaceAll('-', '')

function fromResponse(userId: string, response: SessionResponse, sentAt: number, previous?: StoredWorkout | null): StoredWorkout {
  return {
    version: 1,
    userId,
    session: response.session,
    dirty: false,
    changeId: (previous?.changeId ?? 0) + 1,
    context: response.context,
    clockOffsetMs: nextClockOffset(previous?.clockOffsetMs ?? 0, response.serverNow, sentAt, Date.now()),
    ...(previous?.session.id === response.session.id && previous.focus ? { focus: previous.focus } : {}),
  }
}

/**
 * The active workout for the signed-in app (FIT-40): the device's copy, its sync with the server
 * (WorkoutSync) and the actions of the workout screen. On mount it compares the stored copy with
 * the server's active workout once, so a workout started, changed, finished or discarded on
 * another device shows correctly here.
 */
function ActiveWorkoutProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth()
  const userId = user?.id ?? null
  return userId ? (
    <UserWorkoutProvider key={userId} userId={userId}>
      {children}
    </UserWorkoutProvider>
  ) : (
    <>{children}</>
  )
}

/** The workout of one user; also used directly while the session can't be verified (OfflineWorkout). */
export function UserWorkoutProvider({ userId, children }: { userId: string; children: ReactNode }) {
  // FIT-51: a 401 (expired or ended session) makes the app check who is signed in; the copy stays.
  const { refresh } = useAuth()
  const [sync] = useState(() => new WorkoutSync(readStoredWorkout(userId)))
  useEffect(() => sync.setOnSessionLost(refresh), [sync, refresh])
  const snapshot = useSyncExternalStore(sync.subscribe, sync.getSnapshot, sync.getSnapshot)
  const [checking, setChecking] = useState(true)
  const contextRequests = useRef(new Set<string>())

  useEffect(() => {
    sync.start()
    return () => sync.dispose()
  }, [sync])

  // Signing out removes the device copy: with unsent changes, ask first (save, discard or stay).
  const [signOutRequest, setSignOutRequest] = useState<((proceed: boolean) => void) | null>(null)
  useEffect(() => {
    const ask = () =>
      new Promise<boolean>((resolve) => {
        const decide = (proceed: boolean) => {
          setSignOutRequest(null)
          resolve(proceed)
        }
        setSignOutRequest(() => decide)
      })
    return registerSignOutGuard(() => (sync.hasUnsavedWork() ? ask() : Promise.resolve(true)))
  }, [sync])

  // Once: reconcile the device's copy with the server's active workout.
  useEffect(() => {
    const controller = new AbortController()
    const sentAt = Date.now()
    fetchActiveSession({ signal: controller.signal })
      .then(async (active) => {
        const current = sync.getSnapshot().stored
        if (active) {
          // Unsent local changes win until the server refuses them (then the user chooses).
          if (current && current.session.id === active.session.id && (current.dirty || current.finishing || current.discarding)) return
          // FIT-51: never file another account's workout under this user (the cookie is shared by every
          // tab): a different workout replaces this copy only once the server confirms the same user.
          if (current && current.session.id !== active.session.id && (await confirmOwnerWithServer(userId)) !== 'same') {
            refresh()
            return
          }
          if (controller.signal.aborted) return
          sync.load(fromResponse(userId, active, sentAt, current))
          return
        }
        if (!current || current.finishing || current.discarding) return
        // The stored workout is no longer active on the server: finished or discarded elsewhere.
        try {
          const elsewhere = await fetchSession(current.session.id, { signal: controller.signal })
          // Said once, without sending anything: the server already has the final state.
          if (elsewhere.session.status === 'completed') sync.endedElsewhere({ kind: 'completed-elsewhere', session: elsewhere.session })
        } catch (error) {
          // Removed only once the server confirms it answered for this user (FIT-51).
          if (apiErrorCode(error) === 'SESSION_NOT_FOUND') await sync.endedElsewhere({ kind: 'discarded-elsewhere' })
        }
      })
      .catch(() => {
        // Offline or unavailable: the device's copy is used and synced later.
      })
      .finally(() => {
        if (!controller.signal.aborted) setChecking(false)
      })
    return () => controller.abort()
  }, [sync, userId, refresh])

  // Sync triggers: back online, back in the foreground, going to the background, another tab.
  useEffect(() => {
    const onOnline = () => sync.retryNow()
    const onVisibility = () => (document.visibilityState === 'hidden' ? sync.flushOnHide() : sync.retryNow())
    const onPageHide = () => sync.flushOnHide()
    const onStorage = (event: StorageEvent) => {
      if (event.key === workoutStorageKey(userId)) sync.adoptExternal(parseStoredWorkout(event.newValue, userId))
    }
    window.addEventListener('online', onOnline)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener('online', onOnline)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('storage', onStorage)
    }
  }, [sync, userId])

  // Previous performance and records for exercises added during the workout.
  const stored = snapshot.stored
  useEffect(() => {
    if (!stored) return
    const known = new Set(stored.context.map((entry) => entry.exerciseKey))
    const missing = [...new Set(stored.session.exercises.map((exercise) => exercise.exerciseKey))].filter((key) => !known.has(key) && !contextRequests.current.has(key))
    if (missing.length === 0) return
    for (const key of missing) contextRequests.current.add(key)
    fetchExerciseContext(missing)
      .then((entries) => {
        const latest = sync.getSnapshot().stored
        if (latest) sync.setContext([...latest.context.filter((entry) => !missing.includes(entry.exerciseKey)), ...entries])
      })
      .catch(() => {
        // Offline: try again later.
        for (const key of missing) contextRequests.current.delete(key)
      })
  }, [stored, sync])

  const start = useCallback(
    async (routineId: string | null): Promise<StartResult> => {
      const current = sync.getSnapshot().stored
      if (current?.discarding) return { ok: false, reason: 'offline', message: 'The discarded workout is still being removed. Try again once you’re online.' }
      if (current) return { ok: false, reason: 'active-exists', message: 'Finish or discard the workout in progress first.' }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return { ok: false, reason: 'offline', message: 'Starting a workout needs a connection. Once it has started, it keeps working offline.' }
      }
      const sentAt = Date.now()
      const request = { routineId, startKey: newStartKey(), clientStartedAt: new Date(sentAt).toISOString(), timeZone: browserTimeZone() }
      // The same start key is retried once after a dropped answer: the server returns the same workout.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const response = await startSession(request)
          sync.load(fromResponse(userId, response, sentAt))
          return { ok: true }
        } catch (error) {
          const conflict = sessionConflict(error)
          if (conflict?.code === 'ACTIVE_SESSION_EXISTS') {
            // Started on another device: show that one here.
            const active = await fetchActiveSession().catch(() => null)
            if (active) sync.load(fromResponse(userId, active, sentAt))
            return { ok: false, reason: 'active-exists', message: 'You already have a workout in progress.' }
          }
          const network = isApiError(error) && (error.kind === 'network' || error.kind === 'timeout')
          if (network && attempt === 0) continue
          if (isApiError(error) && error.kind === 'http' && error.status === 409) {
            return { ok: false, reason: 'unavailable', message: 'Some exercises in this routine are no longer available. Replace them in the routine, then start it.' }
          }
          if (isApiError(error) && error.kind === 'http' && error.status === 404) return { ok: false, reason: 'error', message: 'This routine no longer exists.' }
          return { ok: false, reason: network ? 'offline' : 'error', message: network ? 'Couldn’t reach the server. Check your connection and try again.' : 'Couldn’t start the workout. Please try again.' }
        }
      }
      return { ok: false, reason: 'error', message: 'Couldn’t start the workout. Please try again.' }
    },
    [sync, userId],
  )

  const value = useMemo<ActiveWorkoutContextValue>(
    () => ({
      ...snapshot,
      workout: snapshot.stored,
      checking,
      start,
      change: (update, options) => sync.change(update, options),
      finish: (session: WorkoutSession, finishedAt: string) => sync.finish(session, finishedAt),
      discard: () => sync.discard(),
      resolveConflict: (keep) => sync.resolveConflict(keep),
      retry: () => sync.retryNow(),
      clearEnding: () => sync.clearEnding(),
    }),
    [snapshot, checking, start, sync],
  )
  return (
    <ActiveWorkoutContext.Provider value={value}>
      {children}
      <SignOutWorkoutDialog
        open={signOutRequest !== null}
        routineName={snapshot.stored?.session.routineName ?? 'Your workout'}
        finishing={snapshot.stored?.finishing !== undefined}
        onSave={() => sync.syncNow()}
        onDecide={(proceed) => signOutRequest?.(proceed)}
      />
    </ActiveWorkoutContext.Provider>
  )
}

export default ActiveWorkoutProvider
