/**
 * Workout, set and rest timers (FIT-41, WM-12): pure functions over stored timestamps and "now".
 * Nothing depends on a running interval: the screen redraws every second, but every value is
 * worked out again from the timestamps, so it is right after a refresh, a locked screen, a
 * suspended tab or a reopened app. `now` is the server-corrected clock (`Date.now()` plus the
 * offset measured on the last API response), see `serverClock`.
 *
 * The rest countdown's pause, skip and ±15 s change only the countdown. Recorded rest always
 * comes from set times (docs/workout-architecture.md, "Timers").
 */
import type { RestTimer, SessionSet, WorkoutSession } from '@/types/workout-session'

export const REST_ADJUST_STEP_SECONDS = 15
/** The API's limits for the countdown's net adjustment. */
export const REST_ADJUST_LIMITS = { min: -600, max: 1800 } as const

const ms = (iso: string | undefined) => (iso === undefined ? null : Date.parse(iso))
const toIso = (now: number) => new Date(now).toISOString()

/** `Date.now()` corrected by the offset to the server's clock. */
export const serverClock = (offsetMs: number, nowFn: () => number = Date.now) => nowFn() + offsetMs

/**
 * The offset from the device clock to the server's, from one response: the server's time against
 * the middle of the request (half the round trip each way).
 */
export function clockOffset(serverNow: string, requestStartedAt: number, responseAt: number): number {
  const server = Date.parse(serverNow)
  return Number.isNaN(server) ? 0 : Math.round(server - (requestStartedAt + responseAt) / 2)
}

/** Round trips longer than this (a suspended tab, a jump of the clock) say too little about the offset. */
export const MAX_OFFSET_ROUND_TRIP_MS = 5_000

/** The offset to keep after a response: a new measurement only from a short round trip, else the previous one. */
export function nextClockOffset(previous: number, serverNow: string, requestStartedAt: number, responseAt: number): number {
  const roundTrip = responseAt - requestStartedAt
  if (roundTrip < 0 || roundTrip > MAX_OFFSET_ROUND_TRIP_MS || Number.isNaN(Date.parse(serverNow))) return previous
  return clockOffset(serverNow, requestStartedAt, responseAt)
}

// ---------------------------------------------------------------------------------------------
// Workout

/** Elapsed workout time: until now, or until it finished. It can't be paused. */
export function workoutElapsedMs(session: Pick<WorkoutSession, 'startedAt' | 'finishedAt'>, now: number): number {
  const end = ms(session.finishedAt) ?? now
  return Math.max(0, end - Date.parse(session.startedAt))
}

// ---------------------------------------------------------------------------------------------
// Sets

export type SetTimerState = 'idle' | 'running' | 'done'

export function setState(set: Pick<SessionSet, 'startedAt' | 'endedAt'>): SetTimerState {
  if (set.endedAt !== undefined) return 'done'
  return set.startedAt !== undefined ? 'running' : 'idle'
}

/** Running: time so far. Done: its duration, or null for a set logged without the timer (unknown, never 0). */
export function setElapsedMs(set: Pick<SessionSet, 'startedAt' | 'endedAt'>, now: number): number | null {
  const start = ms(set.startedAt)
  if (start === null) return null
  return Math.max(0, (ms(set.endedAt) ?? now) - start)
}

// ---------------------------------------------------------------------------------------------
// Rest countdown

export type RestState = 'none' | 'counting' | 'paused' | 'expired' | 'dismissed'

export interface RestView {
  state: RestState
  /** Remaining countdown (negative once over the target); 0 when there is none. */
  remainingMs: number
  /** Target plus adjustment. */
  totalMs: number
  /** Time since the set ended, pauses excluded (what the countdown has used). */
  elapsedMs: number
}

const NO_REST: RestView = { state: 'none', remainingMs: 0, totalMs: 0, elapsedMs: 0 }

/** remaining = target + adjustment − (now − start − paused time). */
export function restView(timer: RestTimer | null | undefined, now: number): RestView {
  if (!timer) return NO_REST
  const start = Date.parse(timer.startedAt)
  const totalMs = (timer.targetSeconds + timer.adjustSeconds) * 1000
  const until = ms(timer.dismissedAt) ?? ms(timer.pausedAt) ?? now
  const elapsedMs = Math.max(0, until - start - timer.pausedMs)
  const remainingMs = totalMs - elapsedMs
  if (timer.dismissedAt !== undefined) return { state: 'dismissed', remainingMs, totalMs, elapsedMs }
  if (timer.pausedAt !== undefined) return { state: 'paused', remainingMs, totalMs, elapsedMs }
  return { state: remainingMs <= 0 ? 'expired' : 'counting', remainingMs, totalMs, elapsedMs }
}

/** A new countdown after a set ended at `endedAt`. */
export const startRest = (afterSetId: string, endedAt: string, targetSeconds: number): RestTimer => ({ afterSetId, startedAt: endedAt, targetSeconds, adjustSeconds: 0, pausedMs: 0 })

const isOpen = (timer: RestTimer) => timer.dismissedAt === undefined

export function pauseRest(timer: RestTimer, now: number): RestTimer {
  if (!isOpen(timer) || timer.pausedAt !== undefined) return timer
  return { ...timer, pausedAt: toIso(Math.max(now, Date.parse(timer.startedAt))) }
}

export function resumeRest(timer: RestTimer, now: number): RestTimer {
  if (!isOpen(timer) || timer.pausedAt === undefined) return timer
  const { pausedAt, ...rest } = timer
  return { ...rest, pausedMs: timer.pausedMs + Math.max(0, now - Date.parse(pausedAt)) }
}

/** ±15 s (any multiple of 5 s), kept within the API's limits. */
export function adjustRest(timer: RestTimer, seconds: number): RestTimer {
  if (!isOpen(timer)) return timer
  const adjustSeconds = Math.min(REST_ADJUST_LIMITS.max, Math.max(REST_ADJUST_LIMITS.min, timer.adjustSeconds + Math.round(seconds / 5) * 5))
  return { ...timer, adjustSeconds }
}

/** Skip, or the next set started. A paused countdown is dismissed at its pause. */
export function dismissRest(timer: RestTimer, now: number): RestTimer {
  if (!isOpen(timer)) return timer
  const at = timer.pausedAt !== undefined ? Date.parse(timer.pausedAt) : Math.max(now, Date.parse(timer.startedAt))
  return { ...timer, dismissedAt: toIso(at) }
}

// ---------------------------------------------------------------------------------------------
// Formatting

/** 75 000 → "1:15", 3 723 000 → "1:02:03"; negative values get a leading "−" (rest over target). */
export function formatDuration(value: number): string {
  const negative = value < 0
  const total = Math.floor(Math.abs(value) / 1000)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  const text = hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`
  return negative && total > 0 ? `−${text}` : text
}

/** Spoken form for screen readers: "1 minute 15 seconds". */
export function describeDuration(value: number): string {
  const total = Math.round(Math.abs(value) / 1000)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const part = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`
  const parts = [hours ? part(hours, 'hour') : null, minutes ? part(minutes, 'minute') : null, seconds || (!hours && !minutes) ? part(seconds, 'second') : null]
  return parts.filter(Boolean).join(' ')
}
