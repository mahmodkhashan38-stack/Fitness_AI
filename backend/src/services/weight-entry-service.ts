import mongoose, { type ClientSession, type Types } from 'mongoose'
import { FitnessProfileModel, toPublicFitnessProfile, type FitnessProfile, type PublicFitnessProfile } from '../models/fitness-profile.js'
import { toPublicWeightEntry, WeightEntryModel, type PublicWeightEntry } from '../models/weight-entry.js'
import { HttpError } from '../utils/http-error.js'
import { isDuplicateKeyError } from '../utils/mongo-errors.js'
import type { WeightEntryInput } from '../weight/validation.js'

/**
 * Body-weight history (FIT-16). Every query is filtered by the session's user id, so users only
 * ever see or change their own entries.
 *
 * Rule (product decision): **the latest entry is the current weight.** Every change to the history
 * runs in one transaction with the profile update that follows from it, so the profile's
 * `weightKg` always equals the newest entry's weight. Deleting the last remaining entry leaves the
 * profile's weight as it was (it is required and there is nothing newer to take).
 */

/** Most entries returned by the list. One per day: about 2.7 years. */
export const WEIGHT_ENTRY_LIST_LIMIT = 1000

const notFound = () => new HttpError(404, 'WEIGHT_ENTRY_NOT_FOUND', 'That weight entry doesn’t exist.')
const duplicateDay = () =>
  new HttpError(409, 'WEIGHT_ENTRY_EXISTS', 'You already have an entry for that day.', {
    fields: { date: 'You already have an entry for this day. Edit that entry instead.' },
  })
const onboardingRequired = () => new HttpError(409, 'ONBOARDING_REQUIRED', 'Complete your fitness profile first.')

/** Records (or replaces) the weight for one day. Used when a weight is saved on the profile. */
export async function recordWeight(userId: Types.ObjectId, date: string, weightKg: number, session: ClientSession): Promise<void> {
  await WeightEntryModel.updateOne({ userId, date }, { $set: { weightKg } }, { upsert: true, runValidators: true, session })
}

/** Makes the profile's weight the latest entry's. Returns the profile (null if the user has none). */
export async function syncCurrentWeight(userId: Types.ObjectId, session: ClientSession): Promise<FitnessProfile | null> {
  const latest = await WeightEntryModel.findOne({ userId }).sort({ date: -1 }).session(session).lean()
  if (!latest) return FitnessProfileModel.findOne({ userId }).session(session).lean()
  return FitnessProfileModel.findOneAndUpdate(
    { userId },
    { $set: { weightKg: latest.weightKg } },
    { returnDocument: 'after', runValidators: true, session },
  ).lean()
}

export interface WeightHistory {
  /** Newest first, at most WEIGHT_ENTRY_LIST_LIMIT. */
  entries: PublicWeightEntry[]
  /** All of the user's entries, so a client can tell when the list is cut off. */
  total: number
}

export async function listWeightEntries(userId: Types.ObjectId): Promise<WeightHistory> {
  const [entries, total] = await Promise.all([
    WeightEntryModel.find({ userId }).sort({ date: -1 }).limit(WEIGHT_ENTRY_LIST_LIMIT).lean(),
    WeightEntryModel.countDocuments({ userId }),
  ])
  return { entries: entries.map(toPublicWeightEntry), total }
}

export interface WeightChange {
  entry: PublicWeightEntry
  /** The profile after the change, with the (possibly new) current weight. */
  profile: PublicFitnessProfile
}

/** Runs `work` in a transaction that requires the user's fitness profile, mapping a same-day clash to 409. */
async function inProfileTransaction<T>(userId: Types.ObjectId, work: (session: ClientSession) => Promise<T>): Promise<T> {
  try {
    return await mongoose.connection.transaction(async (session) => {
      if (!(await FitnessProfileModel.exists({ userId }).session(session))) throw onboardingRequired()
      return work(session)
    })
  } catch (error) {
    if (isDuplicateKeyError(error)) throw duplicateDay()
    throw error
  }
}

export async function addWeightEntry(userId: Types.ObjectId, input: WeightEntryInput): Promise<WeightChange> {
  return inProfileTransaction(userId, async (session) => {
    const [entry] = await WeightEntryModel.create([{ userId, ...input }], { session })
    const profile = await syncCurrentWeight(userId, session)
    return { entry: toPublicWeightEntry(entry!), profile: toPublicFitnessProfile(profile!) }
  })
}

export async function updateWeightEntry(userId: Types.ObjectId, id: string, update: Partial<WeightEntryInput>): Promise<WeightChange> {
  return inProfileTransaction(userId, async (session) => {
    const entry = await WeightEntryModel.findOneAndUpdate(
      { _id: id, userId },
      { $set: update },
      { returnDocument: 'after', runValidators: true, session },
    ).lean()
    if (!entry) throw notFound()
    const profile = await syncCurrentWeight(userId, session)
    return { entry: toPublicWeightEntry(entry), profile: toPublicFitnessProfile(profile!) }
  })
}

export async function deleteWeightEntry(userId: Types.ObjectId, id: string): Promise<PublicFitnessProfile> {
  return inProfileTransaction(userId, async (session) => {
    const deleted = await WeightEntryModel.findOneAndDelete({ _id: id, userId }, { session }).lean()
    if (!deleted) throw notFound()
    const profile = await syncCurrentWeight(userId, session)
    return toPublicFitnessProfile(profile!)
  })
}
