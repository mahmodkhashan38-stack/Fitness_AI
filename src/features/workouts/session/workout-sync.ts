/**
 * Keeps the device's copy of the active workout and the server in step (FIT-40, WM-11).
 *
 * - Every change is stored on the device first (session-store), then sent: about 2 s after the
 *   last change, at once when a set is finished, and when the app goes to the background.
 * - One request at a time; at most one save a second (the API allows 60 writes a minute).
 * - Nothing is dropped until the server confirms it: a failed, dropped or unanswered request
 *   keeps the changes and retries with backoff (sooner when the device comes back online).
 * - Background saves use `fetch` keepalive only when the body is under the browsers' 64 KiB limit.
 * - "Finish Workout" and "Discard" are queued like changes, so they work offline too; repeating
 *   them is safe (the server makes completion idempotent; a discarded workout is gone: 404).
 * - A save refused because the workout changed elsewhere stops and asks the user which version to
 *   keep, unless both copies hold the same content (e.g. a second tab already saved it).
 */
import { apiErrorCode } from '@/services/api/auth'
import { isApiError } from '@/services/api/errors'
import { autosaveSession, completeSession, discardSession, sessionConflict } from '@/services/api/workout-sessions'
import { removeStoredWorkout, writeStoredWorkout, type StoredWorkout } from '@/features/workouts/session/session-store'
import { sameContent, toAutosave } from '@/features/workouts/session/session-state'
import { nextClockOffset } from '@/features/workouts/session/timers'
import type { AutosaveInput, AutosaveResult, SessionResponse, WorkoutSession } from '@/types/workout-session'

export const SAVE_DELAY_MS = 2_000
export const MIN_SAVE_INTERVAL_MS = 1_000
const RETRY_DELAYS_MS = [2_000, 5_000, 10_000, 20_000, 30_000]
/** Below the browsers' 64 KiB keepalive limit, leaving room for headers and other requests. */
export const KEEPALIVE_MAX_BYTES = 60_000

export type SyncStatus = 'saved' | 'pending' | 'saving' | 'offline' | 'error' | 'conflict'

export interface WorkoutConflict {
  /** The server's copy. */
  server: WorkoutSession
}

/** How the workout ended outside the normal flow. */
export type WorkoutEnding = { kind: 'completed'; response: SessionResponse } | { kind: 'completed-elsewhere'; session: WorkoutSession } | { kind: 'discarded' } | { kind: 'discarded-elsewhere' }

export interface SyncSnapshot {
  stored: StoredWorkout | null
  status: SyncStatus
  /** The device can't store the workout (storage blocked or full): it lives in memory only. */
  storageFailed: boolean
  conflict: WorkoutConflict | null
  ending: WorkoutEnding | null
  /** Why the last save was refused (validation), shown with the error status. */
  message: string | null
}

export interface SyncApi {
  autosave: (id: string, input: AutosaveInput, options: { keepalive: boolean }) => Promise<AutosaveResult>
  complete: (id: string, input: { revision: number; finishedAt: string }) => Promise<SessionResponse>
  discard: (id: string) => Promise<void>
}

export interface SyncDependencies {
  api?: SyncApi
  now?: () => number
  setTimer?: (callback: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
  isOnline?: () => boolean
  persist?: (stored: StoredWorkout) => boolean
  remove?: (userId: string) => void
}

const defaultApi: SyncApi = {
  autosave: (id, input, options) => autosaveSession(id, input, options),
  complete: (id, input) => completeSession(id, input),
  discard: (id) => discardSession(id),
}

const statusOf = (error: unknown): number | null => (isApiError(error) && error.kind === 'http' ? (error.status ?? null) : null)
const retryable = (error: unknown) => {
  const status = statusOf(error)
  // Network, timeout and server errors, rate limits, an expired session and a missing route (a 404
  // other than SESSION_NOT_FOUND) all pass; the data stays on the device.
  return status === null || status === 401 || status === 404 || status === 408 || status === 429 || status >= 500
}
/**
 * The workout is gone (discarded elsewhere). Only the API's own SESSION_NOT_FOUND counts: any other
 * 404 (e.g. a backend rolled back to a release without these routes) keeps the data and retries.
 */
const notFound = (error: unknown) => statusOf(error) === 404 && apiErrorCode(error) === 'SESSION_NOT_FOUND'

export class WorkoutSync {
  private snapshot: SyncSnapshot
  private readonly listeners = new Set<(snapshot: SyncSnapshot) => void>()
  private readonly api: SyncApi
  private readonly now: () => number
  private readonly setTimer: (callback: () => void, ms: number) => unknown
  private readonly clearTimer: (handle: unknown) => void
  private readonly isOnline: () => boolean
  private readonly persist: (stored: StoredWorkout) => boolean
  private readonly remove: (userId: string) => void
  private timer: unknown = null
  private inFlight = false
  private lastSentAt = -Infinity
  private failures = 0
  private disposed = false

