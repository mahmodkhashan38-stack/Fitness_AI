/**
 * Fitness profile (FIT-12). Mirrors the API contract of /api/users/me/fitness-profile
 * (backend/src/fitness/validation.ts). Values are self-reported, not medical information.
 */
export type Sex = 'male' | 'female'

export type FitnessGoal = 'muscle_gain' | 'fat_loss' | 'maintenance' | 'general_fitness'

/** FIT-15. Optional: nothing is assumed when a user hasn't chosen one. */
export type ExperienceLevel = 'beginner' | 'intermediate' | 'advanced'

/** What the user submits at registration or onboarding. Metric units only. */
export interface FitnessProfileInput {
  sex: Sex
  /** Four-digit year (FIT-14): the age is derived from it, so it never goes stale. */
  birthYear: number
  heightCm: number
  weightKg: number
  goal: FitnessGoal
  /** Whole days, 0–7. */
  trainingDaysPerWeek: number
  /** Optional (FIT-15): omitted when not chosen. */
  experienceLevel?: ExperienceLevel
}

/**
 * The user's calendar day (`YYYY-MM-DD`) the weight in a request was measured (FIT-16). Sent with
 * a weight so the weight-history entry it records is dated in the user's time zone; not stored on
 * the profile.
 */
export interface WeighedOn {
  weighedOn?: string
}

export type FitnessProfileField = keyof FitnessProfileInput

/** A PATCH body: only changed fields. `experienceLevel: null` clears the level. */
export type FitnessProfileUpdate = Partial<Omit<FitnessProfileInput, 'experienceLevel'>> & WeighedOn & { experienceLevel?: ExperienceLevel | null }

/** The stored profile as returned by the API. */
export interface FitnessProfile extends Omit<FitnessProfileInput, 'birthYear' | 'experienceLevel'> {
  /**
   * null for a profile saved before FIT-14 whose user hasn't added a birth year yet; such a
   * profile keeps the age the user entered.
   */
  birthYear: number | null
  /** Whole years: the age reached this calendar year, or the age as entered when birthYear is null. */
  age: number
  /** null until the user chooses one (FIT-15). */
  experienceLevel: ExperienceLevel | null
  onboardingCompleted: true
  /** ISO 8601 instant. */
  onboardingCompletedAt: string
  /** ISO 8601 instant. */
  updatedAt: string
}

/**
 * Raw form state: text inputs hold strings (what the user typed), choices are '' until picked.
 * Converted to FitnessProfileInput only after validation.
 */
export interface FitnessProfileFormValues {
  sex: Sex | ''
  birthYear: string
  heightCm: string
  weightKg: string
  goal: FitnessGoal | ''
  trainingDaysPerWeek: string
  /** '' = not set (allowed: the level is optional). */
  experienceLevel: ExperienceLevel | ''
}

export type FitnessProfileErrors = Partial<Record<FitnessProfileField, string>>
