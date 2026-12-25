import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { MANUAL_RETRY_MIN_INTERVAL_MS, RESUME_CHECK_MIN_INTERVAL_MS, SLOW_THRESHOLD_MS, STALE_CHECK_MS } from '@/constants/auth'
import { forgetVerifiedSession, LEASE_STORAGE_KEY, readVerifiedSession, recordVerifiedSession } from '@/features/workouts/session/session-lease'
import { pruneSyncedWorkouts, removeStoredWorkout } from '@/features/workouts/session/session-store'
import { AuthContext, type AuthContextValue, type SessionUnavailability } from '@/hooks/useAuth'
import * as accountSecurityApi from '@/services/api/account-security'
import * as authApi from '@/services/api/auth'
import { isApiError } from '@/services/api/errors'
import * as fitnessProfileApi from '@/services/api/fitness-profile'
import * as profileImagesApi from '@/services/api/profile-images'
import type { AuthStatus, AuthUser } from '@/types/auth'
import { confirmSignOut, SignOutCancelledError } from '@/utils/sign-out-guard'


interface AuthState {
  status: AuthStatus
  /**
   * The last user the server confirmed. Kept while the session can't be verified
   * (`unavailable`) so nothing is lost, but only exposed while `authenticated`.
   */
  user: AuthUser | null
  unavailable?: SessionUnavailability
  /** Signed out because this tab just deleted the account (the login page confirms it). */
  accountDeleted?: boolean
}

/**
 * Owns the session state. On start (and on refresh) it asks the server who is signed in
 * (GET /api/auth/me), so a session survives page reloads without storing anything in the
 * browser besides the HttpOnly cookie.
 *
 * When the session can't be verified (offline, Render cold start, outage, HTTP 429 or the
 * Worker's 503 UPSTREAM_UNAVAILABLE) the status is `unavailable`: neither signed in nor signed
 * out. Protected pages are not shown and no user is exposed (a failed check never grants
 * access), but the user isn't logged out or sent to the login page either.
 *
 * Recovery, without polling more than needed:
 * - automatic re-checks with bounded exponential back-off, never before the server's
 *   Retry-After, and none while the app is in the background;
 * - an immediate re-check when the app returns to the foreground (visibilitychange, pageshow,
 *   focus) or the browser reports a connection (online), also not before Retry-After. A check
 *   still hanging after a resume (iOS suspends background requests) is restarted;
 * - a manual "Try again" (`retry`) that is always available, except during the API's own
 *   rate limit (429), and never runs two checks at once.
 */
/**
 * Signing out (or deleting the account) removes this user's workout copy from the device (FIT-40) and
 * the confirmation that they are signed in. Another user's copy on the same browser stays (FIT-51):
 * only its own user may discard it.
 */
function signedOut(userId: string | null) {
  if (userId) removeStoredWorkout(userId)
  forgetVerifiedSession()
}

