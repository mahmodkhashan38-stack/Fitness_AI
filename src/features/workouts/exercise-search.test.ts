import { describe, expect, it } from 'vitest'
import { EXERCISE_CATALOG } from '@/constants/exercise-catalog'
import { isFiltering, libraryExercises, normaliseSearch, searchExercises, type LibraryFilters } from '@/features/workouts/exercise-search'
import type { CustomExercise } from '@/types/custom-exercise'

const custom: CustomExercise[] = [
  { id: 'c1', name: 'Zercher Hold', muscleGroup: 'abs', equipment: 'barbell', loadType: 'external', loading: 'bilateral', revision: 0, createdAt: '', updatedAt: '' },
  { id: 'c2', name: 'Café Curl', loadType: 'external', loading: 'paired', revision: 0, createdAt: '', updatedAt: '' },
]
const all = libraryExercises(custom)
const filters = (overrides: Partial<LibraryFilters> = {}): LibraryFilters => ({ query: '', groups: new Set(), equipment: new Set(), ...overrides })
const names = (list: { name: string }[]) => list.map((entry) => entry.name)

describe('exercise library search', () => {
  it('lists the user’s exercises first, then the whole catalog', () => {
    const results = searchExercises(all, filters())
    expect(results).toHaveLength(EXERCISE_CATALOG.length + 2)
    expect(names(results.slice(0, 2))).toEqual(['Café Curl', 'Zercher Hold'])
    expect(isFiltering(filters())).toBe(false)
  })

  it('matches every word as a prefix, ignoring case and accents, in names, aliases, group and equipment', () => {
    expect(names(searchExercises(all, filters({ query: 'cafe' })))).toEqual(['Café Curl'])
    expect(names(searchExercises(all, filters({ query: 'BENCH barbell' })))).toContain('Barbell Bench Press')
    expect(searchExercises(all, filters({ query: 'ench' }))).toEqual([])
    expect(searchExercises(all, filters({ query: 'abs' })).map((entry) => entry.key)).toContain('custom:c1')
    expect(normaliseSearch('  Ｃａｆé–Curl ')).toBe('cafe curl')
  })

  it('combines search with muscle-group and equipment filters', () => {
    const chestDumbbell = searchExercises(all, filters({ groups: new Set(['chest']), equipment: new Set(['dumbbell']) }))
    expect(chestDumbbell.length).toBeGreaterThan(0)
    expect(chestDumbbell.every((entry) => entry.group === 'chest' && entry.equipment === 'dumbbell')).toBe(true)
    const pressOnly = searchExercises(all, filters({ query: 'press', groups: new Set(['chest']), equipment: new Set(['dumbbell']) }))
    expect(pressOnly.every((entry) => /press/i.test(entry.name) || entry.catalog?.aliases.some((alias) => /press/i.test(alias)))).toBe(true)
    // An exercise without a group never matches a group filter.
    expect(searchExercises(all, filters({ query: 'cafe', groups: new Set(['biceps']) }))).toEqual([])
    expect(isFiltering(filters({ equipment: new Set(['band']) }))).toBe(true)
  })

  it('browsing one group lists its 10 catalog exercises', () => {
    expect(searchExercises(all, filters({ groups: new Set(['back']) })).filter((entry) => entry.catalog)).toHaveLength(10)
  })
})