  constructor(stored: StoredWorkout | null, deps: SyncDependencies = {}) {
    this.api = deps.api ?? defaultApi
    this.now = deps.now ?? Date.now
    this.setTimer = deps.setTimer ?? ((callback, ms) => setTimeout(callback, ms))
    this.clearTimer = deps.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>))
    this.isOnline = deps.isOnline ?? (() => typeof navigator === 'undefined' || navigator.onLine !== false)
    this.persist = deps.persist ?? writeStoredWorkout
    this.remove = deps.remove ?? removeStoredWorkout
    this.snapshot = { stored, status: this.idleStatus(stored), storageFailed: false, conflict: null, ending: null, message: null }
    if (stored && this.hasWork(stored)) this.schedule(0)
  }

  getSnapshot = (): SyncSnapshot => this.snapshot

  subscribe = (listener: (snapshot: SyncSnapshot) => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  dispose(): void {
    this.disposed = true
    this.cancelTimer()
    this.listeners.clear()
  }

  // State ---------------------------------------------------------------------------------------

  private hasWork(stored: StoredWorkout) {
    return stored.dirty || stored.finishing !== undefined || stored.discarding === true
  }

  private idleStatus(stored: StoredWorkout | null): SyncStatus {
    if (!stored || !this.hasWork(stored)) return 'saved'
    return this.isOnline() ? 'pending' : 'offline'
  }

  private emit(patch: Partial<SyncSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch }
    for (const listener of this.listeners) listener(this.snapshot)
  }

  private store(stored: StoredWorkout, patch: Partial<SyncSnapshot> = {}) {
    const ok = this.persist(stored)
    this.emit({ stored, storageFailed: !ok, ...patch })
  }

  /** A new workout (start or resume) replaces whatever was there. */
  load(stored: StoredWorkout): void {
    this.failures = 0
    this.store(stored, { status: this.idleStatus(stored), conflict: null, ending: null, message: null })
    if (this.hasWork(stored)) this.schedule(0)
  }

  /** Another tab stored a newer copy: show it (its own sync sends it). */
  adoptExternal(stored: StoredWorkout | null): void {
    if (!stored) {
      // Finished or discarded in the other tab.
      this.cancelTimer()
      this.emit({ stored: null, status: 'saved', conflict: null })
      return
    }
    this.emit({ stored, status: this.inFlight ? 'saving' : this.idleStatus(stored) })
  }

  /** A local change. `immediate`: send at once (a finished set), otherwise about 2 s later. */
  change(update: (session: WorkoutSession) => WorkoutSession, options: { immediate?: boolean; focus?: string } = {}): void {
    const stored = this.snapshot.stored
    if (!stored || stored.finishing || stored.discarding) return
    const session = update(stored.session)
    const focus = options.focus ?? stored.focus
    if (session === stored.session && focus === stored.focus) return
    const changed = session !== stored.session
    const next: StoredWorkout = { ...stored, session, focus, ...(changed ? { dirty: true, changeId: stored.changeId + 1 } : {}) }
    this.store(next, changed && !this.inFlight && this.snapshot.status !== 'conflict' ? { status: this.isOnline() ? 'pending' : 'offline' } : {})
    if (changed && this.snapshot.status !== 'conflict' && this.snapshot.status !== 'error') this.schedule(options.immediate ? 0 : SAVE_DELAY_MS)
    if (changed && this.snapshot.status === 'error') {
      // A new change after a refused save: try again (the change may have fixed it).
      this.emit({ status: 'pending', message: null })
      this.schedule(SAVE_DELAY_MS)
    }
  }

  setContext(context: StoredWorkout['context']): void {
    const stored = this.snapshot.stored
    if (stored) this.store({ ...stored, context })
  }

  /** "Finish Workout": the prepared copy and its finish time; sent once the changes are saved. */
  finish(session: WorkoutSession, finishedAt: string): void {
    const stored = this.snapshot.stored
    if (!stored || stored.discarding) return
    const changed = !sameContent(session, stored.session)
    this.store({ ...stored, session, dirty: stored.dirty || changed, changeId: stored.changeId + (changed ? 1 : 0), finishing: { finishedAt } }, { status: this.isOnline() ? 'pending' : 'offline' })
    this.schedule(0)
  }

  discard(): void {
    const stored = this.snapshot.stored
    if (!stored) return
    this.store({ ...stored, discarding: true }, { status: this.isOnline() ? 'pending' : 'offline', conflict: null })
    this.schedule(0)
  }

  /** The user's choice in the "changed on another device" dialog. */
  resolveConflict(keep: 'mine' | 'theirs'): void {
    const stored = this.snapshot.stored
    const conflict = this.snapshot.conflict
    if (!stored || !conflict) return
    if (keep === 'theirs') {
      const rest: StoredWorkout = { ...stored }
      delete rest.finishing
      this.store({ ...rest, session: conflict.server, dirty: false, changeId: stored.changeId + 1 }, { conflict: null, status: 'saved' })
      return
    }
    // Mine: the next save is based on the server's revision, so it replaces the other version.
    this.store({ ...stored, session: { ...stored.session, revision: conflict.server.revision }, dirty: true }, { conflict: null, status: 'pending' })
    this.schedule(0)
  }

  /** The app came back online, became visible again, or the user pressed "Try again". */
  retryNow(): void {
    const stored = this.snapshot.stored
    if (!stored || !this.hasWork(stored) || this.snapshot.status === 'conflict') return
    this.failures = 0
    if (this.snapshot.status === 'error') this.emit({ status: 'pending', message: null })
    this.schedule(0)
  }

  /** The app is going to the background: send what is pending now (keepalive when it fits). */
  flushOnHide(): void {
    const stored = this.snapshot.stored
    if (!stored || !this.hasWork(stored) || this.snapshot.status === 'conflict' || this.snapshot.status === 'error') return
    this.cancelTimer()
    void this.run({ background: true })
  }

  /** True while some change, finish or discard hasn't been confirmed by the server. */
  hasUnsavedWork(): boolean {
    const stored = this.snapshot.stored
    return stored !== null && this.hasWork(stored)
  }

  /**
   * Sends what is pending now and resolves true once the server has confirmed everything, false as
   * soon as it can't (offline, refused, conflict) or after `timeoutMs`. Used before signing out.
   */
  syncNow(timeoutMs = 15_000): Promise<boolean> {
    if (!this.hasUnsavedWork()) return Promise.resolve(true)
    return new Promise((resolve) => {
      let timer: unknown = null
      const finish = (ok: boolean) => {
        unsubscribe()
        if (timer !== null) this.clearTimer(timer)
        resolve(ok)
      }
      const unsubscribe = this.subscribe((snapshot) => {
        if (!snapshot.stored || !this.hasWork(snapshot.stored)) finish(true)
        else if (snapshot.status === 'offline' || snapshot.status === 'error' || snapshot.status === 'conflict') finish(false)
      })
      timer = this.setTimer(() => finish(false), timeoutMs)
      // Offline nothing is sent until the connection is back: answer now instead of waiting.
      if (this.snapshot.status === 'conflict' || !this.isOnline()) return finish(false)
      this.retryNow()
    })
  }

  /** The stored workout turned out to be finished (or discarded) on another device while this one was closed. */
  endedElsewhere(ending: { kind: 'completed-elsewhere'; session: WorkoutSession } | { kind: 'discarded-elsewhere' }): void {
    this.end(ending)
  }

  /** The completed workout was shown: forget the ending. */
  clearEnding(): void {
    this.emit({ ending: null })
  }

  // Sending ---------------------------------------------------------------------------------------

  private cancelTimer() {
    if (this.timer !== null) this.clearTimer(this.timer)
    this.timer = null
  }

  private schedule(delay: number) {
    if (this.disposed) return
    this.cancelTimer()
    const wait = Math.max(delay, this.lastSentAt + MIN_SAVE_INTERVAL_MS - this.now(), 0)
    this.timer = this.setTimer(() => {
      this.timer = null
      void this.run({ background: false })
    }, wait)
  }

  private retryLater(error: unknown) {
    const retryAfter = isApiError(error) && typeof error.retryAfterSeconds === 'number' ? error.retryAfterSeconds * 1000 : 0
    const delay = Math.max(RETRY_DELAYS_MS[Math.min(this.failures, RETRY_DELAYS_MS.length - 1)]!, retryAfter)
    this.failures += 1
    this.emit({ status: 'offline' })
    this.schedule(delay)
  }

  private async run({ background }: { background: boolean }): Promise<void> {
    const stored = this.snapshot.stored
    if (this.disposed || this.inFlight || !stored || !this.hasWork(stored) || this.snapshot.status === 'conflict') return
    this.inFlight = true
    this.lastSentAt = this.now()
    this.emit({ status: 'saving' })
    try {
      if (stored.discarding) await this.sendDiscard(stored)
      else if (stored.dirty) await this.sendSave(stored, background)
      else if (stored.finishing) await this.sendComplete(stored)
      this.failures = 0
    } catch (error) {
      this.handleError(error)
    } finally {
      this.inFlight = false
    }
    const after = this.snapshot.stored
    // Read again: the request may have changed it.
    const status: SyncStatus = this.getSnapshot().status
    if (after && this.hasWork(after) && status !== 'conflict' && status !== 'error' && status !== 'offline') this.schedule(0)
    else if (after && !this.hasWork(after) && (status === 'saving' || status === 'pending')) this.emit({ status: 'saved' })
  }

  private async sendSave(stored: StoredWorkout, background: boolean) {
    const body = toAutosave(stored.session)
    const keepalive = background && new TextEncoder().encode(JSON.stringify(body)).length <= KEEPALIVE_MAX_BYTES
    const sentAt = this.now()
    const result = await this.api.autosave(stored.session.id, body, { keepalive })
    const current = this.snapshot.stored
    if (!current || current.session.id !== stored.session.id) return
    const clockOffsetMs = nextClockOffset(current.clockOffsetMs, result.serverNow, sentAt, this.now())
    // Changes made while the request was out stay pending, now based on the new revision.
    if (current.session.revision !== stored.session.revision) return
    const confirmed = current.changeId === stored.changeId || sameContent(current.session, stored.session)
    this.store({ ...current, session: { ...current.session, revision: result.revision, updatedAt: result.updatedAt }, dirty: !confirmed, clockOffsetMs }, { status: confirmed && !current.finishing ? 'saved' : 'saving' })
  }

  private async sendComplete(stored: StoredWorkout) {
    const response = await this.api.complete(stored.session.id, { revision: stored.session.revision, finishedAt: stored.finishing!.finishedAt })
    this.end({ kind: 'completed', response })
  }

  private async sendDiscard(stored: StoredWorkout) {
    try {
      await this.api.discard(stored.session.id)
    } catch (error) {
      // Already gone; and a workout finished elsewhere can't be discarded here (it stays in history).
      const conflict = sessionConflict(error)
      if (conflict?.code === 'SESSION_COMPLETED') return this.end({ kind: 'completed-elsewhere', session: conflict.current })
      if (!notFound(error)) throw error
    }
    this.end({ kind: 'discarded' })
  }

  private end(ending: WorkoutEnding) {
    const stored = this.snapshot.stored
    this.cancelTimer()
    if (stored) this.remove(stored.userId)
    this.emit({ stored: null, status: 'saved', conflict: null, ending, message: null })
  }

  private handleError(error: unknown) {
    const stored = this.snapshot.stored
    if (!stored) return
    const conflict = sessionConflict(error)
    if (conflict?.code === 'SESSION_COMPLETED') {
      // Finished on another device (or this finish already went through before the answer was lost).
      if (stored.finishing) return this.end({ kind: 'completed', response: { session: conflict.current, context: stored.context, serverNow: new Date(this.now()).toISOString() } })
      return this.end({ kind: 'completed-elsewhere', session: conflict.current })
    }
    if (conflict?.code === 'SESSION_REVISION_CONFLICT') {
      if (sameContent(conflict.current, stored.session)) {
        // Another tab already saved exactly this; continue from its revision.
        this.store({ ...stored, session: { ...stored.session, revision: conflict.current.revision }, dirty: false }, { status: 'pending' })
        return
      }
      this.cancelTimer()
      this.emit({ status: 'conflict', conflict: { server: conflict.current } })
      return
    }
    if (notFound(error)) return this.end({ kind: 'discarded-elsewhere' })
    if (retryable(error)) return this.retryLater(error)
    // Refused (400): retrying the same data can't help. Keep it and tell the user.
    const fields = isApiError(error) ? (error.body as { error?: { fields?: Record<string, string> } } | undefined)?.error?.fields : undefined
    const first = fields ? Object.values(fields)[0] : undefined
    this.emit({ status: 'error', message: first ?? 'The server didn’t accept the latest changes.' })
  }
}
