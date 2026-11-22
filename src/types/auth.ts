import type { FitnessProfileField, FitnessProfileInput, WeighedOn } from '@/types/fitness-profile'

/** The signed-in user as returned by the API (GET /api/auth/me). Never contains secrets. */
export interface AuthUser {
  id: string
  email: string
  name: string
  /** ISO 8601 instant. */
  createdAt: string
  /**
   * False for accounts created before FIT-12 that have no fitness profile yet: the app sends
   * them to onboarding before any fitness feature.
   */
  onboardingCompleted: boolean
  /** Same-origin URL of the profile photo, or null for the default silhouette. */
  avatarUrl: string | null
  /** Same-origin URL of the profile cover, or null for the default cover. */
  coverUrl: string | null
}

export interface LoginCredentials {
  email: string
  password: string
}

export interface RegistrationData extends LoginCredentials {
  name: string
  /** Mandatory: an account is only created together with its fitness profile. */
  /** weighedOn (FIT-16) dates the first weight-history entry in the user's time zone. */
  profile: FitnessProfileInput & WeighedOn
}

/**
 * - `loading`: checking the session (first load).
 * - `authenticated` / `unauthenticated`: the server answered.
 * - `unavailable`: the server couldn't be reached (offline, cold start, outage). The session
 *   may still be valid, so the user is NOT treated as logged out.
 */
export type AuthStatus = 'loading' | 'authenticated' | 'unauthenticated' | 'unavailable'

export type AuthField = 'email' | 'password' | 'name'

/** Every field of the registration wizard (account details and fitness profile). */
export type RegistrationField = AuthField | FitnessProfileField

/** UI-ready error for the login, registration and profile forms. */
export interface AuthFormError<F extends string = AuthField> {
  /** Message for the whole form, or null when only fields are affected. */
  message: string | null
  fields: Partial<Record<F, string>>
}
