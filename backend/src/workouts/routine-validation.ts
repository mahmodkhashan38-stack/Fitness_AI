/**
 * Request validation for the workout routines API (FIT-34, WM-5). Uses the same rules as the
 * WorkoutRoutine schema (workouts/rules.ts). The client sends only what it owns: the exercise's
 * name, muscle group, equipment, load type and loading are always built by the server (FIT-31), so
 * sending any of them is rejected like every other unknown field.
 *
 * Field errors are keyed by path, e.g. `exercises.3.sets.2.maxReps`, and never echo the value.
 */
import { HttpError } from '../utils/http-error.js'
import { readObject, validationError } from '../utils/validation.js'
import {
  EXERCISE_SOURCES,
  isExerciseId,
  isValidName,
  isValidNotes,
  isValidRestSeconds,
  isValidWeightKg,
  ITEM_ID_PATTERN,
  normaliseWorkoutName,
  SET_TYPES,
  WORKOUT_LIMITS,
  type ExerciseSource,
  type SetType,
} from './rules.js'

/**
 * A planned set in a request (FIT-49): exact `reps`, or, only during the expand phase, the
 * pre-FIT-49 `minReps`/`maxReps` range. The range is accepted so that an unchanged older set can
 * be sent back as it is and a cached previous app can still save; it is never converted.
 */
export type PlannedSetInput = {
  setId: string
  type: SetType
  /** Absent = no target weight. */
  weightKg?: number
} & ({ reps: number; minReps?: never; maxReps?: never } | { reps?: never; minReps: number; maxReps: number })

export interface RoutineItemInput {
  itemId: string
  source: ExerciseSource
  exerciseId: string
  restSeconds: number
  notes?: string
  sets: PlannedSetInput[]
}

export interface RoutineInput {
  name: string
  exercises: RoutineItemInput[]
}

export interface RoutineReplacement extends RoutineInput {
  revision: number
}

const ITEM_KEYS = ['itemId', 'source', 'exerciseId', 'restSeconds', 'notes', 'sets'] as const
const SET_KEYS = ['setId', 'type', 'reps', 'minReps', 'maxReps', 'weightKg'] as const

const MESSAGES = {
  name: `Enter a name of 1–${WORKOUT_LIMITS.nameMaxLength} characters.`,
  exercises: `Add 1–${WORKOUT_LIMITS.exercisesPerWorkout} exercises.`,
  totalSets: `A routine can have at most ${WORKOUT_LIMITS.setsPerWorkout} sets in total.`,
  id: 'Use 1–36 letters, digits, "-" or "_".',
  idTwice: 'This id is used twice.',
  source: 'Choose a catalog or custom exercise.',
  exerciseId: 'Choose an exercise from the catalog or your own exercises.',
  restSeconds: `Rest must be ${WORKOUT_LIMITS.restSeconds.min}–${WORKOUT_LIMITS.restSeconds.max} seconds in steps of ${WORKOUT_LIMITS.restSeconds.step}.`,
  notes: `Notes can be at most ${WORKOUT_LIMITS.notesMaxLength} characters.`,
  sets: `Add 1–${WORKOUT_LIMITS.setsPerExercise} sets.`,
  type: 'Choose a normal or warm-up set.',
  reps: `Reps must be a whole number from ${WORKOUT_LIMITS.plannedReps.min} to ${WORKOUT_LIMITS.plannedReps.max}.`,
  repRange: 'Maximum reps must not be below minimum reps.',
  repsOrRange: 'Send either exact reps or a rep range, not both.',
  weightKg: `Weight must be ${WORKOUT_LIMITS.weightKg.min}–${WORKOUT_LIMITS.weightKg.max} kg in steps of ${WORKOUT_LIMITS.weightKg.step}.`,
  revision: 'Reload the routine and try again.',
} as const

const isReps = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= WORKOUT_LIMITS.plannedReps.min && value <= WORKOUT_LIMITS.plannedReps.max
const isId = (value: unknown): value is string => typeof value === 'string' && ITEM_ID_PATTERN.test(value)

function readSet(value: unknown, path: string, fields: Record<string, string>, setIds: Set<string>): PlannedSetInput | undefined {
  const data = readObject(value, SET_KEYS, 'Each set')
  const { setId, type, reps, minReps, maxReps, weightKg } = data
  if (!isId(setId)) fields[`${path}.setId`] = MESSAGES.id
  else if (setIds.has(setId)) fields[`${path}.setId`] = MESSAGES.idTwice
  else setIds.add(setId)
  if (typeof type !== 'string' || !(SET_TYPES as readonly string[]).includes(type)) fields[`${path}.type`] = MESSAGES.type
  const range = minReps !== undefined || maxReps !== undefined
  if (reps !== undefined && range) fields[`${path}.reps`] = MESSAGES.repsOrRange
  else if (!range) {
    if (!isReps(reps)) fields[`${path}.reps`] = MESSAGES.reps
  } else {
    if (!isReps(minReps)) fields[`${path}.minReps`] = MESSAGES.reps
    if (!isReps(maxReps)) fields[`${path}.maxReps`] = MESSAGES.reps
    else if (isReps(minReps) && maxReps < minReps) fields[`${path}.maxReps`] = MESSAGES.repRange
  }
  const hasWeight = weightKg !== undefined && weightKg !== null
  if (hasWeight && (typeof weightKg !== 'number' || !isValidWeightKg(weightKg))) fields[`${path}.weightKg`] = MESSAGES.weightKg
  if (Object.keys(fields).some((key) => key.startsWith(`${path}.`))) return undefined
  const base = { setId: setId as string, type: type as SetType, ...(hasWeight ? { weightKg: weightKg as number } : {}) }
  return range ? { ...base, minReps: minReps as number, maxReps: maxReps as number } : { ...base, reps: reps as number }
}

