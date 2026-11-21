import { PROFILE_LIMITS } from '../fitness/validation.js'
import { HttpError } from '../utils/http-error.js'
import { readObject, validationError } from '../utils/validation.js'
import { readEntryDate } from './dates.js'

/** Same rules and message as the profile's weight (FIT-12). */
export function readEntryWeight(value: unknown, fields: Record<string, string>): number | undefined {
  const { min, max } = PROFILE_LIMITS.weightKg
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fields.weightKg = 'Enter your weight in kilograms.'
    return undefined
  }
  if (value < min || value > max) {
    fields.weightKg = `Weight must be between ${min} and ${max} kg.`
    return undefined
  }
  return Math.round(value * 10) / 10
}

export interface WeightEntryInput {
  date: string
  weightKg: number
}

/** Body of POST /api/users/me/weight-entries. */
export function parseWeightEntry(body: unknown, now: Date = new Date()): WeightEntryInput {
  const data = readObject(body, ['date', 'weightKg'])
  const fields: Record<string, string> = {}
  const date = readEntryDate(data.date, fields, 'date', now)
  const weightKg = readEntryWeight(data.weightKg, fields)
  if (date === undefined || weightKg === undefined) throw validationError(fields)
  return { date, weightKg }
}

/** Body of PATCH /api/users/me/weight-entries/:id: date and/or weight. */
export function parseWeightEntryUpdate(body: unknown, now: Date = new Date()): Partial<WeightEntryInput> {
  const data = readObject(body, ['date', 'weightKg'])
  if (data.date === undefined && data.weightKg === undefined) {
    throw new HttpError(400, 'VALIDATION_FAILED', 'Provide at least one field to update.')
  }
  const fields: Record<string, string> = {}
  const update: Partial<WeightEntryInput> = {}
  if (data.date !== undefined) update.date = readEntryDate(data.date, fields, 'date', now)
  if (data.weightKg !== undefined) update.weightKg = readEntryWeight(data.weightKg, fields)
  if (Object.keys(fields).length > 0) throw validationError(fields)
  return update
}

const OBJECT_ID = /^[a-f\d]{24}$/i

/** Entry ids in the path. Anything else can't be an entry, so it is reported as not found. */
export function readEntryId(value: string | undefined): string {
  if (!value || !OBJECT_ID.test(value)) throw new HttpError(404, 'WEIGHT_ENTRY_NOT_FOUND', 'That weight entry doesn’t exist.')
  return value
}
