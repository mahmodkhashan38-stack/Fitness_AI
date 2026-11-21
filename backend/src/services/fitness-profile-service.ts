import mongoose, { type Types } from 'mongoose'
import type { FitnessProfileInput, FitnessProfileUpdate } from '../fitness/validation.js'
import { FitnessProfileModel, toPublicFitnessProfile, type PublicFitnessProfile } from '../models/fitness-profile.js'
import { HttpError } from '../utils/http-error.js'
import { validationError } from '../utils/validation.js'
import { isDuplicateKeyError } from '../utils/mongo-errors.js'
import { utcToday } from '../weight/dates.js'
import { recordWeight, syncCurrentWeight } from './weight-entry-service.js'

/**
 * Fitness profile operations. Every function takes the user id from the authenticated session
 * (routes never read a user id from the request), and every query is filtered by it, so a user
 * can only ever read or change their own profile.
 */

export const ONBOARDING_REQUIRED = () =>
  new HttpError(409, 'ONBOARDING_REQUIRED', 'Complete your fitness profile first.')

export async function hasFitnessProfile(userId: Types.ObjectId): Promise<boolean> {
  return (await FitnessProfileModel.exists({ userId })) !== null
}

export async function getFitnessProfile(userId: Types.ObjectId): Promise<PublicFitnessProfile | null> {
  const profile = await FitnessProfileModel.findOne({ userId }).lean()
  return profile ? toPublicFitnessProfile(profile) : null
}

/**
 * Onboarding for accounts created before FIT-12. Exactly once: the unique index refuses a second
 * profile. The weight entered is also the first weight-history entry (FIT-16), dated `weighedOn`
 * (the user's day) or, from older clients, the UTC day; both are written in one transaction.
 */
export async function completeOnboarding(userId: Types.ObjectId, input: FitnessProfileInput): Promise<PublicFitnessProfile> {
  const { weighedOn, ...fields } = input
  try {
    const profile = await mongoose.connection.transaction(async (session) => {
      const [created] = await FitnessProfileModel.create([{ ...fields, userId, onboardingCompletedAt: new Date() }], { session })
      await recordWeight(userId, weighedOn ?? utcToday(), created!.weightKg, session)
      return created!
    })
    return toPublicFitnessProfile(profile)
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new HttpError(409, 'ONBOARDING_ALREADY_COMPLETED', 'Your fitness profile is already set up. Update it from your profile page.')
    }
    throw error
  }
}

/**
 * An age sent by a pre-FIT-14 client for a profile whose birth year is already stored. Reported on
 * the `age` field, which those clients show next to their Age input.
 */
export const BIRTH_YEAR_ALREADY_SAVED = () =>
  validationError({ age: 'Your birth year is already saved, so your age updates automatically. Reload Fitness AI to see it.' })

/**
 * Updates only the validated, allowed fields ($set of a whitelist); userId and timestamps can't be
 * changed. Storing a birth year removes the stored age (it would only go stale).
 *
 * An `age` (sent only by pre-FIT-14 clients) is accepted only while the profile has no birth year:
 * a confirmed birth year is never overwritten or removed by it. The condition is part of the
 * update's filter, so it also holds against a concurrent request that adds a birth year. When it
 * doesn't match, nothing is written (not even the request's other fields).
 */
export async function updateFitnessProfile(userId: Types.ObjectId, update: FitnessProfileUpdate): Promise<PublicFitnessProfile> {
  const legacyAge = update.age !== undefined
  // `birthYear: null` matches documents where the field is absent.
  const filter = legacyAge ? { userId, birthYear: null } : { userId }
  // A birth year replaces the stored age; `experienceLevel: null` clears the level (FIT-15).
  const { experienceLevel, weighedOn, ...rest } = update
  const $set = experienceLevel === null || experienceLevel === undefined ? rest : { ...rest, experienceLevel }
  const $unset: { age?: 1; experienceLevel?: 1 } = {}
  if (update.birthYear !== undefined) $unset.age = 1
  if (experienceLevel === null) $unset.experienceLevel = 1
  const change = { $set, ...(Object.keys($unset).length > 0 ? { $unset } : {}) }

  // A saved weight is also that day's weight-history entry (FIT-16; from any client, so installed
  // older apps keep the history complete). Profile and entry change in one transaction, and the
  // current weight is then the latest entry's (normally the one just saved).
  const profile =
    update.weightKg === undefined
      ? await FitnessProfileModel.findOneAndUpdate(filter, change, { returnDocument: 'after', runValidators: true }).lean()
      : await mongoose.connection.transaction(async (session) => {
          const updated = await FitnessProfileModel.findOneAndUpdate(filter, change, { returnDocument: 'after', runValidators: true, session }).lean()
          if (!updated) return null
          await recordWeight(userId, weighedOn ?? utcToday(), update.weightKg!, session)
          return syncCurrentWeight(userId, session)
        })
  if (profile) return toPublicFitnessProfile(profile)
  if (legacyAge && (await hasFitnessProfile(userId))) throw BIRTH_YEAR_ALREADY_SAVED()
  throw ONBOARDING_REQUIRED()
}
