/**
 * Exercise catalog schema, validation and lookups (FIT-31, WM-2).
 *
 * The data lives in ./exercise-catalog-data.ts. This module types it against the FIT-30 vocabulary
 * (compile time) and validates it again when the module loads (run time), so a bad entry stops the
 * server from starting instead of reaching a routine or a session snapshot.
 */
import { EXERCISE_CATALOG_DATA } from './exercise-catalog-data.js'
import {
  EQUIPMENT,
  isExerciseId,
  isValidName,
  LOAD_TYPES,
  LOADING_MODES,
  loadingProblem,
  MUSCLE_GROUPS,
  type Equipment,
  type Loading,
  type LoadType,
  type MuscleGroup,
} from './rules.js'

/** Bumped when the catalog content changes in a way clients should notice (not for wording edits). */
export const CATALOG_VERSION = 1

export const CATALOG_SIZE = 80
export const EXERCISES_PER_GROUP = 10

/** Individual muscles used for primary and secondary classification. */
export const MUSCLES = [
  'upper-chest',
  'chest',
  'front-delts',
  'side-delts',
  'rear-delts',
  'lats',
  'upper-back',
  'traps',
  'lower-back',
  'biceps',
  'brachialis',
  'brachioradialis',
  'triceps',
  'forearm-flexors',
  'forearm-extensors',
  'abs',
  'obliques',
  'hip-flexors',
  'quads',
  'hamstrings',
  'glutes',
  'adductors',
  'calves',
] as const
export type Muscle = (typeof MUSCLES)[number]

/** Bodyweight exercises: weight is the optional added load; body weight itself never counts (FIT-30). */
export const BODYWEIGHT_EQUIPMENT: readonly Equipment[] = ['bodyweight', 'other']

export const CATALOG_LIMITS = {
  idMaxLength: 80,
  instructionsMaxLength: 200,
  aliasMaxLength: 60,
  aliasesPerExercise: 5,
  primaryMuscles: { min: 1, max: 2 },
  secondaryMuscles: { min: 0, max: 4 },
} as const

/** A movement illustration (recorded in FIT-30 for WM-2); no exercise has one in this release. */
export interface CatalogIllustration {
  readonly src: string
  readonly license: string
  readonly author: string
}

export interface CatalogExercise {
  /** `<group>.<slug>`; permanent. */
  readonly id: string
  readonly name: string
  readonly group: MuscleGroup
  readonly primaryMuscles: readonly Muscle[]
  readonly secondaryMuscles: readonly Muscle[]
  readonly equipment: Equipment
  readonly loadType: LoadType
  readonly instructions: string
  /** How weight and reps are entered and volume counted (rules.ts, loadingConvention). */
  readonly loading: Loading
  /** Extra search terms (lower case). */
  readonly aliases: readonly string[]
  /** Movement illustration reference; optional, and null for every exercise in this release. */
  readonly illustration: CatalogIllustration | null
}

