import type { SessionFailureReason } from '@/services/api/auth'
import type { AuthStatus, AuthUser, LoginCredentials, RegistrationData } from '@/types/auth'
import type { FitnessProfileInput, WeighedOn } from '@/types/fitness-profile'
import { createStrictContext } from '@/utils/create-strict-context'

/** The session check failed temporarily: neither signed in nor signed out. */
export interface SessionUnavailability {
  /** What the last check ran into (see sessionFailureReason in services/api/auth). */
  reason: SessionFailureReason
  /**
   * Earliest time (epoch ms) the server allows another automatic check (its Retry-After), or
   * null when it set none. Automatic, online and foreground re-checks wait until then; a manual
   * "Try again" does too when the API itself rate-limited us (429).
   */
  notBefore: number | null
  /** When (epoch ms) the next automatic check is scheduled. */
  nextCheckAt: number
  /** When (epoch ms) this outage started (the first failed check since the last answer). */
  since: number
}

export interface AuthContextValue {
  status: AuthStatus
  /** Set only when status is `authenticated`. */
  user: AuthUser | null
  /** Why and until when the session can't be verified (status `unavailable` only), else null. */
  unavailable: SessionUnavailability | null
  /** True after this tab deleted the account, until someone signs in again (the login page confirms the deletion). */
  accountDeleted: boolean
  /** True while a session check has been running for a few seconds (e.g. server cold start). */
  slow: boolean
  /** True while a session check is in flight (or a manual retry is about to start one). */
  checking: boolean
  /** Throws ApiError on failure (map with toAuthFormError). */
  login: (credentials: LoginCredentials) => Promise<AuthUser>
  register: (data: RegistrationData) => Promise<AuthUser>
  /**
   * Saves the fitness profile of an account created before FIT-12 and marks onboarding as
   * complete. Also resolves if the server says it was already completed (e.g. in another tab).
   * Throws ApiError otherwise (map with toFitnessProfileFormError).
   */
  completeOnboarding: (profile: FitnessProfileInput & WeighedOn) => Promise<void>
  /** Changes the display name and updates the signed-in user everywhere. Throws ApiError (map with toAuthFormError). */
  updateName: (name: string) => Promise<AuthUser>
  /**
   * Ends the server-side session. Throws ApiError if the server can't be reached, and
   * SignOutCancelledError when the user chose to stay signed in (unsaved workout, FIT-40).
   */
  logout: () => Promise<void>
  /** Ends every session of the account, this one included (FIT-16), then behaves like logout. */
  logoutEverywhere: () => Promise<void>
  /** Shows a user the API just returned (e.g. after a photo upload) everywhere in the app. */
  showUpdatedUser: (user: AuthUser) => void
  /** Deletes the account and all its data (password required), then behaves like logout. Throws ApiError. */
  deleteAccount: (password: string) => Promise<void>
  /** Checks the session again now, e.g. after a profile change. */
  refresh: () => void
  /**
   * The user's "Try again": checks the session as soon as possible (never two checks at once,
   * and not within MANUAL_RETRY_MIN_INTERVAL_MS of the previous one). Ignored while the API's
   * own rate limit (429 Retry-After) is in force.
   */
  retry: () => void
}

/** Context and hook live in the shared hooks layer; the provider is in app/providers/AuthProvider. */
const [AuthContext, useAuthContext] = createStrictContext<AuthContextValue>('Auth')

export { AuthContext }

export function useAuth(): AuthContextValue {
  return useAuthContext()
}
