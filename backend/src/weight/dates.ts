/**
 * Calendar dates of weight measurements (FIT-16): `YYYY-MM-DD`, the user's own day. No imports, so
 * both the weight-entry and fitness-profile validators can use it.
 */

/** Earliest accepted measurement day. */
export const EARLIEST_ENTRY_DATE = '1900-01-01'

/**
 * The latest calendar day that exists anywhere right now: UTC+14 is the earliest time zone, so a
 * user there can legitimately record "today" while it is still yesterday in UTC.
 */
export function latestEntryDate(now: Date = new Date()): string {
  return new Date(now.getTime() + 14 * 60 * 60_000).toISOString().slice(0, 10)
}

/** Today's date in UTC, used when an older client saves a weight without saying which day it is. */
export const utcToday = (now: Date = new Date()): string => now.toISOString().slice(0, 10)

/** Reads a `YYYY-MM-DD` calendar date; problems are added to `fields[key]`. */
export function readEntryDate(value: unknown, fields: Record<string, string>, key: string, now: Date = new Date()): string | undefined {
  if (typeof value !== 'string' || value === '') {
    fields[key] = 'Enter a date.'
    return undefined
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  const parsed = match ? new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))) : null
  // The round trip rejects impossible days such as 2026-02-30.
  if (!parsed || parsed.toISOString().slice(0, 10) !== value) {
    fields[key] = 'Enter a valid date.'
    return undefined
  }
  if (value < EARLIEST_ENTRY_DATE) {
    fields[key] = 'Enter a date after 1900.'
    return undefined
  }
  if (value > latestEntryDate(now)) {
    fields[key] = 'The date can’t be in the future.'
    return undefined
  }
  return value
}

