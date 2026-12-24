/**
 * Who the server last confirmed as signed in on this device, and until when (FIT-51).
 *
 * The workout kept on the device (session-store) must stay usable offline (FIT-40), but offline the
 * session can't be checked. Instead of showing the stored workout to whoever opens the app, it is
 * shown offline only to the user the server confirmed most recently, and only while that confirmation
 * can still be true: before the session's own end (`expiresAt`, from the API) and within
 * OFFLINE_ACCESS_MAX_MS of the last confirmation (a session can also be ended elsewhere, which an
 * offline device can't know). Otherwise the copy is locked: kept, never shown, until the right user
 * signs in again.
 *
 * Holds an account id and two times, nothing secret (no token: the session stays an HttpOnly cookie).
 * This is a UX guard on a shared device, not a security boundary: anyone with the browser profile and
 * its developer tools can read localStorage. The API checks every request itself.
 */
import { readStorageItem, removeStorageItem, writeStorageItem } from '@/utils/storage'
import { readStoredWorkout, storedWorkoutUserIds } from '@/features/workouts/session/session-store'

export const LEASE_STORAGE_KEY = 'fitness-ai:verified-session:v1'
/** A gym session and reopening the app later that day; never more than the session's own end. */
export const OFFLINE_ACCESS_MAX_MS = 12 * 60 * 60 * 1000
/** Allowed difference between the device clock and the server's. */
export const CLOCK_SKEW_MS = 5 * 60 * 1000

export interface VerifiedSession {
  userId: string
  /** Device time (ms) of the last confirmation. */
  verifiedAt: number
  /** Server time (ms) the session ends; null with an API that doesn't say (before FIT-51). */
  expiresAt: number | null
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

export function readVerifiedSession(): VerifiedSession | null {
  const raw = readStorageItem(LEASE_STORAGE_KEY)
  if (raw === null) return null
  try {
    const value: unknown = JSON.parse(raw)
    if (!isRecord(value)) return null
    const { userId, verifiedAt, expiresAt } = value
    if (typeof userId !== 'string' || userId === '' || typeof verifiedAt !== 'number' || !Number.isFinite(verifiedAt)) return null
    if (expiresAt !== null && (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt))) return null
    return { userId, verifiedAt, expiresAt }
  } catch {
    return null
  }
}

/** The server confirmed `userId` (login, registration, or a session check). */
export function recordVerifiedSession(userId: string, expiresAtIso: string | null, now: number = Date.now()): void {
  const parsed = expiresAtIso === null ? Number.NaN : Date.parse(expiresAtIso)
  const lease: VerifiedSession = { userId, verifiedAt: now, expiresAt: Number.isFinite(parsed) ? parsed : null }
  writeStorageItem(LEASE_STORAGE_KEY, JSON.stringify(lease))
}

/** Signed out, account deleted, or the server said the session is no longer valid (401). */
export function forgetVerifiedSession(): void {
  removeStorageItem(LEASE_STORAGE_KEY)
}

export type OfflineWorkoutAccess = { kind: 'none' } | { kind: 'locked' } | { kind: 'allowed'; userId: string }

/**
 * Whether a stored workout may be shown while the session can't be checked: `allowed` for the user
 * last confirmed within the limits above, `locked` when a workout is stored but that can't be said
 * (nothing about it may be shown), `none` when nothing is stored.
 */
export function offlineWorkoutAccess(now: number = Date.now()): OfflineWorkoutAccess {
  if (storedWorkoutUserIds().length === 0) return { kind: 'none' }
  const lease = readVerifiedSession()
  if (!lease || readStoredWorkout(lease.userId) === null) return { kind: 'locked' }
  const clockMovedBack = now < lease.verifiedAt - CLOCK_SKEW_MS
  const tooLongAgo = now >= lease.verifiedAt + OFFLINE_ACCESS_MAX_MS
  const ended = lease.expiresAt !== null && now >= lease.expiresAt - CLOCK_SKEW_MS
  return clockMovedBack || tooLongAgo || ended ? { kind: 'locked' } : { kind: 'allowed', userId: lease.userId }
}
