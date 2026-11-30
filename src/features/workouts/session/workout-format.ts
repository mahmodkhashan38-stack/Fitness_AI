import { APP_LOCALE } from '@/constants/locale'
import type { Loading, LoadType } from '@/constants/exercise-catalog'
import type { PlannedTarget } from '@/types/workout-session'

/** Display helpers for the workout screens (FIT-40). */

const kgFormat = new Intl.NumberFormat(APP_LOCALE, { maximumFractionDigits: 2 })
const countFormat = new Intl.NumberFormat(APP_LOCALE, { maximumFractionDigits: 0 })

export const formatKg = (value: number) => `${kgFormat.format(value)} kg`
export const formatCount = (value: number) => countFormat.format(value)

/**
 * Training volume (weight × reps). A workout, week or exercise without any loaded set (bodyweight only) has no
 * volume: shown as "—", never as "0 kg" (that would read as zero strength). Added-weight volume is shown as is.
 */
export const formatVolume = (volumeKg: number | null) => (volumeKg !== null && volumeKg > 0 ? formatKg(volumeKg) : '—')

/** "60 kg × 8", "× 12" (no weight), "BW + 10 kg × 8" for bodyweight with added weight. */
export function formatSetResult(weightKg: number | undefined, reps: number, loadType: LoadType): string {
  if (weightKg === undefined || (loadType === 'bodyweight' && weightKg === 0)) return loadType === 'bodyweight' ? `Bodyweight × ${reps}` : `${reps} reps`
  return loadType === 'bodyweight' ? `BW + ${formatKg(weightKg)} × ${reps}` : `${formatKg(weightKg)} × ${reps}`
}

/** "Target 8 reps · 60 kg" or "Planned 8–12 reps" (a pre-FIT-49 range, shown as it is). */
export function formatTarget(planned: PlannedTarget | undefined): string | null {
  if (!planned) return null
  const reps = planned.reps !== undefined ? `Target ${planned.reps} reps` : `Planned ${planned.minReps}–${planned.maxReps} reps`
  return planned.weightKg !== undefined ? `${reps} · ${formatKg(planned.weightKg)}` : reps
}

/** What the weight field means for this exercise (FIT-31 conventions). */
export function weightFieldLabel(loading: Loading, loadType: LoadType): string {
  if (loadType === 'bodyweight') return 'Added weight (kg)'
  if (loading === 'paired') return 'Weight (kg each)'
  if (loading === 'unilateral') return 'Weight (kg per side)'
  return 'Weight (kg)'
}

export function repsFieldLabel(loading: Loading): string {
  if (loading === 'paired') return 'Reps per arm'
  if (loading === 'unilateral') return 'Reps per side'
  return 'Reps'
}

export const formatDate = (iso: string) => new Intl.DateTimeFormat(APP_LOCALE, { day: 'numeric', month: 'short' }).format(new Date(iso))

/** Parses typed kilograms ("62,5" too): 0–1000 in 0.25 steps, or null when invalid; '' is undefined (none). */
export function parseWeight(text: string): number | undefined | null {
  const trimmed = text.trim().replace(',', '.')
  if (trimmed === '') return undefined
  if (!/^\d+(\.\d*)?$/.test(trimmed)) return null
  const value = Number(trimmed)
  return value <= 1000 && Math.abs(value * 4 - Math.round(value * 4)) < 1e-9 ? value : null
}

/** Whole reps 0–100, or null when invalid; '' is undefined. */
export function parseReps(text: string): number | undefined | null {
  const trimmed = text.trim()
  if (trimmed === '') return undefined
  if (!/^\d{1,3}$/.test(trimmed)) return null
  const value = Number(trimmed)
  return value <= 100 ? value : null
}

export const WEIGHT_ERROR = 'Use 0–1000 kg in steps of 0.25.'
export const REPS_ERROR = 'Use whole reps from 0 to 100.'

/** "Mon 24 Nov, 18:05" in the zone where the workout was done (so it reads as it happened). */
export function formatDateTimeIn(iso: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat(APP_LOCALE, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone }).format(new Date(iso))
  } catch {
    return new Intl.DateTimeFormat(APP_LOCALE, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso))
  }
}

/** A calendar date (`YYYY-MM-DD`) as "24 Nov" (or "24 Nov 2025" with the year). */
export function formatLocalDate(date: string, withYear = false): string {
  return new Intl.DateTimeFormat(APP_LOCALE, { day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`))
}

/** "Total reps" note required wherever a workout's total reps are shown (FIT-31). */
export const TOTAL_REPS_NOTE = 'Paired exercises count reps per arm; one-sided exercises count both sides.'
