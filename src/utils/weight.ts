import { PROFILE_LIMITS } from '@/constants/fitness-profile'
import { APP_LOCALE } from '@/constants/locale'
import type { WeightEntry, WeightEntryErrors, WeightEntryFormValues, WeightEntryInput } from '@/types/weight'
import { parseTypedNumber } from '@/utils/fitness-profile'

/** Earliest accepted measurement day (same as the API). */
export const EARLIEST_ENTRY_DATE = '1900-01-01'

/** A date as the user's own calendar day, `YYYY-MM-DD` (local time zone, not UTC). */
export function localDate(date: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** "Nov 3, 2026" in the app's English locale. The day is read as a calendar date, never shifted by time zone. */
export function formatEntryDate(date: string, options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' }): string {
  const [year, month, day] = date.split('-').map(Number)
  return new Intl.DateTimeFormat(APP_LOCALE, { ...options, timeZone: 'UTC' }).format(new Date(Date.UTC(year!, month! - 1, day!)))
}

export const formatKg = (value: number) => `${new Intl.NumberFormat(APP_LOCALE, { maximumFractionDigits: 1 }).format(value)} kg`

/** Client-side mirror of the API's rules (backend/src/weight); the API stays authoritative. */
export function validateWeightEntry(values: WeightEntryFormValues, today: string = localDate()): WeightEntryErrors {
  const errors: WeightEntryErrors = {}
  if (values.date === '') errors.date = 'Enter a date.'
  else if (!/^\d{4}-\d{2}-\d{2}$/.test(values.date)) errors.date = 'Enter a valid date.'
  else if (values.date < EARLIEST_ENTRY_DATE) errors.date = 'Enter a date after 1900.'
  else if (values.date > today) errors.date = 'The date can’t be in the future.'

  const { min, max } = PROFILE_LIMITS.weightKg
  const weight = values.weightKg.trim() === '' ? null : parseTypedNumber(values.weightKg)
  if (weight === null) errors.weightKg = 'Enter your weight in kilograms.'
  else if (weight < min || weight > max) errors.weightKg = `Weight must be between ${min} and ${max} kg.`
  return errors
}

/** Converts validated form values (weight to 0.1 kg, like the API). */
export function toWeightEntryInput(values: WeightEntryFormValues): WeightEntryInput {
  return { date: values.date, weightKg: Math.round(parseTypedNumber(values.weightKg)! * 10) / 10 }
}

/** Newest first, as the API lists them. */
export const sortEntries = (entries: readonly WeightEntry[]) => [...entries].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))

export interface WeightSummary {
  latest: WeightEntry
  /** The oldest entry in the range compared against (null with a single entry). */
  earliest: WeightEntry | null
  /** latest − earliest, rounded to 0.1 kg. */
  change: number | null
}

/** Latest entry and the change since the oldest of `entries` (newest first). */
export function summarise(entries: readonly WeightEntry[]): WeightSummary | null {
  const latest = entries[0]
  if (!latest) return null
  const earliest = entries.length > 1 ? entries[entries.length - 1]! : null
  return { latest, earliest, change: earliest ? Math.round((latest.weightKg - earliest.weightKg) * 10) / 10 : null }
}

/** "1.5 kg less than on 12 Oct 2026" / "0.4 kg more …" / "the same as …". */
export function describeChange(summary: WeightSummary): string | null {
  if (!summary.earliest || summary.change === null) return null
  const since = formatEntryDate(summary.earliest.date)
  if (summary.change === 0) return `The same as on ${since}`
  return `${formatKg(Math.abs(summary.change))} ${summary.change < 0 ? 'less' : 'more'} than on ${since}`
}
