/**
 * Correcting a recorded set's times (FIT-52). Times are entered as a time of day in the workout's
 * own time zone (where it was done, as Workout details show it) and turned into instants inside the
 * workout; the rules match the server's timeline rules (FIT-30), so a correction the app accepts is
 * one the API accepts.
 */
import { SET_MAX_DURATION_MS } from '@/features/workouts/session/session-state'
import type { SessionSet, WorkoutSession } from '@/types/workout-session'

const DAY_MS = 86_400_000

const ZONE_FORMATS = new Map<string, Intl.DateTimeFormat>()

/** A formatter for the zone, or the device's zone when the stored one is unknown to this browser. */
function zoneFormat(timeZone: string): Intl.DateTimeFormat {
  let format = ZONE_FORMATS.get(timeZone)
  if (!format) {
    const options: Intl.DateTimeFormatOptions = { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }
    try {
      format = new Intl.DateTimeFormat('en-GB', { ...options, timeZone })
    } catch {
      format = new Intl.DateTimeFormat('en-GB', options)
    }
    ZONE_FORMATS.set(timeZone, format)
  }
  return format
}

interface ZonedParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

function partsIn(ms: number, timeZone: string): ZonedParts {
  const parts = Object.fromEntries(zoneFormat(timeZone).formatToParts(new Date(ms)).map((part) => [part.type, part.value]))
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), hour: Number(parts.hour) % 24, minute: Number(parts.minute), second: Number(parts.second) }
}

/** The zone's offset from UTC at that instant, in ms. */
function offsetAt(ms: number, timeZone: string): number {
  const p = partsIn(ms, timeZone)
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000
}

/** The instant of a wall-clock time in the zone (the later reading wins in a repeated hour). */
function zonedToInstant(p: ZonedParts, timeZone: string): number {
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
  let instant = wall - offsetAt(wall, timeZone)
  const second = offsetAt(instant, timeZone)
  if (wall - second !== instant) instant = wall - second
  return instant
}

const pad = (value: number) => String(value).padStart(2, '0')

/** "18:05:09": the time of day of an instant in the zone (the value of a `type="time"` field with seconds). */
export function timeOfDayIn(iso: string, timeZone: string): string {
  const p = partsIn(Date.parse(iso), timeZone)
  return `${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`
}

/** "18:05:09" or "18:05" → seconds of the day; null for anything else. */
export function parseTimeOfDay(text: string): number | null {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text.trim())
  if (!match) return null
  const [hours, minutes, seconds] = [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)]
  if (hours > 23 || minutes > 59 || seconds > 59) return null
  return hours * 3600 + minutes * 60 + seconds
}

/**
 * The instant of a time of day during the workout (`from` to `to`, at most 12 hours, so it covers
 * at most two calendar days in its zone): the day that puts it inside the workout, else the
 * workout's start day (the caller reports it as outside the workout).
 */
export function instantDuring(text: string, timeZone: string, from: number, to: number): number | null {
  const seconds = parseTimeOfDay(text)
  if (seconds === null) return null
  const first = partsIn(from, timeZone)
  const candidates = [0, 1].map((dayOffset) => {
    const day = new Date(Date.UTC(first.year, first.month - 1, first.day) + dayOffset * DAY_MS)
    return zonedToInstant(
      { year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate(), hour: Math.floor(seconds / 3600), minute: Math.floor(seconds / 60) % 60, second: seconds % 60 },
      timeZone,
    )
  })
  // Instants are whole seconds; the workout's own start may have milliseconds.
  const inside = candidates.find((candidate) => candidate >= Math.floor(from / 1000) * 1000 && candidate <= to)
  return inside ?? candidates[0]!
}

export interface SetTimesWindow {
  /** The workout's start. */
  from: number
  /** Its finish (finished workout) or now (active workout). */
  to: number
}

const time = (value: string | undefined) => (value === undefined ? null : Date.parse(value))

/**
 * Why the times can't be used for set `s` of exercise `e`, or null (same rules as the server):
 * an end, not before the start, at most 60 minutes, inside the workout, no overlap with another
 * timed or running set, and an untimed set's end never inside a timed one.
 */
export function setTimesProblem(session: WorkoutSession, e: number, s: number, start: number | null, end: number | null, window: SetTimesWindow): string | null {
  if (end === null) return 'Enter when the set finished.'
  const set = session.exercises[e]?.sets[s]
  const timer = session.restTimer
  if (set && timer && timer.afterSetId === set.setId && timer.dismissedAt === undefined && timer.pausedAt !== undefined) return 'Resume or skip the rest after this set first.'
  // Outside the workout first: a time on the wrong side of it would otherwise read as a long set.
  const earliest = Math.floor(window.from / 1000) * 1000
  if ((start !== null && start < earliest) || end < earliest || end > window.to) return 'Use a time during the workout.'
  if (start !== null && end < start) return 'The set can’t finish before it started.'
  if (start !== null && end - start > SET_MAX_DURATION_MS) return 'A set can be at most 60 minutes.'

  const others: { start: number; end: number | null; timed: boolean }[] = []
  session.exercises.forEach((exercise, other) =>
    exercise.sets.forEach((set: SessionSet, index) => {
      if (other === e && index === s) return
      const begin = time(set.startedAt)
      const finish = time(set.endedAt)
      if (begin === null && finish === null) return
      others.push({ start: begin ?? finish!, end: finish, timed: begin !== null })
    }),
  )
  const overlaps = others.some((other) => {
    const otherEnd = other.end ?? Number.POSITIVE_INFINITY
    if (start !== null) {
      // A timed set against a timed or running one; against an untimed one, that set's end inside it.
      if (other.timed || other.end === null) return other.start < end && start < otherEnd
      return start < other.start && other.start < end
    }
    // An untimed set: its end inside a timed or running set.
    return (other.timed || other.end === null) && other.start < end && end < otherEnd
  })
  return overlaps ? 'These times overlap another set.' : null
}
