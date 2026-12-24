/**
 * The device's copy of the active workout (FIT-40, WM-11), in localStorage under a key for the
 * signed-in user, so nothing is lost on a refresh, a closed app, a locked screen or while offline.
 *
 * This is the one deliberate exception to "only preferences in localStorage" (utils/storage.ts):
 * the workout must survive without a network. It is kept only while the workout is in progress or
 * still has to reach the server, and it is removed when the workout is finished or discarded, or
 * when its own user signs out or deletes the account. Another user signing in or out on the same
 * browser never touches it (FIT-51), and while the session can't be checked it is shown only to the
 * user the server last confirmed (session-lease). Stored values are untrusted and validated on read.
 */
import { parseSession } from '@/services/api/workout-sessions'
import type { ExerciseContext, WorkoutSession } from '@/types/workout-session'
import { readStorageItem, removeStorageItem, writeStorageItem } from '@/utils/storage'

const PREFIX = 'fitness-ai:workout:'
const VERSION = 1

export const workoutStorageKey = (userId: string) => `${PREFIX}v${VERSION}:${userId}`

export interface StoredWorkout {
  version: typeof VERSION
  userId: string
  /** The working copy. `session.revision` is the server revision it is based on. */
  session: WorkoutSession
  /** Changes the server hasn't confirmed yet. */
  dirty: boolean
  /** Incremented by every local change, so a save knows whether it covered the latest one. */
  changeId: number
  /** "Finish Workout" was pressed; the completion is sent once the changes are saved. */
  finishing?: { finishedAt: string }
  /** "Discard" was pressed; the deletion is sent when online. */
  discarding?: boolean
  /** Previous performance and records, as loaded at the start (and for exercises added later). */
  context: ExerciseContext[]
  /** Server clock minus device clock, from the last API response. */
  clockOffsetMs: number
  /** The exercise on screen (its itemId). */
  focus?: string
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function parseStored(raw: string | null, userId: string): StoredWorkout | null {
  if (raw === null) return null
  try {
    const value: unknown = JSON.parse(raw)
    if (!isRecord(value) || value.version !== VERSION || value.userId !== userId) return null
    const { session, dirty, changeId, finishing, discarding, context, clockOffsetMs, focus } = value
    if (typeof dirty !== 'boolean' || typeof changeId !== 'number' || !Array.isArray(context) || typeof clockOffsetMs !== 'number' || !Number.isFinite(clockOffsetMs)) return null
    if (finishing !== undefined && (!isRecord(finishing) || typeof finishing.finishedAt !== 'string')) return null
    if (discarding !== undefined && typeof discarding !== 'boolean') return null
    if (focus !== undefined && typeof focus !== 'string') return null
    return {
      version: VERSION,
      userId,
      session: parseSession(session),
      dirty,
      changeId,
      ...(finishing ? { finishing: { finishedAt: (finishing as { finishedAt: string }).finishedAt } } : {}),
      ...(discarding ? { discarding: true } : {}),
      // Context only helps the display; anything malformed is dropped rather than failing the workout.
      context: context.filter((entry): entry is ExerciseContext => isRecord(entry) && typeof entry.exerciseKey === 'string' && Array.isArray(entry.records)),
      clockOffsetMs,
      ...(focus !== undefined ? { focus } : {}),
    }
  } catch {
    return null
  }
}

export function readStoredWorkout(userId: string): StoredWorkout | null {
  return parseStored(readStorageItem(workoutStorageKey(userId)), userId)
}

/** Reads a value from a `storage` event of another tab. */
export function parseStoredWorkout(raw: string | null, userId: string): StoredWorkout | null {
  return parseStored(raw, userId)
}

/** False when storage is blocked or full: the workout then lives in memory only (the UI says so). */
export function writeStoredWorkout(stored: StoredWorkout): boolean {
  return writeStorageItem(workoutStorageKey(stored.userId), JSON.stringify(stored))
}

export function removeStoredWorkout(userId: string): void {
  removeStorageItem(workoutStorageKey(userId))
}

/**
 * What the app shell needs about a stored copy without parsing the workout itself (which loads with the
 * workout screens, outside the main bundle): its user, whether anything is unsent, and its last change.
 */
interface StoredWorkoutSummary {
  hasUnsentWork: boolean
  /** Latest of the session's start and last server update (ms), or 0 when unknown. */
  lastChangeAt: number
}

function peekStoredWorkout(userId: string): StoredWorkoutSummary | null {
  const raw = readStorageItem(workoutStorageKey(userId))
  if (raw === null) return null
  try {
    const value: unknown = JSON.parse(raw)
    if (!isRecord(value) || value.version !== VERSION || value.userId !== userId || !isRecord(value.session) || typeof value.dirty !== 'boolean') return null
    const { session } = value
    const time = (field: unknown) => (typeof field === 'string' ? Date.parse(field) || 0 : 0)
    return {
      hasUnsentWork: value.dirty || value.finishing !== undefined || value.discarding === true,
      lastChangeAt: Math.max(time(session.updatedAt), time(session.startedAt)),
    }
  } catch {
    return null
  }
}

/** True when `userId` has a workout copy on this device (checked without parsing the workout). */
export function hasStoredWorkoutOf(userId: string): boolean {
  return peekStoredWorkout(userId) !== null
}

/** The users with a workout copy on this device (normally none or one). */
export function storedWorkoutUserIds(): string[] {
  try {
    const storage = window.localStorage
    const prefix = `${PREFIX}v${VERSION}:`
    return Array.from({ length: storage.length }, (_, index) => storage.key(index))
      .filter((key): key is string => key?.startsWith(prefix) === true)
      .map((key) => key.slice(prefix.length))
      .filter((userId) => peekStoredWorkout(userId) !== null)
  } catch {
    return []
  }
}

/** True when any workout copy is kept on this device (says nothing about whose). */
export function hasStoredWorkouts(): boolean {
  return storedWorkoutUserIds().length > 0
}

/**
 * How long a workout copy with nothing left to send is kept (FIT-51): the server already has all of
 * it, so removing it loses nothing. A copy with unsent changes is never removed by age: only its
 * owner's discard or sign-out removes it.
 */
export const SYNCED_COPY_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

/** Removes copies that have nothing left to send and haven't changed for SYNCED_COPY_MAX_AGE_MS. */
export function pruneSyncedWorkouts(now: number = Date.now()): void {
  for (const userId of storedWorkoutUserIds()) {
    const summary = peekStoredWorkout(userId)
    if (!summary || summary.hasUnsentWork || summary.lastChangeAt === 0) continue
    if (now - summary.lastChangeAt >= SYNCED_COPY_MAX_AGE_MS) removeStoredWorkout(userId)
  }
}
