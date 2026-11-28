/**
 * Search and filters of the Add Exercise sheet (FIT-37): one list of the catalog and the user's
 * own exercises. Search matches every word of the query against the name, aliases, muscle group
 * and equipment, ignoring case and accents; filters narrow by muscle group and equipment, and all
 * of them combine.
 */
import { EXERCISE_CATALOG, type CatalogExercise, type Equipment, type MuscleGroup } from '@/constants/exercise-catalog'
import { MUSCLE_GROUP_LABELS } from '@/constants/muscles'
import type { CustomExercise } from '@/types/custom-exercise'

export interface LibraryExercise {
  /** `catalog:<id>` or `custom:<id>`: unique across both sources. */
  key: string
  name: string
  group?: MuscleGroup
  equipment?: Equipment
  catalog?: CatalogExercise
  custom?: CustomExercise
}

export interface LibraryFilters {
  query: string
  groups: ReadonlySet<MuscleGroup>
  equipment: ReadonlySet<Equipment>
}

export const EQUIPMENT_LABELS: Readonly<Record<Equipment, string>> = {
  barbell: 'Barbell',
  dumbbell: 'Dumbbell',
  cable: 'Cable',
  machine: 'Machine',
  'smith-machine': 'Smith machine',
  'ez-bar': 'EZ bar',
  kettlebell: 'Kettlebell',
  band: 'Band',
  bodyweight: 'Bodyweight',
  other: 'Other',
}

/** Lower case, accents removed, compatibility forms folded, single spaces. */
export function normaliseSearch(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

export function libraryExercises(custom: readonly CustomExercise[]): LibraryExercise[] {
  return [
    ...custom.map((exercise) => ({
      key: `custom:${exercise.id}`,
      name: exercise.name,
      ...(exercise.muscleGroup ? { group: exercise.muscleGroup } : {}),
      ...(exercise.equipment ? { equipment: exercise.equipment } : {}),
      custom: exercise,
    })),
    ...EXERCISE_CATALOG.map((exercise) => ({ key: `catalog:${exercise.id}`, name: exercise.name, group: exercise.group, equipment: exercise.equipment, catalog: exercise })),
  ]
}

function haystack(exercise: LibraryExercise): string {
  return normaliseSearch(
    [
      exercise.name,
      ...(exercise.catalog?.aliases ?? []),
      exercise.group ? MUSCLE_GROUP_LABELS[exercise.group] : '',
      exercise.equipment ? EQUIPMENT_LABELS[exercise.equipment] : '',
    ].join(' '),
  )
}

/** Exercises matching the query and filters: the user's own first, then the catalog, each by name. */
export function searchExercises(exercises: readonly LibraryExercise[], filters: LibraryFilters): LibraryExercise[] {
  const words = normaliseSearch(filters.query).split(' ').filter(Boolean)
  return exercises
    .filter((exercise) => filters.groups.size === 0 || (exercise.group !== undefined && filters.groups.has(exercise.group)))
    .filter((exercise) => filters.equipment.size === 0 || (exercise.equipment !== undefined && filters.equipment.has(exercise.equipment)))
    .filter((exercise) => {
      if (words.length === 0) return true
      const text = ` ${haystack(exercise)}`
      return words.every((word) => text.includes(` ${word}`))
    })
    .sort((a, b) => Number(Boolean(b.custom)) - Number(Boolean(a.custom)) || a.name.localeCompare(b.name, 'en'))
}

export const isFiltering = (filters: LibraryFilters) => filters.query.trim() !== '' || filters.groups.size > 0 || filters.equipment.size > 0
