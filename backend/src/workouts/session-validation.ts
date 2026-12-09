/**
 * Request validation for the workout sessions API (FIT-39, WM-10). Same rules as the
 * WorkoutSession schema (workouts/rules.ts); the client sends only what it owns. Exercise metadata
 * (name, muscle group, equipment, load type, loading), planned targets, `corrected` and the
 * summaries are always built by the server, so sending any of them is rejected like every other
 * unknown field.
 *
 * Field errors are keyed by path (e.g. `exercises.2.sets.0.endedAt`) and never echo the value.
 */
import { HttpError } from '../utils/http-error.js'
import { readObject, validationError } from '../utils/validation.js'
import {
  EXERCISE_SOURCES,
  isExerciseId,
  isValidNotes,
  isValidRestAdjustSeconds,
  isValidRestSeconds,
  isValidTimeZone,
  isValidWeightKg,
  ITEM_ID_PATTERN,
  SET_TYPES,
  START_KEY_PATTERN,
  WORKOUT_LIMITS,
  type ExerciseSource,
  type SetType,
} from './rules.js'

export interface StartInput {
  /** Null: an empty workout. */
  routineId: string | null
  startKey: string
  clientStartedAt: Date
  timeZone: string
}

export interface SessionSetInput {
  setId: string
  type: SetType
  weightKg: number | null
  reps: number | null
  startedAt: Date | null
  endedAt: Date | null
  restTargetSeconds: number | null
}

export interface SessionItemInput {
  itemId: string
  source: ExerciseSource
  exerciseId: string
  restSeconds: number
  notes?: string
  sets: SessionSetInput[]
}

export interface RestTimerInput {
  afterSetId: string
  startedAt: Date
  targetSeconds: number
  adjustSeconds: number
  pausedAt: Date | null
  pausedMs: number
  dismissedAt: Date | null
}

export interface AutosaveInput {
  revision: number
  exercises: SessionItemInput[]
  restTimer: RestTimerInput | null
}

export interface CompleteInput {
  revision: number
  finishedAt: Date
}

const ITEM_KEYS = ['itemId', 'source', 'exerciseId', 'restSeconds', 'notes', 'sets'] as const
const SET_KEYS = ['setId', 'type', 'weightKg', 'reps', 'startedAt', 'endedAt', 'restTargetSeconds'] as const
const REST_KEYS = ['afterSetId', 'startedAt', 'targetSeconds', 'adjustSeconds', 'pausedAt', 'pausedMs', 'dismissedAt'] as const

const MESSAGES = {
  routineId: 'Choose one of your routines.',
  startKey: 'Use 16–64 letters, digits, "-" or "_".',
  time: 'Enter a valid date and time.',
  timeZone: 'Use an IANA time zone, e.g. "Europe/Berlin".',
  exercises: `A workout can have at most ${WORKOUT_LIMITS.exercisesPerWorkout} exercises.`,
  totalSets: `A workout can have at most ${WORKOUT_LIMITS.setsPerWorkout} sets in total.`,
  sets: `An exercise can have at most ${WORKOUT_LIMITS.setsPerExercise} sets.`,
  id: 'Use 1–36 letters, digits, "-" or "_".',
  idTwice: 'This id is used twice.',
  source: 'Choose a catalog or custom exercise.',
  exerciseId: 'Choose an exercise from the catalog or your own exercises.',
  restSeconds: `Rest must be ${WORKOUT_LIMITS.restSeconds.min}–${WORKOUT_LIMITS.restSeconds.max} seconds in steps of ${WORKOUT_LIMITS.restSeconds.step}.`,
  notes: `Notes can be at most ${WORKOUT_LIMITS.notesMaxLength} characters.`,
  type: 'Choose a normal or warm-up set.',
  reps: `Reps must be a whole number from ${WORKOUT_LIMITS.reps.min} to ${WORKOUT_LIMITS.reps.max}.`,
  weightKg: `Weight must be ${WORKOUT_LIMITS.weightKg.min}–${WORKOUT_LIMITS.weightKg.max} kg in steps of ${WORKOUT_LIMITS.weightKg.step}.`,
  adjust: `Adjustments must be ${WORKOUT_LIMITS.restAdjustSeconds.min} to ${WORKOUT_LIMITS.restAdjustSeconds.max} seconds in steps of ${WORKOUT_LIMITS.restAdjustSeconds.step}.`,
  pausedMs: 'Enter a valid paused time.',
  revision: 'Reload the workout and try again.',
} as const

