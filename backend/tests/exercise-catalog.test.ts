import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  CATALOG_LIMITS,
  catalogExercisesByGroup,
  catalogProblems,
  catalogStatistics,
  EXERCISE_CATALOG,
  getCatalogExercise,
  isCatalogExerciseId,
  MUSCLES,
  normaliseSearchText,
  searchCatalog,
  type CatalogExercise,
} from '../src/workouts/exercise-catalog.js'
import { CATALOG_EXERCISE_ID_PATTERN, EQUIPMENT, isExerciseId, LOADING_MODES, loadingConvention, MUSCLE_GROUPS, WORKOUT_LIMITS } from '../src/workouts/rules.js'

/**
 * Every id ever shipped. Ids are stored in routines and history, so this list may only grow:
 * renaming or removing an id must fail this test.
 */
const SHIPPED_IDS: Record<string, string[]> = {
  chest: ['barbell-bench-press', 'incline-barbell-press', 'flat-dumbbell-press', 'incline-dumbbell-press', 'machine-chest-press', 'cable-fly', 'low-to-high-cable-fly', 'pec-deck-fly', 'chest-dip', 'push-up'],
  back: ['pull-up', 'lat-pulldown', 'close-grip-lat-pulldown', 'barbell-row', 'one-arm-dumbbell-row', 'seated-cable-row', 'machine-row', 'straight-arm-pulldown', 'back-extension', 'barbell-shrug'],
  shoulders: ['overhead-press', 'seated-dumbbell-press', 'machine-shoulder-press', 'dumbbell-lateral-raise', 'cable-lateral-raise', 'machine-lateral-raise', 'reverse-pec-deck', 'bent-over-reverse-fly', 'face-pull', 'pike-push-up'],
  biceps: ['barbell-curl', 'ez-bar-curl', 'dumbbell-curl', 'hammer-curl', 'incline-dumbbell-curl', 'preacher-curl', 'concentration-curl', 'cable-curl', 'bayesian-cable-curl', 'machine-curl'],
  triceps: ['close-grip-bench-press', 'skull-crusher', 'rope-pushdown', 'straight-bar-pushdown', 'single-arm-cable-pushdown', 'overhead-cable-extension', 'dumbbell-overhead-extension', 'dumbbell-kickback', 'diamond-push-up', 'machine-dip'],
  legs: ['barbell-back-squat', 'leg-press', 'romanian-deadlift', 'bulgarian-split-squat', 'walking-lunge', 'leg-extension', 'seated-leg-curl', 'lying-leg-curl', 'barbell-hip-thrust', 'standing-calf-raise'],
  abs: ['crunch', 'cable-crunch', 'machine-crunch', 'hanging-leg-raise', 'lying-leg-raise', 'ab-wheel-rollout', 'decline-sit-up', 'russian-twist', 'bicycle-crunch', 'pallof-press'],
  forearms: ['barbell-wrist-curl', 'barbell-reverse-wrist-curl', 'behind-the-back-wrist-curl', 'dumbbell-wrist-curl', 'dumbbell-reverse-wrist-curl', 'reverse-curl', 'zottman-curl', 'cable-wrist-curl', 'cable-reverse-curl', 'dumbbell-wrist-pronation'],
}

const byId = (id: string) => {
  const exercise = getCatalogExercise(id)
  if (!exercise) throw new Error(`missing ${id}`)
  return exercise
}

/** A deep, mutable copy for negative validation tests. */
const copy = () => EXERCISE_CATALOG.map((exercise) => ({ ...exercise, aliases: [...exercise.aliases], primaryMuscles: [...exercise.primaryMuscles], secondaryMuscles: [...exercise.secondaryMuscles] })) as CatalogExercise[]
const withChange = (index: number, change: Partial<CatalogExercise>) => {
  const catalog = copy()
  catalog[index] = { ...catalog[index]!, ...change }
  return catalogProblems(catalog)
}

