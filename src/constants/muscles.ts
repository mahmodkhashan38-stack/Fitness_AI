import type { Loading, LoadType, Muscle, MuscleGroup } from '@/constants/exercise-catalog'

/** Display names of the 23 catalog muscles. A missing or extra muscle fails the typecheck. */
export const MUSCLE_LABELS: Readonly<Record<Muscle, string>> = {
  'upper-chest': 'Upper chest',
  chest: 'Chest',
  'front-delts': 'Front delts',
  'side-delts': 'Side delts',
  'rear-delts': 'Rear delts',
  lats: 'Lats',
  'upper-back': 'Upper back',
  traps: 'Traps',
  'lower-back': 'Lower back',
  biceps: 'Biceps',
  brachialis: 'Brachialis',
  brachioradialis: 'Brachioradialis',
  triceps: 'Triceps',
  'forearm-flexors': 'Forearm flexors',
  'forearm-extensors': 'Forearm extensors',
  abs: 'Abs',
  obliques: 'Obliques',
  'hip-flexors': 'Hip flexors',
  quads: 'Quads',
  hamstrings: 'Hamstrings',
  glutes: 'Glutes',
  adductors: 'Adductors',
  calves: 'Calves',
}

export const MUSCLE_GROUP_LABELS: Readonly<Record<MuscleGroup, string>> = {
  chest: 'Chest',
  back: 'Back',
  shoulders: 'Shoulders',
  biceps: 'Biceps',
  triceps: 'Triceps',
  legs: 'Legs',
  abs: 'Abs',
  forearms: 'Forearms',
}

/**
 * The muscles a muscle-group card highlights (product owner decision, 26 Nov 2026). Presentation
 * only; a test checks that each is a primary muscle of an exercise in that group.
 */
export const MUSCLE_GROUP_MUSCLES: Readonly<Record<MuscleGroup, readonly Muscle[]>> = {
  chest: ['upper-chest', 'chest'],
  back: ['lats', 'upper-back', 'traps', 'lower-back'],
  shoulders: ['front-delts', 'side-delts', 'rear-delts'],
  biceps: ['biceps', 'brachialis'],
  triceps: ['triceps'],
  legs: ['quads', 'hamstrings', 'glutes', 'calves'],
  abs: ['abs', 'obliques'],
  forearms: ['forearm-flexors', 'forearm-extensors', 'brachioradialis'],
}

/** "One side at a time" etc.: shown wherever an exercise's loading matters (FIT-31 conventions). */
export const LOADING_LABELS: Readonly<Record<Loading, string>> = {
  bilateral: 'Both sides together',
  paired: 'One weight in each hand',
  unilateral: 'One side at a time',
}

/** How a set of this exercise is logged (docs/workout-architecture.md, section 9). */
export function loggingConvention(loading: Loading, loadType: LoadType): string {
  if (loading === 'paired') return 'Weight of one dumbbell · reps per arm'
  if (loading === 'unilateral') return loadType === 'bodyweight' ? 'Total weight held · reps per side' : 'Weight per side · reps per side'
  return loadType === 'bodyweight' ? 'Added weight (none for body weight only) · reps' : 'Total weight · reps'
}

/** "Chest, Front delts and Triceps" style list; "none" when empty. */
export function muscleList(muscles: readonly Muscle[]): string {
  const names = muscles.map((muscle) => MUSCLE_LABELS[muscle])
  if (names.length === 0) return 'none'
  if (names.length === 1) return names[0]!
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** Text alternative of a diagram: "Primary: Chest. Secondary: Front delts and Triceps." */
export function describeMuscles(primary: readonly Muscle[], secondary: readonly Muscle[] = []): string {
  const parts = [`Primary: ${muscleList(primary)}.`]
  if (secondary.length > 0) parts.push(`Secondary: ${muscleList(secondary)}.`)
  return parts.join(' ')
}