const OBJECT_ID = /^[a-f\d]{24}$/i
/** ISO 8601 with an explicit offset or Z, as `Date.prototype.toJSON` writes it. */
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/

const isId = (value: unknown): value is string => typeof value === 'string' && ITEM_ID_PATTERN.test(value)
const isRevision = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

/** An instant, or undefined when the value isn't one. */
function readInstant(value: unknown): Date | undefined {
  if (typeof value !== 'string' || value.length > 40 || !ISO_INSTANT.test(value)) return undefined
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : date
}

/** null/undefined → null; an instant → Date; anything else records an error. */
function readOptionalInstant(value: unknown, path: string, fields: Record<string, string>): Date | null {
  if (value === undefined || value === null) return null
  const date = readInstant(value)
  if (!date) fields[path] = MESSAGES.time
  return date ?? null
}

export function parseStart(body: unknown): StartInput {
  const data = readObject(body, ['routineId', 'startKey', 'clientStartedAt', 'timeZone'])
  const fields: Record<string, string> = {}
  const { routineId, startKey, clientStartedAt, timeZone } = data
  if (routineId !== null && (typeof routineId !== 'string' || !OBJECT_ID.test(routineId))) fields.routineId = MESSAGES.routineId
  if (typeof startKey !== 'string' || !START_KEY_PATTERN.test(startKey)) fields.startKey = MESSAGES.startKey
  const started = readInstant(clientStartedAt)
  if (!started) fields.clientStartedAt = MESSAGES.time
  if (typeof timeZone !== 'string' || !isValidTimeZone(timeZone)) fields.timeZone = MESSAGES.timeZone
  if (Object.keys(fields).length > 0) throw validationError(fields)
  return { routineId: routineId as string | null, startKey: startKey as string, clientStartedAt: started!, timeZone: timeZone as string }
}

function readSet(value: unknown, path: string, fields: Record<string, string>, setIds: Set<string>): SessionSetInput | undefined {
  const data = readObject(value, SET_KEYS, 'Each set')
  const { setId, type, weightKg, reps, startedAt, endedAt, restTargetSeconds } = data
  if (!isId(setId)) fields[`${path}.setId`] = MESSAGES.id
  else if (setIds.has(setId)) fields[`${path}.setId`] = MESSAGES.idTwice
  else setIds.add(setId)
  if (typeof type !== 'string' || !(SET_TYPES as readonly string[]).includes(type)) fields[`${path}.type`] = MESSAGES.type
  const hasWeight = weightKg !== undefined && weightKg !== null
  if (hasWeight && (typeof weightKg !== 'number' || !isValidWeightKg(weightKg))) fields[`${path}.weightKg`] = MESSAGES.weightKg
  const hasReps = reps !== undefined && reps !== null
  if (hasReps && (typeof reps !== 'number' || !Number.isInteger(reps) || reps < WORKOUT_LIMITS.reps.min || reps > WORKOUT_LIMITS.reps.max)) fields[`${path}.reps`] = MESSAGES.reps
  const start = readOptionalInstant(startedAt, `${path}.startedAt`, fields)
  const end = readOptionalInstant(endedAt, `${path}.endedAt`, fields)
  const hasRest = restTargetSeconds !== undefined && restTargetSeconds !== null
  if (hasRest && (typeof restTargetSeconds !== 'number' || !isValidRestSeconds(restTargetSeconds))) fields[`${path}.restTargetSeconds`] = MESSAGES.restSeconds
  if (Object.keys(fields).some((key) => key.startsWith(`${path}.`))) return undefined
  return {
    setId: setId as string,
    type: type as SetType,
    weightKg: hasWeight ? (weightKg as number) : null,
    reps: hasReps ? (reps as number) : null,
    startedAt: start,
    endedAt: end,
    restTargetSeconds: hasRest ? (restTargetSeconds as number) : null,
  }
}

