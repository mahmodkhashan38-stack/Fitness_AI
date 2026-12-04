import { useEffect, useState } from 'react'
import { Navigate, Outlet, useLocation, useSearchParams } from 'react-router'
import ErrorFallback from '@/components/feedback/ErrorFallback'
import LoadingState from '@/components/feedback/LoadingState'
import { LONG_OUTAGE_MS } from '@/constants/auth'
import { ROUTES } from '@/constants/routes'
import OfflineWorkoutAccess from '@/features/workouts/session/OfflineWorkoutAccess'
import { useAuth, type SessionUnavailability } from '@/hooks/useAuth'
import { useOnlineStatus } from '@/hooks/useOnlineStatus'
import { safeRedirectPath } from '@/utils/safe-redirect'

const SLOW_MESSAGE = 'Waking up Fitness AI… This can take up to a minute.'

function SessionCheck() {
  const { slow } = useAuth()
  return (
    <main id="main-content" className="mx-auto w-full max-w-page px-4 sm:px-6" aria-busy="true">
      <LoadingState variant="page" label={slow ? SLOW_MESSAGE : 'Checking your session…'} />
    </main>
  )
}

/** The current time, updated every second while `active`. */
function useSecondTicker(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [active])
  return now
}

function describeSeconds(ms: number): string {
  const seconds = Math.max(1, Math.ceil(ms / 1000))
  return seconds === 1 ? '1 second' : `${seconds} seconds`
}

/** Title and explanation for the current outage. */
function describeSessionOutage(
  unavailable: SessionUnavailability | null,
  online: boolean,
  now: number,
): { title: string; description: string } {
  const longOutage = unavailable !== null && now - unavailable.since >= LONG_OUTAGE_MS
  const reassurance = 'You haven’t been logged out.'
  if (!online) {
    return {
      title: 'You’re offline',
      description: 'Fitness AI needs a connection to check your account. We’ll reconnect automatically when you’re back online.',
    }
  }
  switch (unavailable?.reason) {
    case 'rate-limited':
      return {
        title: 'Fitness AI is busy',
        description: `Too many requests reached Fitness AI, so we couldn’t confirm your session yet. ${reassurance} We’ll try again automatically.`,
      }
    case 'starting':
      return longOutage
        ? {
            title: 'Fitness AI is taking longer than usual',
            description: `The server still isn’t answering. ${reassurance} We’ll keep trying, or you can try again yourself.`,
          }
        : {
            title: 'Waking up Fitness AI…',
            description: `The server sleeps when nobody has used it for a while and can take a minute or two to start. ${reassurance}`,
          }
    case 'timeout':
      return {
        title: 'Fitness AI is taking too long to respond',
        description: `It may still be starting up. ${reassurance} We’ll keep trying automatically.`,
      }
    case 'server-error':
      return {
        title: 'Fitness AI is having a problem',
        description: `The server couldn’t answer right now. ${reassurance} We’ll keep trying automatically.`,
      }
    default:
      return {
        title: 'Can’t reach Fitness AI',
        description: longOutage
          ? `Still no connection to Fitness AI. Check your Wi-Fi or mobile data. ${reassurance}`
          : `Check your Wi-Fi or mobile data. ${reassurance} We’ll keep trying automatically.`,
      }
  }
}

/**
 * Shown instead of protected pages while the session can't be verified (status
 * `unavailable`). It shows no account data: a failed check never grants access. The user is
 * not logged out either; checks continue automatically, and "Try again" is always offered,
 * except while the API's own rate limit (429 Retry-After) is in force.
 */
function SessionUnavailable() {
  const { retry, checking, unavailable } = useAuth()
  const online = useOnlineStatus()
  const now = useSecondTicker(true)
  const { title, description } = describeSessionOutage(unavailable, online, now)
  const rateLimitedUntil = unavailable?.reason === 'rate-limited' ? (unavailable.notBefore ?? 0) : 0
  const waitingForRateLimit = rateLimitedUntil > now

  let status: string | undefined
  if (checking) status = 'Checking now…'
  else if (waitingForRateLimit) status = `You can try again in ${describeSeconds(rateLimitedUntil - now)}.`
  else if (unavailable && unavailable.nextCheckAt > now) {
    status = `Next automatic check in ${describeSeconds(unavailable.nextCheckAt - now)}.`
  }

  return (
    <main id="main-content" className="mx-auto w-full max-w-page px-4 sm:px-6">
      {/* FIT-40: a workout in progress can be continued offline even though the session can't be checked. */}
      <OfflineWorkoutAccess>
        <ErrorFallback
          variant="page"
          title={title}
          description={description}
          status={status}
          retryLabel="Try again"
          onRetry={retry}
          retrying={checking}
          retryingLabel="Checking…"
          retryDisabled={waitingForRateLimit}
          focusOnMount
          headingLevel="h1"
        />
      </OfflineWorkoutAccess>
    </main>
  )
}

/**
 * Layout route for signed-in pages. Unauthenticated visitors go to the login page and come
 * back afterwards (?redirect=). This is a UX guard only: every protected API endpoint checks
 * the session itself, so data is never protected by the frontend alone.
 */
export function RequireAuth() {
  const { status } = useAuth()
  const location = useLocation()

  if (status === 'loading') return <SessionCheck />
  if (status === 'unavailable') return <SessionUnavailable />
  if (status === 'unauthenticated') {
    return <Navigate to={`${ROUTES.login}${redirectQuery(`${location.pathname}${location.search}${location.hash}`)}`} replace />
  }
  return <Outlet />
}

/** The current location as a ?redirect= value (omitted for the dashboard, the default target). */
function redirectQuery(target: string): string {
  return target === ROUTES.dashboard ? '' : `?redirect=${encodeURIComponent(target)}`
}

/**
 * Layout route inside RequireAuth for every fitness feature (the whole app shell): accounts
 * created before FIT-12 complete their fitness profile first. /onboarding is outside this gate
 * and OnboardingOnly sends completed users away from it, so the two can never loop.
 * UX only: the API enforces ownership and onboarding state itself.
 */
export function RequireOnboarding() {
  const { user } = useAuth()
  const location = useLocation()
  if (user && !user.onboardingCompleted) {
    return <Navigate to={`${ROUTES.onboarding}${redirectQuery(`${location.pathname}${location.search}${location.hash}`)}`} replace />
  }
  return <Outlet />
}

/** Layout route for /onboarding (inside RequireAuth): once onboarding is complete, continue to the app. */
export function OnboardingOnly() {
  const { user } = useAuth()
  const [searchParams] = useSearchParams()
  if (user?.onboardingCompleted) {
    return <Navigate to={safeRedirectPath(searchParams.get('redirect')) ?? ROUTES.dashboard} replace />
  }
  return <Outlet />
}

/** Layout route for the login and registration pages: signed-in users go straight to the app. */
export function GuestOnly() {
  const { status } = useAuth()
  const [searchParams] = useSearchParams()

  if (status === 'loading') return <LoadingState variant="page" label="Checking your session…" />
  if (status === 'authenticated') {
    return <Navigate to={safeRedirectPath(searchParams.get('redirect')) ?? ROUTES.dashboard} replace />
  }
  return <Outlet />
}
