/**
 * The routine editor's working copy (FIT-36, FIT-38) and its validation. Number fields are kept
 * as the text the user typed, so a half-typed value is never lost; they are parsed on save.
 *
 * The rules are the server's (`ROUTINE_LIMITS`, shared through @catalog/vocabulary) and the
 * messages are keyed by the same paths (`exercises.2.sets.0.maxReps`), so a message from the app
 * or from the API lands on the same field.
 */
import { ROUTINE_LIMITS, type CatalogExercise, type Equipment, type ExerciseSource, type Loading, type LoadType, type MuscleGroup, type SetType } from '@/constants/exercise-catalog'
import type { CustomExercise } from '@/types/custom-exercise'
import type { PlannedSetInput, RoutineInput, WorkoutRoutine } from '@/types/workout-routine'

export interface SetDraft {
  setId: string
  type: SetType
  /** Exact target reps as typed (FIT-49). Empty on a set planned as a range before FIT-49. */
  reps: string
  /** Empty: no target weight (e.g. a bodyweight exercise without added weight). */
  weightKg: string
  /**
   * A rep range planned before FIT-49. Kept and sent back unchanged while `reps` is empty; typing
   * exact reps replaces it for this set only. Never converted automatically.
   */
  range?: { min: number; max: number }
}

export interface ItemDraft {
  itemId: string
  source: ExerciseSource
  exerciseId: string
  /** Display metadata (the server builds the stored metadata; this is what the user picked). */
  name: string
  muscleGroup?: MuscleGroup
  equipment?: Equipment
  loadType: LoadType
  loading: Loading
  restSeconds: number
  /** False until the user picks a rest: the default follows the set mix (FIT-38). */
  restTouched: boolean
  notes: string
  sets: SetDraft[]
}

export interface RoutineDraft {
  name: string
  exercises: ItemDraft[]
}

export type DraftErrors = Record<string, string>

export const DEFAULT_REPS = '10'
export const DEFAULT_REST_SECONDS = 90
export const WARMUP_REST_SECONDS = 60

/** Ids for new items and sets (letters, digits and "-", as the API requires). */
export const newId = (): string => crypto.randomUUID()

/** 90 s, or 60 s when most of the exercise's sets are warm-ups (FIT-38). */
export function defaultRest(sets: readonly Pick<SetDraft, 'type'>[]): number {
  const warmups = sets.filter((set) => set.type === 'warmup').length
  return warmups > sets.length - warmups ? WARMUP_REST_SECONDS : DEFAULT_REST_SECONDS
}

/**
 * A new set (FIT-49): 10 reps and no weight, or, after a set with exact reps, a copy of that set's
 * reps and weight (and type), so the next set starts where the last one ended.
 */
export function newSet(previous?: SetDraft): SetDraft {
  if (previous && parseReps(previous.reps) !== null) return { setId: newId(), type: previous.type, reps: previous.reps, weightKg: previous.weightKg }
  return { setId: newId(), type: previous?.type ?? 'normal', reps: DEFAULT_REPS, weightKg: '' }
}

function newItem(identity: Omit<ItemDraft, 'itemId' | 'restSeconds' | 'restTouched' | 'notes' | 'sets'>): ItemDraft {
  const sets = [newSet()]
  return { itemId: newId(), ...identity, restSeconds: defaultRest(sets), restTouched: false, notes: '', sets }
}

export function itemFromCatalog(exercise: CatalogExercise): ItemDraft {
  return newItem({
    source: 'catalog',
    exerciseId: exercise.id,
    name: exercise.name,
    muscleGroup: exercise.group,
    equipment: exercise.equipment,
    loadType: exercise.loadType,
    loading: exercise.loading,
  })
}

export function itemFromCustom(exercise: CustomExercise): ItemDraft {
  return newItem({
    source: 'custom',
    exerciseId: exercise.id,
    name: exercise.name,
    ...(exercise.muscleGroup ? { muscleGroup: exercise.muscleGroup } : {}),
    ...(exercise.equipment ? { equipment: exercise.equipment } : {}),
    loadType: exercise.loadType,
    loading: exercise.loading,
  })
}