function readItem(value: unknown, path: string, fields: Record<string, string>, itemIds: Set<string>, setIds: Set<string>): SessionItemInput | undefined {
  const data = readObject(value, ITEM_KEYS, 'Each exercise')
  const { itemId, source, exerciseId, restSeconds, notes, sets } = data
  if (!isId(itemId)) fields[`${path}.itemId`] = MESSAGES.id
  else if (itemIds.has(itemId)) fields[`${path}.itemId`] = MESSAGES.idTwice
  else itemIds.add(itemId)
  const validSource = typeof source === 'string' && (EXERCISE_SOURCES as readonly string[]).includes(source)
  if (!validSource) fields[`${path}.source`] = MESSAGES.source
  else if (typeof exerciseId !== 'string' || !isExerciseId(source as ExerciseSource, exerciseId)) fields[`${path}.exerciseId`] = MESSAGES.exerciseId
  if (typeof restSeconds !== 'number' || !isValidRestSeconds(restSeconds)) fields[`${path}.restSeconds`] = MESSAGES.restSeconds
  const hasNotes = typeof notes === 'string' && notes.length > 0
  if ((notes !== undefined && notes !== null && typeof notes !== 'string') || (hasNotes && !isValidNotes(notes))) fields[`${path}.notes`] = MESSAGES.notes

  const parsedSets: SessionSetInput[] = []
  // A workout exercise may have no sets yet (all removed, or just added).
  if (!Array.isArray(sets) || sets.length > WORKOUT_LIMITS.setsPerExercise) {
    fields[`${path}.sets`] = MESSAGES.sets
  } else {
    sets.forEach((set, s) => {
      const parsed = readSet(set, `${path}.sets.${s}`, fields, setIds)
      if (parsed) parsedSets.push(parsed)
    })
  }
  if (Object.keys(fields).some((key) => key === path || key.startsWith(`${path}.`))) return undefined
  return {
    itemId: itemId as string,
    source: source as ExerciseSource,
    exerciseId: exerciseId as string,
    restSeconds: restSeconds as number,
    ...(hasNotes ? { notes } : {}),
    sets: parsedSets,
  }
}

function readRestTimer(value: unknown, fields: Record<string, string>): RestTimerInput | null {
  if (value === null || value === undefined) return null
  const data = readObject(value, REST_KEYS, 'restTimer')
  const { afterSetId, startedAt, targetSeconds, adjustSeconds, pausedAt, pausedMs, dismissedAt } = data
  if (!isId(afterSetId)) fields['restTimer.afterSetId'] = MESSAGES.id
  const start = readInstant(startedAt)
  if (!start) fields['restTimer.startedAt'] = MESSAGES.time
  if (typeof targetSeconds !== 'number' || !isValidRestSeconds(targetSeconds)) fields['restTimer.targetSeconds'] = MESSAGES.restSeconds
  if (typeof adjustSeconds !== 'number' || !isValidRestAdjustSeconds(adjustSeconds)) fields['restTimer.adjustSeconds'] = MESSAGES.adjust
  const paused = readOptionalInstant(pausedAt, 'restTimer.pausedAt', fields)
  if (typeof pausedMs !== 'number' || !Number.isInteger(pausedMs) || pausedMs < 0 || pausedMs > WORKOUT_LIMITS.workoutMaxDurationMs) fields['restTimer.pausedMs'] = MESSAGES.pausedMs
  const dismissed = readOptionalInstant(dismissedAt, 'restTimer.dismissedAt', fields)
  if (Object.keys(fields).some((key) => key.startsWith('restTimer.'))) return null
  return {
    afterSetId: afterSetId as string,
    startedAt: start!,
    targetSeconds: targetSeconds as number,
    adjustSeconds: adjustSeconds as number,
    pausedAt: paused,
    pausedMs: pausedMs as number,
    dismissedAt: dismissed,
  }
}