function readItem(value: unknown, path: string, fields: Record<string, string>, itemIds: Set<string>, setIds: Set<string>): RoutineItemInput | undefined {
  const data = readObject(value, ITEM_KEYS, 'Each exercise')
  const { itemId, source, exerciseId, restSeconds, notes, sets } = data
  if (!isId(itemId)) fields[`${path}.itemId`] = MESSAGES.id
  else if (itemIds.has(itemId)) fields[`${path}.itemId`] = MESSAGES.idTwice
  else itemIds.add(itemId)
  const validSource = typeof source === 'string' && (EXERCISE_SOURCES as readonly string[]).includes(source)
  if (!validSource) fields[`${path}.source`] = MESSAGES.source
  else if (typeof exerciseId !== 'string' || !isExerciseId(source as ExerciseSource, exerciseId)) fields[`${path}.exerciseId`] = MESSAGES.exerciseId
  if (typeof restSeconds !== 'number' || !isValidRestSeconds(restSeconds)) fields[`${path}.restSeconds`] = MESSAGES.restSeconds
  // Empty or null notes mean "no notes".
  const hasNotes = typeof notes === 'string' && notes.length > 0
  if ((notes !== undefined && notes !== null && typeof notes !== 'string') || (hasNotes && !isValidNotes(notes))) fields[`${path}.notes`] = MESSAGES.notes

  const plannedSets: PlannedSetInput[] = []
  if (!Array.isArray(sets) || sets.length < 1 || sets.length > WORKOUT_LIMITS.setsPerExercise) {
    fields[`${path}.sets`] = MESSAGES.sets
  } else {
    sets.forEach((set, s) => {
      const planned = readSet(set, `${path}.sets.${s}`, fields, setIds)
      if (planned) plannedSets.push(planned)
    })
  }
  if (Object.keys(fields).some((key) => key === path || key.startsWith(`${path}.`))) return undefined
  return {
    itemId: itemId as string,
    source: source as ExerciseSource,
    exerciseId: exerciseId as string,
    restSeconds: restSeconds as number,
    ...(hasNotes ? { notes } : {}),
    sets: plannedSets,
  }
}

function readRoutine(data: Record<string, unknown>, fields: Record<string, string>): RoutineInput | undefined {
  const name = typeof data.name === 'string' ? normaliseWorkoutName(data.name) : undefined
  if (name === undefined || !isValidName(name)) fields.name = MESSAGES.name

  const { exercises } = data
  const items: RoutineItemInput[] = []
  if (!Array.isArray(exercises) || exercises.length < 1 || exercises.length > WORKOUT_LIMITS.exercisesPerWorkout) {
    fields.exercises = MESSAGES.exercises
  } else {
    // Counted before reading the items, so an oversized routine is rejected without per-set work.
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
  if (Object.keys(fields).length > 0 || name === undefined) return undefined
  return { name, exercises: items }
}

/** Body of POST /api/users/me/workout-routines. */
export function parseRoutine(body: unknown): RoutineInput {
  const data = readObject(body, ['name', 'exercises'])
  const fields: Record<string, string> = {}
  const routine = readRoutine(data, fields)
  if (!routine) throw validationError(fields)
  return routine
}

/** Body of PUT /api/users/me/workout-routines/:id: the whole routine plus the revision it is based on. */
export function parseRoutineReplacement(body: unknown): RoutineReplacement {
  const data = readObject(body, ['name', 'exercises', 'revision'])
  const fields: Record<string, string> = {}
  const { revision } = data
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) fields.revision = MESSAGES.revision
  const routine = readRoutine(data, fields)
  if (!routine || fields.revision) throw validationError(fields)
  return { ...routine, revision: revision as number }
}

const OBJECT_ID = /^[a-f\d]{24}$/i

export const routineNotFound = () => new HttpError(404, 'ROUTINE_NOT_FOUND', 'That routine doesn’t exist.')

/** Routine ids in the path. Anything else can't be a routine, so it is reported as not found. */
export function readRoutineId(value: string | undefined): string {
  if (!value || !OBJECT_ID.test(value)) throw routineNotFound()
  return value
}