export const emptyDraft = (): RoutineDraft => ({ name: '', exercises: [] })

export function draftFromRoutine(routine: WorkoutRoutine): RoutineDraft {
  return {
    name: routine.name,
    exercises: routine.exercises.map((item) => ({
      itemId: item.itemId,
      source: item.source,
      exerciseId: item.exerciseId,
      name: item.name,
      ...(item.muscleGroup ? { muscleGroup: item.muscleGroup } : {}),
      ...(item.equipment ? { equipment: item.equipment } : {}),
      loadType: item.loadType,
      loading: item.loading,
      restSeconds: item.restSeconds,
      restTouched: true,
      notes: item.notes ?? '',
      sets: item.sets.map((set) => ({
        setId: set.setId,
        type: set.type,
        reps: set.reps === undefined ? '' : String(set.reps),
        weightKg: set.weightKg === undefined ? '' : String(set.weightKg),
        ...(set.reps === undefined ? { range: { min: set.minReps, max: set.maxReps } } : {}),
      })),
    })),
  }
}

/** Same normalisation as the server: NFC, trimmed, inner whitespace collapsed. */
export const normaliseName = (value: string): string => value.normalize('NFC').trim().replace(/\s+/g, ' ')

// eslint-disable-next-line no-control-regex -- the server rejects these characters
const NAME_CONTROL = /[\u0000-\u001f\u007f]/
// eslint-disable-next-line no-control-regex -- notes may contain line breaks, nothing else
const NOTES_CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f]/
const hasLoneSurrogate = (value: string) => /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(value)

/** Strict decimal text: "12", "62.5", ".5" (no exponent, sign or spaces). */
const parseNumber = (text: string): number | null => (/^\d*\.?\d+$|^\d+\.$/.test(text.trim()) ? Number(text.trim()) : null)
const isMultipleOf = (value: number, step: number) => Math.abs(value / step - Math.round(value / step)) < 1e-9

const L = ROUTINE_LIMITS
export const MESSAGES = {
  name: `Enter a name of 1–${L.nameMaxLength} characters.`,
  noExercises: 'Add at least one exercise.',
  tooManyExercises: `A routine can have at most ${L.exercisesPerWorkout} exercises.`,
  totalSets: `A routine can have at most ${L.setsPerWorkout} sets in total.`,
  sets: `Each exercise needs 1–${L.setsPerExercise} sets.`,
  reps: `Enter whole reps from ${L.plannedReps.min} to ${L.plannedReps.max}.`,
  weightKg: `Enter ${L.weightKg.min}–${L.weightKg.max} kg in steps of ${L.weightKg.step}, or leave empty.`,
  restSeconds: `Rest must be ${L.restSeconds.min / 60}–${L.restSeconds.max / 60} minutes.`,
  notes: `Notes can be at most ${L.notesMaxLength} characters.`,
} as const

function parseReps(text: string): number | null {
  const value = parseNumber(text)
  return value !== null && Number.isInteger(value) && value >= L.plannedReps.min && value <= L.plannedReps.max ? value : null
}

function parseWeight(text: string): number | null | undefined {
  if (text.trim() === '') return undefined
  const value = parseNumber(text)
  return value !== null && value >= L.weightKg.min && value <= L.weightKg.max && isMultipleOf(value, L.weightKg.step) ? value : null
}