function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: 'loading', user: null })
  const [slow, setSlow] = useState(false)
  const [checking, setChecking] = useState(true)
  const [checkId, setCheckId] = useState(0)
  const attempts = useRef(0)
  /** Earliest time (ms) the server allows the next automatic check (Retry-After); 0 when unconstrained. */
  const notBefore = useRef(0)
  /** When the running check started (ms), or null when none is in flight. */
  const inFlightSince = useRef<number | null>(null)
  /** When the last check started (ms). */
  const lastCheckAt = useRef(0)
  /** When the current outage started (ms); 0 while the server answers. */
  const outageSince = useRef(0)
  const manualTimer = useRef<number | undefined>(undefined)
  const statusRef = useRef<AuthStatus>('loading')
  const reasonRef = useRef<SessionUnavailability['reason'] | null>(null)
  useEffect(() => {
    statusRef.current = state.status
    reasonRef.current = state.unavailable?.reason ?? null
  }, [state.status, state.unavailable])

  const refresh = useCallback(() => {
    setChecking(true)
    setCheckId((id) => id + 1)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const slowTimer = window.setTimeout(() => setSlow(true), SLOW_THRESHOLD_MS)
    let retryTimer: number | undefined
    const startedAt = Date.now()
    inFlightSince.current = startedAt
    lastCheckAt.current = startedAt

    authApi
      .fetchCurrentSession({ signal: controller.signal })
      .then((session) => {
        attempts.current = 0
        notBefore.current = 0
        outageSince.current = 0
        // FIT-51: who the server just confirmed (or that nobody is), for the offline workout access.
        // A 401 ends only that confirmation: a workout kept on this device stays for its user.
        if (session) recordVerifiedSession(session.user.id, session.sessionExpiresAt)
        else forgetVerifiedSession()
        setState(session ? { status: 'authenticated', user: session.user } : { status: 'unauthenticated', user: null })
      })
      .catch((error: unknown) => {
        if (isApiError(error) && error.kind === 'aborted') return
        if (authApi.isTemporaryAuthFailure(error)) {
          const retryAfter = isApiError(error) ? error.retryAfterSeconds : undefined
          const delay = authApi.sessionRetryDelayMs(attempts.current, retryAfter)
          attempts.current += 1
          const now = Date.now()
          // Only the server's Retry-After (bounded like the delay) blocks earlier retries.
          notBefore.current = retryAfter !== undefined && retryAfter > 0 ? now + Math.min(delay, retryAfter * 1000) : 0
          if (!outageSince.current) outageSince.current = startedAt
          const unavailable: SessionUnavailability = {
            reason: authApi.sessionFailureReason(error),
            notBefore: notBefore.current || null,
            nextCheckAt: now + delay,
            since: outageSince.current,
          }
          setState((current) => ({ status: 'unavailable', user: current.user, unavailable }))
          // In the background the check waits for the app to return (see the resume effect).
          retryTimer = window.setTimeout(() => {
            if (document.visibilityState !== 'hidden') refresh()
          }, delay)
          return
        }
        // Unexpected answer (e.g. malformed response): fail closed.
        outageSince.current = 0
        setState({ status: 'unauthenticated', user: null })
      })
      .finally(() => {
        window.clearTimeout(slowTimer)
        if (controller.signal.aborted) return
        if (inFlightSince.current === startedAt) inFlightSince.current = null
        setSlow(false)
        setChecking(false)
      })

    return () => {
      controller.abort()
      if (inFlightSince.current === startedAt) inFlightSince.current = null
      window.clearTimeout(slowTimer)
      window.clearTimeout(retryTimer)
    }
  }, [checkId, refresh])

  useEffect(() => () => window.clearTimeout(manualTimer.current), [])

  // FIT-51: a copy with nothing left to send that nobody has used for a month is removed (the server has it all).
  useEffect(() => pruneSyncedWorkouts(), [])

  // FIT-51: another tab signed in (as anyone), signed out or deleted the account. The cookie is shared, so
  // this tab's view of who is signed in may be wrong now: check again before anything else is shown or sent.
  const userIdRef = useRef<string | null>(null)
  useEffect(() => {
    userIdRef.current = state.status === 'authenticated' ? (state.user?.id ?? null) : null
  }, [state.status, state.user])
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== LEASE_STORAGE_KEY && event.key !== null) return
      const confirmed = readVerifiedSession()?.userId ?? null
      if (statusRef.current === 'authenticated' && confirmed !== userIdRef.current) refresh()
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [refresh])

  // Reconnect as soon as possible instead of waiting for the next back-off step.
  useEffect(() => {
    const resume = (event: Event) => {
      if (event.type === 'visibilitychange' && document.visibilityState !== 'visible') return
      const now = Date.now()
      const running = inFlightSince.current
      if (running !== null) {
        // A request frozen while the app was in the background: start over instead of waiting
        // for its timeout. (Restarting aborts it, so there is still only one check at a time.)
        if (now - running >= STALE_CHECK_MS) refresh()
        return
      }
      if (statusRef.current !== 'unavailable') return
      // The scheduled retry stays in place when the server asked us to wait (Retry-After).
      if (now < notBefore.current) return
      // focus, pageshow and visibilitychange usually arrive together; `online` means the network
      // just changed, so it may re-check right after a failure caused by that change.
      if (event.type !== 'online' && now - lastCheckAt.current < RESUME_CHECK_MIN_INTERVAL_MS) return
      attempts.current = 0
      refresh()
    }
    window.addEventListener('online', resume)
    window.addEventListener('focus', resume)
    window.addEventListener('pageshow', resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      window.removeEventListener('online', resume)
      window.removeEventListener('focus', resume)
      window.removeEventListener('pageshow', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [refresh])

  const retry = useCallback(() => {
    if (inFlightSince.current !== null || manualTimer.current !== undefined) return
    if (reasonRef.current === 'rate-limited' && Date.now() < notBefore.current) return
    attempts.current = 0
    const wait = lastCheckAt.current + MANUAL_RETRY_MIN_INTERVAL_MS - Date.now()
    if (wait <= 0) {
      refresh()
      return
    }
    setChecking(true)
    manualTimer.current = window.setTimeout(() => {
      manualTimer.current = undefined
      refresh()
    }, wait)
  }, [refresh])

  const login = useCallback<AuthContextValue['login']>(async (credentials) => {
    const { user, sessionExpiresAt } = await authApi.login(credentials)
    recordVerifiedSession(user.id, sessionExpiresAt)
    setState({ status: 'authenticated', user })
    return user
  }, [])

  const register = useCallback<AuthContextValue['register']>(async (data) => {
    const { user, sessionExpiresAt } = await authApi.register(data)
    recordVerifiedSession(user.id, sessionExpiresAt)
    setState({ status: 'authenticated', user })
    return user
  }, [])

  const completeOnboarding = useCallback<AuthContextValue['completeOnboarding']>(async (profile) => {
    try {
      await fitnessProfileApi.completeOnboarding(profile)
    } catch (error) {
      // Completed meanwhile (another tab or device): the account already has its profile.
      if (authApi.apiErrorCode(error) !== 'ONBOARDING_ALREADY_COMPLETED') throw error
    }
    setState((current) =>
      current.status === 'authenticated' && current.user
        ? { status: 'authenticated', user: { ...current.user, onboardingCompleted: true } }
        : current,
    )
  }, [])

  const updateName = useCallback<AuthContextValue['updateName']>(async (name) => {
    const user = await authApi.updateName(name)
    setState((current) => (current.status === 'authenticated' ? { status: 'authenticated', user } : current))
    return user
  }, [])

  const logout = useCallback<AuthContextValue['logout']>(async () => {
    // Unsent workout changes are synced or explicitly discarded first (the workout screen asks).
    if (!(await confirmSignOut())) throw new SignOutCancelledError()
    await authApi.logout()
    signedOut(userIdRef.current)
    setState({ status: 'unauthenticated', user: null })
  }, [])

  const logoutEverywhere = useCallback<AuthContextValue['logoutEverywhere']>(async () => {
    if (!(await confirmSignOut())) throw new SignOutCancelledError()
    await accountSecurityApi.logoutEverywhere()
    signedOut(userIdRef.current)
    setState({ status: 'unauthenticated', user: null })
  }, [])

  const showUpdatedUser = useCallback<AuthContextValue['showUpdatedUser']>((user) => {
    setState((current) => (current.status === 'authenticated' && current.user?.id === user.id ? { status: 'authenticated', user } : current))
  }, [])

  const deleteAccount = useCallback<AuthContextValue['deleteAccount']>(async (password) => {
    await profileImagesApi.deleteAccount(password)
    signedOut(userIdRef.current)
    setState({ status: 'unauthenticated', user: null, accountDeleted: true })
  }, [])

  const value = useMemo<AuthContextValue>(
    () => ({
      status: state.status,
      user: state.status === 'authenticated' ? state.user : null,
      unavailable: state.status === 'unavailable' ? (state.unavailable ?? null) : null,
      accountDeleted: state.status === 'unauthenticated' && state.accountDeleted === true,
      slow,
      checking,
      login,
      register,
      completeOnboarding,
      updateName,
      logout,
      logoutEverywhere,
      showUpdatedUser,
      deleteAccount,
      refresh,
      retry,
    }),
    [state, slow, checking, login, register, completeOnboarding, updateName, logout, logoutEverywhere, showUpdatedUser, deleteAccount, refresh, retry],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export default AuthProvider
