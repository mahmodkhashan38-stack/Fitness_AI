/**
 * Request validation for the custom exercises API (FIT-33, WM-4). Uses the same rules as the
 * CustomExercise schema (workouts/rules.ts), so every accepted value is storable.
 *
 * Optional fields (`muscleGroup`, `equipment`): omitted or `null` on create means "not set"; on
 * update, omitted means "unchanged" and `null` clears the field. Required fields (`name`,
 * `loadType`, `loading`) can never be null. An update must change at least one field and must
 * carry the `revision` the client last saw (409 when it is stale).
 */
import { HttpError } from '../utils/http-error.js'
import { readObject, validationError } from '../utils/validation.js'
import {
  EQUIPMENT,
  isValidName,
  LOAD_TYPES,
  LOADING_MODES,
  loadingProblem,
  MUSCLE_GROUPS,
  normaliseWorkoutName,
  WORKOUT_LIMITS,
  type Equipment,
  type Loading,
  type LoadType,
  type MuscleGroup,
} from './rules.js'

export interface CustomExerciseInput {
  name: string
  muscleGroup?: MuscleGroup
  equipment?: Equipment
  loadType: LoadType
  loading: Loading
}

/** Fields to change; `null` clears an optional field. */
export interface CustomExerciseChanges {
  name?: string
  muscleGroup?: MuscleGroup | null
  equipment?: Equipment | null
  loadType?: LoadType
  loading?: Loading
}

export interface CustomExerciseUpdate {
  revision: number
  changes: CustomExerciseChanges
}

const EDITABLE = ['name', 'muscleGroup', 'equipment', 'loadType', 'loading'] as const

const MESSAGES = {
  name: `Enter a name of 1–${WORKOUT_LIMITS.nameMaxLength} characters.`,
  muscleGroup: 'Choose a muscle group from the list.',
  equipment: 'Choose equipment from the list.',
  loadType: 'Choose whether the exercise uses external weight or bodyweight.',
  loading: 'Choose how the weight is loaded: bilateral, paired or unilateral.',
  revision: 'Reload the exercise and try again.',
} as const

/** User-facing message for a loadingProblem() result (never echoes the submitted value). */
export function loadingMessage(problem: string): string {
  if (problem.includes('external load')) return 'Paired loading needs an external weight (two dumbbells, cables, kettlebells or bands).'
  if (problem.includes('dumbbells')) return 'Paired loading needs dumbbells, cables, kettlebells or bands.'
  return MESSAGES.loading
}

function readName(value: unknown, fields: Record<string, string>): string | undefined {
  if (typeof value !== 'string') {
    fields.name = MESSAGES.name
    return undefined
  }
  const name = normaliseWorkoutName(value)
  if (!isValidName(name)) {
    fields.name = MESSAGES.name
    return undefined
  }
  return name
}

function readChoice<T extends string>(value: unknown, allowed: readonly T[], field: keyof typeof MESSAGES, fields: Record<string, string>): T | undefined {
  if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return value as T
  fields[field] = MESSAGES[field]
  return undefined
}

/** Body of POST /api/users/me/custom-exercises. */
export function parseCustomExercise(body: unknown): CustomExerciseInput {
  const data = readObject(body, EDITABLE)
  const fields: Record<string, string> = {}
  const name = readName(data.name, fields)
  const muscleGroup = data.muscleGroup == null ? undefined : readChoice(data.muscleGroup, MUSCLE_GROUPS, 'muscleGroup', fields)
  const equipment = data.equipment == null ? undefined : readChoice(data.equipment, EQUIPMENT, 'equipment', fields)
  const loadType = readChoice(data.loadType, LOAD_TYPES, 'loadType', fields)
  const loading = readChoice(data.loading, LOADING_MODES, 'loading', fields)
  if (fields.loadType === undefined && fields.loading === undefined && fields.equipment === undefined) {
    const problem = loadingProblem(loading, loadType, equipment)
    if (problem !== null) fields.loading = loadingMessage(problem)
  }
  if (Object.keys(fields).length > 0 || name === undefined || loadType === undefined || loading === undefined) throw validationError(fields)
  return {
    name,
    ...(muscleGroup ? { muscleGroup } : {}),
    ...(equipment ? { equipment } : {}),
    loadType,
    loading,
  }
}

/**
 * Body of PATCH /api/users/me/custom-exercises/:id. The loading combination is checked by the
 * service against the stored exercise with these changes applied.
 */
export function parseCustomExerciseUpdate(body: unknown): CustomExerciseUpdate {
  const data = readObject(body, [...EDITABLE, 'revision'])
  const fields: Record<string, string> = {}
  const { revision } = data
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) fields.revision = MESSAGES.revision
  if (EDITABLE.every((key) => data[key] === undefined)) {
    if (fields.revision) throw validationError(fields)
    throw new HttpError(400, 'VALIDATION_FAILED', 'Provide at least one field to update.')
  }
  const changes: CustomExerciseChanges = {}
  if (data.name !== undefined) changes.name = readName(data.name, fields)
  if (data.muscleGroup !== undefined) changes.muscleGroup = data.muscleGroup === null ? null : readChoice(data.muscleGroup, MUSCLE_GROUPS, 'muscleGroup', fields)
  if (data.equipment !== undefined) changes.equipment = data.equipment === null ? null : readChoice(data.equipment, EQUIPMENT, 'equipment', fields)
  if (data.loadType !== undefined) changes.loadType = readChoice(data.loadType, LOAD_TYPES, 'loadType', fields)
  if (data.loading !== undefined) changes.loading = readChoice(data.loading, LOADING_MODES, 'loading', fields)
  if (Object.keys(fields).length > 0) throw validationError(fields)
  return { revision: revision as number, changes }
}

const OBJECT_ID = /^[a-f\d]{24}$/i

export const customExerciseNotFound = () => new HttpError(404, 'CUSTOM_EXERCISE_NOT_FOUND', 'That exercise doesn’t exist.')

/** Exercise ids in the path. Anything else can't be an exercise, so it is reported as not found. */
export function readCustomExerciseId(value: string | undefined): string {
  if (!value || !OBJECT_ID.test(value)) throw customExerciseNotFound()
  return value
}