/** Field messages for everything the server would reject, by the server's paths. Empty: valid. */
export function validateDraft(draft: RoutineDraft): DraftErrors {
  const errors: DraftErrors = {}
  const name = normaliseName(draft.name)
  if (name.length === 0 || name.length > L.nameMaxLength || NAME_CONTROL.test(name) || hasLoneSurrogate(name)) errors.name = MESSAGES.name

  if (draft.exercises.length === 0) errors.exercises = MESSAGES.noExercises
  else if (draft.exercises.length > L.exercisesPerWorkout) errors.exercises = MESSAGES.tooManyExercises
  else if (draft.exercises.reduce((sum, item) => sum + item.sets.length, 0) > L.setsPerWorkout) errors.exercises = MESSAGES.totalSets

  draft.exercises.forEach((item, e) => {
    const path = `exercises.${e}`
    const { min, max, step } = L.restSeconds
    if (!Number.isInteger(item.restSeconds) || item.restSeconds < min || item.restSeconds > max || !isMultipleOf(item.restSeconds, step)) errors[`${path}.restSeconds`] = MESSAGES.restSeconds
    if (item.notes.length > L.notesMaxLength || NOTES_CONTROL.test(item.notes) || hasLoneSurrogate(item.notes)) errors[`${path}.notes`] = MESSAGES.notes
    if (item.sets.length < 1 || item.sets.length > L.setsPerExercise) errors[`${path}.sets`] = MESSAGES.sets
    item.sets.forEach((set, s) => {
      const setPath = `${path}.sets.${s}`
      // A pre-FIT-49 range with no exact reps typed is kept as it is; otherwise exact reps are required.
      const keepsRange = set.range !== undefined && set.reps.trim() === ''
      if (!keepsRange && parseReps(set.reps) === null) errors[`${setPath}.reps`] = MESSAGES.reps
      if (parseWeight(set.weightKg) === null) errors[`${setPath}.weightKg`] = MESSAGES.weightKg
    })
  })
  return errors
}

/** The request body. Call only for a draft without errors. */
export function toRoutineInput(draft: RoutineDraft): RoutineInput {
  return {
    name: normaliseName(draft.name),
    exercises: draft.exercises.map((item) => ({
      itemId: item.itemId,
      source: item.source,
      exerciseId: item.exerciseId,
      restSeconds: item.restSeconds,
      ...(item.notes.trim() ? { notes: item.notes } : {}),
      sets: item.sets.map((set): PlannedSetInput => {
        const weightKg = parseWeight(set.weightKg)
        const base = { setId: set.setId, type: set.type, ...(typeof weightKg === 'number' ? { weightKg } : {}) }
        return set.range && set.reps.trim() === '' ? { ...base, minReps: set.range.min, maxReps: set.range.max } : { ...base, reps: parseReps(set.reps)! }
      }),
    })),
  }
}

/** What would be saved, for "unsaved changes" (ignores formatting such as "60" vs "60.0"). */
export function draftKey(draft: RoutineDraft): string {
  return JSON.stringify({
    name: normaliseName(draft.name),
    exercises: draft.exercises.map((item) => ({
      itemId: item.itemId,
      exerciseId: item.exerciseId,
      restSeconds: item.restSeconds,
      notes: item.notes.trim() ? item.notes : '',
      sets: item.sets.map((set) => [
        set.setId,
        set.type,
        set.range && set.reps.trim() === '' ? `${set.range.min}-${set.range.max}` : (parseNumber(set.reps) ?? set.reps),
        parseNumber(set.weightKg) ?? set.weightKg.trim(),
      ]),
    })),
  })
}

/** Moves the item at `index` by `step` (−1 up, +1 down). */
export function moveItem<T>(items: readonly T[], index: number, step: -1 | 1): T[] {
  const target = index + step
  if (target < 0 || target >= items.length) return [...items]
  const next = [...items]
  ;[next[index], next[target]] = [next[target]!, next[index]!]
  return next
}

export interface ConventionChange {
  from: { loading: Loading; loadType: LoadType }
  to: { loading: Loading; loadType: LoadType }
}

/**
 * Items of a duplicated routine whose custom exercise now uses another loading convention than the
 * original item (FIT-36): the copied target weights are read under the new convention. The copy
 * keeps the original's order (FIT-34), so items are compared by position.
 */
export function conventionChanges(original: WorkoutRoutine, copy: WorkoutRoutine): Record<string, ConventionChange> {
  const changes: Record<string, ConventionChange> = {}
  copy.exercises.forEach((item, index) => {
    const before = original.exercises[index]
    if (!before || before.exerciseId !== item.exerciseId) return
    if (before.loading !== item.loading || before.loadType !== item.loadType) {
      changes[item.itemId] = { from: { loading: before.loading, loadType: before.loadType }, to: { loading: item.loading, loadType: item.loadType } }
    }
  })
  return changes
}
