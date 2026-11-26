/**
 * Workout Management (FIT-29) shared vocabulary, limits and value rules (FIT-30, WM-1).
 *
 * Used by the Mongoose schemas (defence in depth) and by the request validation of the workout
 * endpoints that follow (WM-4, WM-5, WM-10), so a value accepted by an endpoint is always storable.
 * See docs/workout-architecture.md for the reasoning behind each limit.
 */
import { hasLoneSurrogate } from '../auth/validation.js'

/** The eight muscle groups of the exercise library. */
export const MUSCLE_GROUPS = ['chest', 'back', 'shoulders', 'biceps', 'triceps', 'legs', 'abs', 'forearms'] as const
export type MuscleGroup = (typeof MUSCLE_GROUPS)[number]

export const EQUIPMENT = ['barbell', 'dumbbell', 'cable', 'machine', 'smith-machine', 'ez-bar', 'kettlebell', 'band', 'bodyweight', 'other'] as const
export type Equipment = (typeof EQUIPMENT)[number]

/**
 * `external`: the load is the weight entered (barbell, dumbbells, machine).
 * `bodyweight`: the body is the load; `weightKg` is optional *added* weight. Body weight itself is
 * never multiplied into volume (product owner decision, 25 Nov 2026).
 */
export const LOAD_TYPES = ['external', 'bodyweight'] as const
export type LoadType = (typeof LOAD_TYPES)[number]

/** Initial release: normal (working) and warm-up sets. Drop, failure and superset sets come later. */
export const SET_TYPES = ['normal', 'warmup'] as const
export type SetType = (typeof SET_TYPES)[number]

/**
 * How a set's weight and repetitions are entered, and how its volume is counted (FIT-31, extending
 * FIT-30). Stored on every routine item and session exercise, so history keeps the convention it
 * was recorded with. See loadingConvention below and docs/workout-architecture.md, section 9.
 */
export const LOADING_MODES = ['bilateral', 'paired', 'unilateral'] as const
export type Loading = (typeof LOADING_MODES)[number]

/** Equipment that comes as one implement per hand. A single dumbbell held in both hands is `bilateral`. */
export const PAIRED_EQUIPMENT: readonly Equipment[] = ['dumbbell', 'cable', 'kettlebell', 'band']

export interface LoadingConvention {
  /**
   * What the entered weight means:
   * - `total-load`: everything moved (barbell, machine stack, one dumbbell held in both hands);
   * - `added-load`: bodyweight exercise, the total extra weight worn or held (0 or none = body only);
   * - `per-implement`: one of the two dumbbells or cable stacks;
   * - `per-side`: the load on the working side (one-arm row: the one dumbbell);
   * - `total-added-load`: unilateral bodyweight exercise, everything held (both dumbbells together),
   *   because the whole load moves with every repetition of either leg.
   */
  weight: 'total-load' | 'added-load' | 'per-implement' | 'per-side' | 'total-added-load'
  /** What the entered repetitions mean: performed, completed by each arm, or done with each side. */
  reps: 'performed' | 'per-arm' | 'per-side'
  /** Volume = weight × reps × volumeFactor, applied once, only in the summary. */
  volumeFactor: 1 | 2
  /**
   * Total repetitions = reps × totalRepsFactor:
   * - bilateral ×1: the repetitions performed;
   * - paired ×1: repetitions per arm, whether the arms move together or alternate. The app doesn't
   *   record which, so 10 alternating curls with each arm (20 curl movements) count as 10. Labels
   *   must say "reps per arm", never present this as the number of movements;
   * - unilateral ×2: repetitions per side × both sides (8 per leg = 16).
   */
  totalRepsFactor: 1 | 2
}

export function loadingConvention(loading: Loading, loadType: LoadType): LoadingConvention {
  const bodyweight = loadType === 'bodyweight'
  if (loading === 'paired') return { weight: 'per-implement', reps: 'per-arm', volumeFactor: 2, totalRepsFactor: 1 }
  if (loading === 'unilateral') return { weight: bodyweight ? 'total-added-load' : 'per-side', reps: 'per-side', volumeFactor: 2, totalRepsFactor: 2 }
  return { weight: bodyweight ? 'added-load' : 'total-load', reps: 'performed', volumeFactor: 1, totalRepsFactor: 1 }
}

/**
 * Why this loading cannot be used with this load type and equipment, or null. Paired loading means
 * two external implements, so it needs an external load and (when known) paired equipment.
 */
export function loadingProblem(loading: unknown, loadType: unknown, equipment?: unknown): string | null {
  if (!LOADING_MODES.includes(loading as Loading)) return 'loading must be bilateral, paired or unilateral'
  if (loading !== 'paired') return null
  if (loadType !== 'external') return 'paired loading needs an external load'
  if (equipment !== undefined && equipment !== null && !PAIRED_EQUIPMENT.includes(equipment as Equipment)) {
    return 'paired loading needs dumbbells, cables, kettlebells or bands'
  }
  return null
}

export const EXERCISE_SOURCES = ['catalog', 'custom'] as const
export type ExerciseSource = (typeof EXERCISE_SOURCES)[number]

export const SESSION_STATUSES = ['active', 'completed'] as const
export type SessionStatus = (typeof SESSION_STATUSES)[number]