describe('exercise catalog integrity (FIT-31)', () => {
  it('is valid: exactly 80 exercises, 10 per muscle group', () => {
    expect(catalogProblems(EXERCISE_CATALOG)).toEqual([])
    expect(EXERCISE_CATALOG).toHaveLength(80)
    for (const group of MUSCLE_GROUPS) expect(catalogExercisesByGroup(group)).toHaveLength(10)
  })

  it('never renames or removes a shipped id', () => {
    const current = new Set(EXERCISE_CATALOG.map((exercise) => exercise.id))
    for (const [group, slugs] of Object.entries(SHIPPED_IDS)) for (const slug of slugs) expect(current.has(`${group}.${slug}`)).toBe(true)
  })

  it('uses ids that pass the unchanged FIT-30 catalog id rule', () => {
    expect(CATALOG_EXERCISE_ID_PATTERN.source).toBe('^[a-z]+\\.[a-z0-9]+(?:-[a-z0-9]+)*$')
    for (const { id } of EXERCISE_CATALOG) {
      expect(isExerciseId('catalog', id)).toBe(true)
      expect(id.length).toBeLessThanOrEqual(80)
    }
    const longest = Math.max(...EXERCISE_CATALOG.map(({ id }) => id.length))
    expect(longest).toBeLessThan(CATALOG_LIMITS.idMaxLength)
  })

  it('keeps names within the FIT-30 name limit so they can be snapshotted', () => {
    for (const { name } of EXERCISE_CATALOG) expect(name.length).toBeLessThanOrEqual(WORKOUT_LIMITS.nameMaxLength)
  })

  it('applies the approved replacements', () => {
    for (const removed of ['back.barbell-deadlift', 'shoulders.dumbbell-front-raise', 'triceps.bench-dip', 'legs.goblet-squat', 'legs.leg-curl', 'forearms.wrist-roller']) {
      expect(isCatalogExerciseId(removed)).toBe(false)
    }
    expect(byId('back.close-grip-lat-pulldown').equipment).toBe('cable')
    expect(byId('shoulders.machine-lateral-raise').primaryMuscles).toEqual(['side-delts'])
    expect(byId('triceps.single-arm-cable-pushdown').loading).toBe('unilateral')
    expect(byId('legs.seated-leg-curl').name).toBe('Seated Leg Curl')
    expect(byId('legs.lying-leg-curl').name).toBe('Lying Leg Curl')
    expect(byId('forearms.dumbbell-wrist-pronation')).toMatchObject({ primaryMuscles: ['forearm-flexors'], secondaryMuscles: ['brachioradialis'], loading: 'unilateral' })
  })

  it('leaves out assisted, timed and distance exercises', () => {
    const text = EXERCISE_CATALOG.map((exercise) => `${exercise.name} ${exercise.aliases.join(' ')}`.toLowerCase()).join('\n')
    for (const word of ['assisted', 'plank', 'dead hang', 'carry', 'pinch', 'wrist roller', 'seconds', 'distance']) expect(text, word).not.toContain(word)
    expect(EXERCISE_CATALOG.map((exercise) => exercise.id).filter((id) => /plank|dead-hang|carry|pinch|assisted/.test(id))).toEqual([])
  })

  it('has no movement illustrations yet', () => {
    expect(EXERCISE_CATALOG.every((exercise) => exercise.illustration === null)).toBe(true)
  })

  it('pairs the bodyweight load type with bodyweight or other equipment', () => {
    for (const exercise of EXERCISE_CATALOG) {
      expect(exercise.loadType === 'bodyweight', exercise.id).toBe(exercise.equipment === 'bodyweight' || exercise.equipment === 'other')
    }
  })

  it('tells the trainee how to count reps for every paired and unilateral exercise', () => {
    for (const exercise of EXERCISE_CATALOG) {
      if (exercise.loading === 'paired') expect(exercise.instructions, exercise.id).toMatch(/each arm/)
      if (exercise.loading === 'unilateral') expect(exercise.instructions, exercise.id).toMatch(/each (arm|leg|side)|for each leg/)
    }
  })

  it('avoids rigid depth instructions', () => {
    for (const exercise of EXERCISE_CATALOG) expect(exercise.instructions, exercise.id).not.toMatch(/\b(to parallel|below parallel|all the way down|touch the floor|full depth|ass to grass)\b/i)
  })

  it('is deeply frozen', () => {
    expect(Object.isFrozen(EXERCISE_CATALOG)).toBe(true)
    expect(Object.isFrozen(EXERCISE_CATALOG[0])).toBe(true)
    expect(Object.isFrozen(EXERCISE_CATALOG[0]!.aliases)).toBe(true)
  })

  it('keeps the data module free of imports, so the frontend can import the same file', () => {
    const source = readFileSync(new URL('../src/workouts/exercise-catalog-data.ts', import.meta.url), 'utf8')
    expect(source).not.toMatch(/^\s*import\s/m)
    expect(source).not.toMatch(/\brequire\(/)
  })
})

describe('catalog validation rejects bad entries (FIT-31)', () => {
  it.each([
    ['an id that breaks the FIT-30 pattern', { id: 'chest.Barbell_Press' }, /id breaks/],
    ['an id over 80 characters', { id: `chest.${'a'.repeat(75)}` }, /id breaks|longer than/],
    ['an id prefix that is not its group', { id: 'back.barbell-bench-press-2' }, /prefix/],
    ['an unknown muscle', { primaryMuscles: ['pecs' as never] }, /unknown muscle/],
    ['no primary muscle', { primaryMuscles: [] }, /primary muscles/],
    ['a muscle listed twice', { secondaryMuscles: ['chest'] }, /twice/],
    ['unknown equipment', { equipment: 'trx' as never }, /unknown equipment/],
    ['bodyweight load on a barbell', { loadType: 'bodyweight' }, /must go together/],
    ['unknown loading', { loading: 'double' as never }, /loading must be/],
    ['paired loading on a barbell', { loading: 'paired' }, /paired loading needs dumbbells/],
    ['paired loading on a bodyweight exercise', { loading: 'paired', loadType: 'bodyweight', equipment: 'bodyweight' }, /paired loading needs an external load/],
    ['instructions over 200 characters', { instructions: 'x'.repeat(201) }, /instructions/],
    ['empty instructions', { instructions: '' }, /instructions/],
    ['an upper-case alias', { aliases: ['Bench'] }, /alias must/],
    ['an illustration', { illustration: { src: 'bench.svg', license: 'CC0', author: 'x' } }, /illustrations/],
    ['a control character in the name', { name: 'Bench\u0000Press' }, /invalid name/],
  ] satisfies [string, Partial<CatalogExercise>, RegExp][])('%s', (_label, change, message) => {
    expect(withChange(0, change).join('\n')).toMatch(message)
  })

  it('rejects duplicate ids, names and aliases, ignoring case and punctuation', () => {
    expect(withChange(1, { id: EXERCISE_CATALOG[0]!.id }).join('\n')).toMatch(/duplicate id/)
    expect(withChange(1, { name: 'barbell bench-press' }).join('\n')).toMatch(/already used/)
    expect(withChange(1, { aliases: ['flat bench press'] }).join('\n')).toMatch(/already used/)
  })

  it('rejects a catalog that is not 10 per group', () => {
    const catalog = copy()
    catalog.pop()
    expect(catalogProblems(catalog).join('\n')).toMatch(/expected 80[\s\S]*forearms has 9/)
  })
})

describe('weight, repetition and volume conventions (FIT-31)', () => {
  it('gives every exercise exactly one convention', () => {
    for (const exercise of EXERCISE_CATALOG) {
      expect(LOADING_MODES, exercise.id).toContain(exercise.loading)
      expect(loadingConvention(exercise.loading, exercise.loadType).volumeFactor, exercise.id).toBeGreaterThan(0)
    }
  })

  it('counts each implement and each side exactly once', () => {
    const convention = (id: string) => loadingConvention(byId(id).loading, byId(id).loadType)
    const volume = (id: string, weightKg: number, reps: number) => weightKg * reps * convention(id).volumeFactor
    // Bilateral: the bar carries all the load, reps are counted once.
    expect(volume('back.barbell-row', 60, 10)).toBe(600)
    // Paired: one 15 kg dumbbell per hand, 10 curls per arm = 2 × 15 × 10.
    expect(volume('biceps.dumbbell-curl', 15, 10)).toBe(300)
    // Alternating curls are entered the same way (10 per arm), so they are not counted as 20 reps.
    expect(convention('biceps.dumbbell-curl')).toEqual({ weight: 'per-implement', reps: 'per-arm', volumeFactor: 2, totalRepsFactor: 1 })
    // Unilateral: 30 kg, 10 reps with each arm = 2 × 30 × 10, the same work as a 60 kg two-arm row.
    expect(volume('back.one-arm-dumbbell-row', 30, 10)).toBe(600)
    // One dumbbell held in both hands is bilateral: its weight is not doubled.
    expect(volume('triceps.dumbbell-overhead-extension', 30, 10)).toBe(300)
    // Bodyweight unilateral: 20 kg held in total, 8 reps per leg; body weight never counts.
    expect(volume('legs.bulgarian-split-squat', 20, 8)).toBe(320)
    expect(volume('chest.push-up', 0, 20)).toBe(0)
  })

  it('uses paired loading only for two dumbbells or two cable handles', () => {
    for (const exercise of EXERCISE_CATALOG.filter((item) => item.loading === 'paired')) expect(['dumbbell', 'cable']).toContain(exercise.equipment)
  })

  it('gives the dumbbell curl one unambiguous convention', () => {
    const curl = byId('biceps.dumbbell-curl')
    expect(curl).toMatchObject({ equipment: 'dumbbell', loading: 'paired', loadType: 'external' })
    expect(curl.instructions).toMatch(/Count the reps completed by each arm/)
  })
})

describe('catalog lookups and search (FIT-31)', () => {
  it('looks exercises up by id only', () => {
    expect(getCatalogExercise('chest.barbell-bench-press')?.name).toBe('Barbell Bench Press')
    for (const value of ['Chest.barbell-bench-press', ' chest.barbell-bench-press', 'catalog:chest.barbell-bench-press', 'toString', '__proto__', 42, null, undefined, {}]) {
      expect(isCatalogExerciseId(value)).toBe(false)
      expect(getCatalogExercise(value)).toBeUndefined()
    }
  })

  it('normalises case, accents and punctuation', () => {
    expect(normaliseSearchText('  Pull-Up ')).toBe('pull up')
    expect(normaliseSearchText('Café  Fly!')).toBe('cafe fly')
  })

  it('finds exercises by name, alias and partial words', () => {
    const ids = (query: string) => searchCatalog(query).map((exercise) => exercise.id)
    expect(ids('rdl')).toEqual(['legs.romanian-deadlift'])
    expect(ids('pullup')).toEqual(['back.pull-up'])
    expect(ids('pull up')[0]).toBe('back.pull-up')
    expect(ids('OHP')).toEqual(['shoulders.overhead-press'])
    expect(ids('leg curl')).toEqual(expect.arrayContaining(['legs.seated-leg-curl', 'legs.lying-leg-curl']))
    expect(ids('skull')).toEqual(['triceps.skull-crusher'])
    expect(ids('bench')[0]).toBe('chest.barbell-bench-press')
  })

  it('filters by group and ignores empty or oversized queries safely', () => {
    expect(searchCatalog('curl', { group: 'forearms' }).every((exercise) => exercise.group === 'forearms')).toBe(true)
    expect(searchCatalog('   ')).toEqual([])
    expect(searchCatalog('!!!')).toEqual([])
    expect(searchCatalog('curl '.repeat(10_000)).length).toBeGreaterThan(0)
  })

  it('reports statistics computed from the data', () => {
    const stats = catalogStatistics()
    const sum = (values: Record<string, number>) => Object.values(values).reduce((a, b) => a + b, 0)
    expect(stats.total).toBe(80)
    expect(sum(stats.byGroup)).toBe(80)
    expect(sum(stats.byEquipment)).toBe(80)
    expect(sum(stats.byLoadType)).toBe(80)
    expect(sum(stats.byLoading)).toBe(80)
    expect(stats.unilateral).toBe(EXERCISE_CATALOG.filter((exercise) => exercise.loading === 'unilateral').length)
    expect(Object.keys(stats.byEquipment)).toEqual([...EQUIPMENT])
    expect(Object.keys(stats.primaryMuscle)).toEqual([...MUSCLES])
    expect(stats.withIllustration).toBe(0)
  })
})
