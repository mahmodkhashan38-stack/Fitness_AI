import { describe, expect, it } from 'vitest'
import { getCatalogExercise, ROUTINE_LIMITS } from '@/constants/exercise-catalog'
import {
  conventionChanges,
  defaultRest,
  draftFromRoutine,
  draftKey,
  itemFromCatalog,
  itemFromCustom,
  MESSAGES,
  moveItem,
  newSet,
  toRoutineInput,
  validateDraft,
  type RoutineDraft,
} from '@/features/workouts/routine-draft'
import type { WorkoutRoutine } from '@/types/workout-routine'

const bench = getCatalogExercise('chest.barbell-bench-press')!
const pushUp = getCatalogExercise('chest.push-up')!
const draft = (overrides: Partial<RoutineDraft> = {}): RoutineDraft => ({ name: 'Push Day', exercises: [itemFromCatalog(bench)], ...overrides })

describe('new items', () => {
  it('copy the exercise metadata, three 8–12 sets, 90 s rest and fresh API-safe ids', () => {
    const item = itemFromCatalog(bench)
    expect(item).toMatchObject({ source: 'catalog', exerciseId: bench.id, name: bench.name, loading: bench.loading, restSeconds: 90, restTouched: false, notes: '' })
    expect(item.sets).toHaveLength(3)
    expect(item.sets[0]).toMatchObject({ type: 'normal', minReps: '8', maxReps: '12', weightKg: '' })
    const ids = [item.itemId, ...item.sets.map((set) => set.setId)]
    expect(new Set(ids).size).toBe(4)
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]{1,36}$/)
    const custom = itemFromCustom({ id: 'c1', name: 'Fly', loadType: 'external', loading: 'paired', revision: 0, createdAt: '', updatedAt: '' })
    expect(custom).toMatchObject({ source: 'custom', exerciseId: 'c1', loading: 'paired' })
    expect(custom).not.toHaveProperty('muscleGroup')
  })

  it('rest defaults to 60 s when most sets are warm-ups (FIT-38)', () => {
    expect(defaultRest([newSet('warmup'), newSet('warmup'), newSet()])).toBe(60)
    expect(defaultRest([newSet('warmup'), newSet()])).toBe(90)
  })
})

describe('validation (same rules and paths as the API)', () => {
  it('accepts a valid draft, including a bodyweight exercise without weight', () => {
    const body = itemFromCatalog(pushUp)
    expect(validateDraft(draft({ exercises: [itemFromCatalog(bench), body] }))).toEqual({})
    expect(toRoutineInput(draft({ exercises: [body] })).exercises[0]!.sets[0]).not.toHaveProperty('weightKg')
  })

  it.each([
    [{ name: '' }, 'name', MESSAGES.name],
    [{ name: '   ' }, 'name', MESSAGES.name],
    [{ name: 'x'.repeat(61) }, 'name', MESSAGES.name],
    [{ name: 'Day\u0007' }, 'name', MESSAGES.name],
    [{ exercises: [] }, 'exercises', MESSAGES.noExercises],
  ])('%j → %s', (overrides, path, message) => {
    expect(validateDraft(draft(overrides))[path]).toBe(message)
  })

  it('checks every set on its own with field paths', () => {
    const item = itemFromCatalog(bench)
    item.sets = [
      { ...newSet(), minReps: '0' },
      { ...newSet(), minReps: '10', maxReps: '8' },
      { ...newSet(), maxReps: '12.5' },
      { ...newSet(), weightKg: '60.1' },
      { ...newSet(), weightKg: '-5' },
      { ...newSet(), weightKg: '1e2' },
      { ...newSet(), weightKg: '62.5' },
    ]
    const errors = validateDraft(draft({ exercises: [item] }))
    expect(errors).toEqual({
      'exercises.0.sets.0.minReps': MESSAGES.reps,
      'exercises.0.sets.1.maxReps': MESSAGES.repRange,
      'exercises.0.sets.2.maxReps': MESSAGES.reps,
      'exercises.0.sets.3.weightKg': MESSAGES.weightKg,
      'exercises.0.sets.4.weightKg': MESSAGES.weightKg,
      'exercises.0.sets.5.weightKg': MESSAGES.weightKg,
    })
  })

  it('checks rest, notes and the set and exercise limits', () => {
    const item = { ...itemFromCatalog(bench), restSeconds: 7, notes: 'x'.repeat(301) }
    expect(validateDraft(draft({ exercises: [item] }))).toMatchObject({ 'exercises.0.restSeconds': MESSAGES.restSeconds, 'exercises.0.notes': MESSAGES.notes })
    expect(validateDraft(draft({ exercises: [{ ...itemFromCatalog(bench), notes: 'Line one\nLine two' }] }))).toEqual({})
    expect(validateDraft(draft({ exercises: [{ ...itemFromCatalog(bench), sets: [] }] }))['exercises.0.sets']).toBe(MESSAGES.sets)
    const many = Array.from({ length: ROUTINE_LIMITS.exercisesPerWorkout + 1 }, () => itemFromCatalog(bench))
    expect(validateDraft(draft({ exercises: many })).exercises).toBe(MESSAGES.tooManyExercises)
    const heavy = Array.from({ length: 8 }, () => ({ ...itemFromCatalog(bench), sets: Array.from({ length: 19 }, () => newSet()) }))
    expect(validateDraft(draft({ exercises: heavy })).exercises).toBe(MESSAGES.totalSets)
  })
})

