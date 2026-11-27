import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import * as catalog from '../src/workouts/exercise-catalog.js'
import * as rules from '../src/workouts/rules.js'
import * as vocabulary from '../src/workouts/vocabulary.js'

/** FIT-32: the catalog vocabulary is shared with the frontend through an import-free module. */
describe('catalog vocabulary module', () => {
  it('has no imports, so the frontend can import it without backend runtime code', () => {
    for (const file of ['vocabulary.ts', 'exercise-catalog-data.ts']) {
      const source = readFileSync(new URL(`../src/workouts/${file}`, import.meta.url), 'utf8')
      expect(source, file).not.toMatch(/^\s*import[\s{*'"]/m)
      expect(source, file).not.toMatch(/^\s*export\s[^\n]*\sfrom\s+['"]/m)
      expect(source, file).not.toMatch(/\b(require|import)\(/)
    }
  })

  it('is re-exported unchanged by rules.ts and exercise-catalog.ts', () => {
    expect(rules.MUSCLE_GROUPS).toBe(vocabulary.MUSCLE_GROUPS)
    expect(rules.EQUIPMENT).toBe(vocabulary.EQUIPMENT)
    expect(rules.LOAD_TYPES).toBe(vocabulary.LOAD_TYPES)
    expect(rules.LOADING_MODES).toBe(vocabulary.LOADING_MODES)
    expect(catalog.MUSCLES).toBe(vocabulary.MUSCLES)
  })

  it('keeps the approved values', () => {
    expect(vocabulary.MUSCLE_GROUPS).toEqual(['chest', 'back', 'shoulders', 'biceps', 'triceps', 'legs', 'abs', 'forearms'])
    expect(vocabulary.LOADING_MODES).toEqual(['bilateral', 'paired', 'unilateral'])
    expect(vocabulary.LOAD_TYPES).toEqual(['external', 'bodyweight'])
    expect(vocabulary.EQUIPMENT).toHaveLength(10)
    expect(vocabulary.MUSCLES).toHaveLength(23)
  })
})
