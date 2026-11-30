import { APP_LOCALE } from '@/constants/locale'
import type { Loading, LoadType } from '@/constants/exercise-catalog'
import { formatLocalDate } from '@/features/workouts/session/workout-format'
import type { WeekRange } from '@/types/workout-history'

/** Labels and helpers for the Progress page (FIT-43, FIT-44). */

export const RANGE_OPTIONS: readonly { value: WeekRange; label: string }[] = [
  { value: '4', label: '4 weeks' },
  { value: '8', label: '8 weeks' },
  { value: '12', label: '12 weeks' },
  { value: 'all', label: 'All time' },
]

export const DEFAULT_RANGE: WeekRange = '12'

export const parseRange = (value: string | null): WeekRange => RANGE_OPTIONS.find((option) => option.value === value)?.value ?? DEFAULT_RANGE

/** The device's time zone: decides which Monday–Sunday week is the current one. */
export function deviceTimeZone(): string {
  try {
    return new Intl.DateTimeFormat(APP_LOCALE).resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/** "24 Nov" for a week starting on that Monday; with the year when the range spans years. */
export const weekLabel = (weekStart: string, withYear = false) => formatLocalDate(weekStart, withYear)

/** "+2 vs last week", "−1.5 kg vs last week", "Same as last week"; null when there is nothing to compare. */
export function compareWithLastWeek(current: number | null, previous: number | null, format: (value: number) => string): string | null {
  if (current === null || previous === null) return null
  const change = Math.round((current - previous) * 100) / 100
  if (change === 0) return 'Same as last week'
  return `${change > 0 ? '+' : '−'}${format(Math.abs(change))} vs last week`
}

export function weightRecordLabel(loading: Loading, loadType: LoadType): string {
  if (loadType === 'bodyweight') return 'Most added weight'
  if (loading === 'paired') return 'Heaviest (each dumbbell)'
  if (loading === 'unilateral') return 'Heaviest (per side)'
  return 'Heaviest weight'
}

export function repsRecordLabel(loading: Loading): string {
  if (loading === 'paired') return 'Most reps per arm'
  if (loading === 'unilateral') return 'Most reps per side'
  return 'Most reps in a set'
}

/** Paired exercises count reps per arm; one-sided exercises count both sides (FIT-31). */
export function totalRepsLabel(loading: Loading): string {
  if (loading === 'paired') return 'Total reps (per arm)'
  if (loading === 'unilateral') return 'Total reps (both sides)'
  return 'Total reps'
}