/** Body of PUT /api/users/me/workout-sessions/:id: the whole workout plus the revision it is based on. */
export function parseAutosave(body: unknown): AutosaveInput {
  const data = readObject(body, ['revision', 'exercises', 'restTimer'])
  const fields: Record<string, string> = {}
  const { revision, exercises, restTimer } = data
  if (!isRevision(revision)) fields.revision = MESSAGES.revision
  const items: SessionItemInput[] = []
  if (!Array.isArray(exercises) || exercises.length > WORKOUT_LIMITS.exercisesPerWorkout) {
    fields.exercises = MESSAGES.exercises
  } else {
    // Counted first, so an oversized workout is rejected without per-set work.
    const totalSets = exercises.reduce<number>((sum, item) => sum + (Array.isArray((item as { sets?: unknown } | null)?.sets) ? (item as { sets: unknown[] }).sets.length : 0), 0)
    if (totalSets > WORKOUT_LIMITS.setsPerWorkout) {
      fields.exercises = MESSAGES.totalSets
    } else {
      const itemIds = new Set<string>()
      const setIds = new Set<string>()
      exercises.forEach((item, e) => {
        const parsed = readItem(item, `exercises.${e}`, fields, itemIds, setIds)
        if (parsed) items.push(parsed)
      })
    }
  }
  const timer = readRestTimer(restTimer, fields)
  if (Object.keys(fields).length > 0) throw validationError(fields)
  return { revision: revision as number, exercises: items, restTimer: timer }
}

export interface CompletedEditInput {
  revision: number
  exercises: SessionItemInput[]
}

/**
 * Body of PUT /api/users/me/workout-sessions/:id?status=completed (FIT-52): a finished workout's
 * corrected exercises and sets, plus the revision they were made to. Same item and set rules as the
 * autosave; a finished workout has no rest countdown, and its start, finish, status, time zone and
 * routine are not part of the body (unknown fields are rejected).
 */
export function parseCompletedEdit(body: unknown): CompletedEditInput {
  const data = readObject(body, ['revision', 'exercises'])
  const { revision, exercises } = parseAutosave({ revision: data.revision, exercises: data.exercises, restTimer: null })
  return { revision, exercises }
}

/** Body of POST /api/users/me/workout-sessions/:id/complete. */
export function parseComplete(body: unknown): CompleteInput {
  const data = readObject(body, ['revision', 'finishedAt'])
  const fields: Record<string, string> = {}
  if (!isRevision(data.revision)) fields.revision = MESSAGES.revision
  const finishedAt = readInstant(data.finishedAt)
  if (!finishedAt) fields.finishedAt = MESSAGES.time
  if (Object.keys(fields).length > 0) throw validationError(fields)
  return { revision: data.revision as number, finishedAt: finishedAt! }
}

/** `?keys=catalog:x,custom:y` of GET …/exercise-context: at most one workout's worth of distinct exercise keys. */
export function parseExerciseKeys(value: unknown): string[] {
  const invalid = () => validationError({ keys: `List 1–${WORKOUT_LIMITS.exercisesPerWorkout} exercises.` })
  if (typeof value !== 'string' || value.length === 0 || value.length > 4000) throw invalid()
  const keys = [...new Set(value.split(','))]
  if (keys.length > WORKOUT_LIMITS.exercisesPerWorkout) throw invalid()
  for (const key of keys) {
    const [source, id, extra] = key.split(':')
    if (extra !== undefined || !(EXERCISE_SOURCES as readonly string[]).includes(source ?? '') || !id || !isExerciseId(source as ExerciseSource, id)) throw invalid()
  }
  return keys
}

export const sessionNotFound = () => new HttpError(404, 'SESSION_NOT_FOUND', 'That workout doesn’t exist.')

/** Session ids in the path. Anything else can't be a session, so it is reported as not found. */
export function readSessionId(value: string | undefined): string {
  if (!value || !OBJECT_ID.test(value)) throw sessionNotFound()
  return value
}