describe('request and change tracking', () => {
  const routine: WorkoutRoutine = {
    id: 'r1',
    name: 'Push Day',
    exercises: [
      {
        itemId: 'i1',
        source: 'catalog',
        exerciseId: bench.id,
        name: bench.name,
        muscleGroup: 'chest',
        equipment: 'barbell',
        loadType: 'external',
        loading: 'bilateral',
        restSeconds: 120,
        notes: 'Pause',
        sets: [{ setId: 's1', type: 'warmup', minReps: 10, maxReps: 10, weightKg: 40 }],
      },
    ],
    revision: 2,
    createdAt: '',
    updatedAt: '',
  }

  it('round-trips a stored routine into exactly what the API accepts (no metadata)', () => {
    expect(toRoutineInput(draftFromRoutine(routine))).toEqual({
      name: 'Push Day',
      exercises: [{ itemId: 'i1', source: 'catalog', exerciseId: bench.id, restSeconds: 120, notes: 'Pause', sets: [{ setId: 's1', type: 'warmup', minReps: 10, maxReps: 10, weightKg: 40 }] }],
    })
  })

  it('tracks changes by what would be saved', () => {
    const loaded = draftFromRoutine(routine)
    const key = draftKey(loaded)
    expect(draftKey({ ...loaded, name: ' Push  Day ' })).toBe(key)
    expect(draftKey({ ...loaded, exercises: [{ ...loaded.exercises[0]!, sets: [{ ...loaded.exercises[0]!.sets[0]!, weightKg: '40.0' }] }] })).toBe(key)
    expect(draftKey({ ...loaded, name: 'Pull Day' })).not.toBe(key)
    expect(draftKey({ ...loaded, exercises: [{ ...loaded.exercises[0]!, restSeconds: 90 }] })).not.toBe(key)
  })

  it('moves items within bounds', () => {
    expect(moveItem(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c'])
    expect(moveItem(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b'])
    expect(moveItem(['a', 'b'], 0, -1)).toEqual(['a', 'b'])
  })

  it('finds duplicated items whose loading convention changed (FIT-36)', () => {
    const custom = { ...routine.exercises[0]!, itemId: 'o1', source: 'custom' as const, exerciseId: 'c1', loading: 'paired' as const, equipment: 'dumbbell' as const }
    const original = { ...routine, exercises: [routine.exercises[0]!, custom] }
    const copy = { ...routine, id: 'r2', exercises: [{ ...routine.exercises[0]!, itemId: 'n0' }, { ...custom, itemId: 'n1', loading: 'bilateral' as const }] }
    expect(conventionChanges(original, copy)).toEqual({ n1: { from: { loading: 'paired', loadType: 'external' }, to: { loading: 'bilateral', loadType: 'external' } } })
    expect(conventionChanges(original, { ...copy, exercises: [copy.exercises[0]!, { ...custom, itemId: 'n1' }] })).toEqual({})
  })
})
