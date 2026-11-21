import { Schema, model, type Types } from 'mongoose'
import { PROFILE_LIMITS } from '../fitness/validation.js'

/**
 * One body-weight measurement per user per calendar day (FIT-16). `date` is the user's own
 * calendar day as `YYYY-MM-DD` (no time and no time zone), so it sorts chronologically as a string
 * and never shifts when viewed from another zone. The latest entry is the profile's current weight
 * (see services/weight-entry-service.ts).
 */
export interface WeightEntry {
  _id: Types.ObjectId
  userId: Types.ObjectId
  date: string
  /** Kilograms, stored to 0.1, within the FIT-12 weight limits. */
  weightKg: number
  createdAt: Date
  updatedAt: Date
}

const weightEntrySchema = new Schema<WeightEntry>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    date: { type: String, required: true, match: [/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD'] },
    weightKg: {
      type: Number,
      required: true,
      min: [PROFILE_LIMITS.weightKg.min, 'weightKg is out of range'],
      max: [PROFILE_LIMITS.weightKg.max, 'weightKg is out of range'],
    },
  },
  { timestamps: true, strict: 'throw' },
)

// One entry per user per day; also serves "newest first" listing and "latest entry" lookups.
weightEntrySchema.index({ userId: 1, date: -1 }, { unique: true })

export const WeightEntryModel = model<WeightEntry>('WeightEntry', weightEntrySchema, 'weightentries')

export interface PublicWeightEntry {
  id: string
  date: string
  weightKg: number
  createdAt: string
  updatedAt: string
}

export function toPublicWeightEntry(entry: WeightEntry): PublicWeightEntry {
  return {
    id: entry._id.toString(),
    date: entry.date,
    weightKg: entry.weightKg,
    createdAt: entry.createdAt.toISOString(),
    updatedAt: entry.updatedAt.toISOString(),
  }
}