export const WORKOUT_LIMITS = {
  /** Routine, exercise and workout names (characters, after normalisation). */
  nameMaxLength: 60,
  notesMaxLength: 300,
  customExercisesPerUser: 200,
  routinesPerUser: 50,
  exercisesPerWorkout: 30,
  setsPerExercise: 20,
  /**
   * All sets of one routine or session together. Keeps the largest possible document, and the
   * full-document autosave request, under the 100 KB JSON body limit (measured in
   * tests/workout-sizes.test.ts).
   */
  setsPerWorkout: 150,
  plannedReps: { min: 1, max: 100 },
  /** Actual repetitions; 0 records a failed attempt. */
  reps: { min: 0, max: 100 },
  /** Kilograms in steps of 0.25 (the smallest common plate pair). */
  weightKg: { min: 0, max: 1000, step: 0.25 },
  restSeconds: { min: 0, max: 600, step: 5 },
  /** Rest countdown adjustments (the ±15 s buttons add up here). */
  restAdjustSeconds: { min: -600, max: 1800, step: 5 },
  /** A set running longer than this is rejected (a forgotten "Finish Set"). */
  setMaxDurationMs: 60 * 60_000,
  workoutMaxDurationMs: 12 * 60 * 60_000,
  /** Tolerated difference between the client clock (after offset correction) and the server's. */
  clockSkewMs: 2 * 60_000,
  timeZoneMaxLength: 64,
} as const

/** Client-generated ids of routine items and sets (UUIDs or similar); unique within their document. */
export const ITEM_ID_PATTERN = /^[A-Za-z0-9_-]{1,36}$/
/** Session start idempotency key: random, generated once per "Start Workout" press. */
export const START_KEY_PATTERN = /^[A-Za-z0-9_-]{16,64}$/
/** Catalog exercise ids: `<group>.<slug>`, e.g. `chest.barbell-bench-press` (WM-2). */
export const CATALOG_EXERCISE_ID_PATTERN = /^[a-z]+\.[a-z0-9]+(?:-[a-z0-9]+)*$/
const OBJECT_ID_PATTERN = /^[a-f\d]{24}$/
export const LOCAL_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/** Control characters, except that notes may contain line breaks. */
// eslint-disable-next-line no-control-regex
const NAME_CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/
// eslint-disable-next-line no-control-regex
const NOTES_CONTROL_CHARACTERS = /[\u0000-\u0009\u000b-\u001f\u007f]/

/** Names as stored: NFC, trimmed, inner whitespace collapsed (same as the account name). */
export function normaliseWorkoutName(value: string): string {
  return value.normalize('NFC').trim().replace(/\s+/g, ' ')
}

/** Comparison key for "same name" (case- and compatibility-insensitive): unique custom exercise names. */
export function workoutNameKey(name: string): string {
  return normaliseWorkoutName(name).normalize('NFKC').toLowerCase()
}

export function isValidName(value: string): boolean {
  return value.length > 0 && value.length <= WORKOUT_LIMITS.nameMaxLength && !NAME_CONTROL_CHARACTERS.test(value) && !hasLoneSurrogate(value)
}

export function isValidNotes(value: string): boolean {
  return value.length <= WORKOUT_LIMITS.notesMaxLength && !NOTES_CONTROL_CHARACTERS.test(value) && !hasLoneSurrogate(value)
}

export function isExerciseId(source: ExerciseSource, id: string): boolean {
  return source === 'catalog' ? id.length <= 80 && CATALOG_EXERCISE_ID_PATTERN.test(id) : OBJECT_ID_PATTERN.test(id)
}

/** The key used by history, progress and analytics: `catalog:<id>` or `custom:<id>`. */
export function exerciseKey(source: ExerciseSource, id: string): string {
  return `${source}:${id}`
}

/**
 * Personal records compare only entries with the same exercise, load type and loading: a custom
 * exercise changed from paired to bilateral (or bodyweight to external) starts new records instead
 * of comparing a per-dumbbell weight with a total one. `catalog:chest.push-up#bodyweight/bilateral`.
 */
export function recordKey(key: string, loadType: LoadType, loading: Loading): string {
  return `${key}#${loadType}/${loading}`
}

const isMultipleOf = (value: number, step: number) => Math.abs(value / step - Math.round(value / step)) < 1e-9

export function isValidWeightKg(value: number): boolean {
  const { min, max, step } = WORKOUT_LIMITS.weightKg
  return Number.isFinite(value) && value >= min && value <= max && isMultipleOf(value, step)
}

export function isValidRestSeconds(value: number): boolean {
  const { min, max, step } = WORKOUT_LIMITS.restSeconds
  return Number.isInteger(value) && value >= min && value <= max && isMultipleOf(value, step)
}

export function isValidRestAdjustSeconds(value: number): boolean {
  const { min, max, step } = WORKOUT_LIMITS.restAdjustSeconds
  return Number.isInteger(value) && value >= min && value <= max && isMultipleOf(value, step)
}

/** An IANA time zone this runtime knows (e.g. "Asia/Jerusalem", "UTC"). */
export function isValidTimeZone(value: string): boolean {
  if (value.length === 0 || value.length > WORKOUT_LIMITS.timeZoneMaxLength) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}

/** The calendar day (`YYYY-MM-DD`) of an instant in a time zone. */
export function localDateIn(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(instant)
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')}`
}

/**
 * Estimated one-repetition maximum (Epley), only from 1–12 repetitions and positive weight; a single
 * repetition is the weight itself. Always shown labelled as an estimate. Rounded to 0.1 kg.
 */
export function estimatedOneRepMax(weightKg: number, reps: number): number | null {
  if (!(weightKg > 0) || !Number.isInteger(reps) || reps < 1 || reps > 12) return null
  const value = reps === 1 ? weightKg : weightKg * (1 + reps / 30)
  return Math.round(value * 10) / 10
}