/** Lower case, accents and punctuation removed, single spaces: "Pull-up" and "pull up" match. */
export function normaliseSearchText(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/** Every problem found in a catalog; empty when valid. Messages name the exercise id, never user data. */
export function catalogProblems(catalog: readonly CatalogExercise[]): string[] {
  const problems: string[] = []
  const ids = new Set<string>()
  const terms = new Map<string, string>()
  const perGroup = new Map<string, number>()

  const claimTerm = (term: string, id: string, what: string) => {
    const key = normaliseSearchText(term)
    if (key === '') problems.push(`${id}: empty ${what}`)
    const owner = terms.get(key)
    if (owner !== undefined && owner !== id) problems.push(`${id}: ${what} "${term}" already used by ${owner}`)
    else if (owner === id) problems.push(`${id}: ${what} "${term}" repeats its own name or alias`)
    terms.set(key, id)
  }

  for (const exercise of catalog) {
    const { id } = exercise
    if (!isExerciseId('catalog', id)) problems.push(`${id}: id breaks the FIT-30 catalog id rule`)
    if (id.length > CATALOG_LIMITS.idMaxLength) problems.push(`${id}: id longer than ${CATALOG_LIMITS.idMaxLength}`)
    if (ids.has(id)) problems.push(`${id}: duplicate id`)
    ids.add(id)

    if (!MUSCLE_GROUPS.includes(exercise.group)) problems.push(`${id}: unknown group`)
    if (id.split('.')[0] !== exercise.group) problems.push(`${id}: id prefix does not match group`)
    perGroup.set(exercise.group, (perGroup.get(exercise.group) ?? 0) + 1)

    if (!isValidName(exercise.name) || exercise.name !== exercise.name.trim()) problems.push(`${id}: invalid name`)
    claimTerm(exercise.name, id, 'name')

    const { primaryMuscles: primary, secondaryMuscles: secondary } = exercise
    if (primary.length < CATALOG_LIMITS.primaryMuscles.min || primary.length > CATALOG_LIMITS.primaryMuscles.max) {
      problems.push(`${id}: needs ${CATALOG_LIMITS.primaryMuscles.min}–${CATALOG_LIMITS.primaryMuscles.max} primary muscles`)
    }
    if (secondary.length > CATALOG_LIMITS.secondaryMuscles.max) problems.push(`${id}: too many secondary muscles`)
    const muscles = [...primary, ...secondary]
    if (muscles.some((muscle) => !MUSCLES.includes(muscle))) problems.push(`${id}: unknown muscle`)
    if (new Set(muscles).size !== muscles.length) problems.push(`${id}: muscle listed twice`)

    if (!EQUIPMENT.includes(exercise.equipment)) problems.push(`${id}: unknown equipment`)
    if (!LOAD_TYPES.includes(exercise.loadType)) problems.push(`${id}: unknown load type`)
    if ((exercise.loadType === 'bodyweight') !== BODYWEIGHT_EQUIPMENT.includes(exercise.equipment)) {
      problems.push(`${id}: bodyweight load type and bodyweight/other equipment must go together`)
    }
    const loading = loadingProblem(exercise.loading, exercise.loadType, exercise.equipment)
    if (loading !== null) problems.push(`${id}: ${loading}`)

    const instructions = exercise.instructions
    if (instructions.trim() === '' || instructions !== instructions.trim() || instructions.length > CATALOG_LIMITS.instructionsMaxLength) {
      problems.push(`${id}: instructions must be 1–${CATALOG_LIMITS.instructionsMaxLength} characters`)
    }
    if (exercise.aliases.length > CATALOG_LIMITS.aliasesPerExercise) problems.push(`${id}: too many aliases`)
    for (const alias of exercise.aliases) {
      if (alias !== alias.trim().toLowerCase() || alias.length > CATALOG_LIMITS.aliasMaxLength) problems.push(`${id}: alias must be trimmed lower case`)
      claimTerm(alias, id, 'alias')
    }
    if (exercise.illustration !== null) problems.push(`${id}: illustrations are not part of this release`)
  }

  if (catalog.length !== CATALOG_SIZE) problems.push(`catalog has ${catalog.length} exercises, expected ${CATALOG_SIZE}`)
  for (const group of MUSCLE_GROUPS) {
    const count = perGroup.get(group) ?? 0
    if (count !== EXERCISES_PER_GROUP) problems.push(`group ${group} has ${count} exercises, expected ${EXERCISES_PER_GROUP}`)
  }
  return problems
}

/** Typed here: a value outside the FIT-30 or catalog vocabulary fails the typecheck. */
const CATALOG_ENTRIES: readonly CatalogExercise[] = EXERCISE_CATALOG_DATA

const loadProblems = catalogProblems(CATALOG_ENTRIES)
if (loadProblems.length > 0) {
  throw new Error(`Invalid exercise catalog:\n${loadProblems.join('\n')}`)
}

export const EXERCISE_CATALOG: readonly CatalogExercise[] = Object.freeze(
  CATALOG_ENTRIES.map((exercise) =>
    Object.freeze({
      ...exercise,
      primaryMuscles: Object.freeze([...exercise.primaryMuscles]),
      secondaryMuscles: Object.freeze([...exercise.secondaryMuscles]),
      aliases: Object.freeze([...exercise.aliases]),
    }),
  ),
)

const BY_ID: ReadonlyMap<string, CatalogExercise> = new Map(EXERCISE_CATALOG.map((exercise) => [exercise.id, exercise]))

const SEARCH_INDEX = EXERCISE_CATALOG.map((exercise) => ({
  exercise,
  name: normaliseSearchText(exercise.name),
  terms: [exercise.name, ...exercise.aliases].map(normaliseSearchText),
}))

export function isCatalogExerciseId(id: unknown): id is string {
  return typeof id === 'string' && BY_ID.has(id)
}

export function getCatalogExercise(id: unknown): CatalogExercise | undefined {
  return typeof id === 'string' ? BY_ID.get(id) : undefined
}

export function catalogExercisesByGroup(group: MuscleGroup): CatalogExercise[] {
  return EXERCISE_CATALOG.filter((exercise) => exercise.group === group)
}

/** Longest query accepted; longer input is cut, so search cost stays bounded. */
export const SEARCH_QUERY_MAX_LENGTH = 60

/**
 * Exercises whose name or an alias contains every word of the query, in catalog order, with
 * name-prefix matches first. An empty query matches nothing.
 */
export function searchCatalog(query: string, options: { group?: MuscleGroup } = {}): CatalogExercise[] {
  const words = normaliseSearchText(query.slice(0, SEARCH_QUERY_MAX_LENGTH)).split(' ').filter(Boolean)
  if (words.length === 0) return []
  const phrase = words.join(' ')
  const hits = SEARCH_INDEX.filter(
    ({ exercise, terms }) =>
      (options.group === undefined || exercise.group === options.group) && terms.some((term) => words.every((word) => term.includes(word))),
  )
  return [...hits.filter((hit) => hit.name.startsWith(phrase)), ...hits.filter((hit) => !hit.name.startsWith(phrase))].map((hit) => hit.exercise)
}

/** Counts computed from the data, for reports and tests (never written by hand). */
export function catalogStatistics(catalog: readonly CatalogExercise[] = EXERCISE_CATALOG) {
  const count = <K extends string>(keys: readonly K[], pick: (exercise: CatalogExercise) => readonly K[]) => {
    const totals = Object.fromEntries(keys.map((key) => [key, 0])) as Record<K, number>
    for (const exercise of catalog) for (const key of pick(exercise)) totals[key] += 1
    return totals
  }
  return {
    total: catalog.length,
    byGroup: count(MUSCLE_GROUPS, (exercise) => [exercise.group]),
    byEquipment: count(EQUIPMENT, (exercise) => [exercise.equipment]),
    byLoadType: count(LOAD_TYPES, (exercise) => [exercise.loadType]),
    byLoading: count(LOADING_MODES, (exercise) => [exercise.loading]),
    unilateral: catalog.filter((exercise) => exercise.loading === 'unilateral').length,
    primaryMuscle: count(MUSCLES, (exercise) => exercise.primaryMuscles),
    secondaryMuscle: count(MUSCLES, (exercise) => exercise.secondaryMuscles),
    aliases: catalog.reduce((sum, exercise) => sum + exercise.aliases.length, 0),
    withIllustration: catalog.filter((exercise) => exercise.illustration !== null).length,
  }
}
