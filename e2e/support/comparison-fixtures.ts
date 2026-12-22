import type { ComparisonOptionRoutine, ComparisonWorkout, ExerciseComparison } from '@/types/exercise-comparison'

/**
 * Fixed exercise-comparison answers for the mocked browser tests (FIT-56, FIT-57). The calculations
 * themselves are tested on the server (backend tests) and end to end (e2e-real-stack).
 */
export const BENCH = 'catalog:chest.barbell-bench-press'
export const PUSH_UP = 'catalog:chest.push-up'
const PUSH_DAY = '66a0000000000000000000a1'

export const comparisonRoutines: ComparisonOptionRoutine[] = [
  {
    routineId: PUSH_DAY,
    name: 'Push Day',
    deleted: false,
    lastPerformedAt: '2026-11-24T10:00:00.000Z',
    exercises: [
      { exerciseKey: BENCH, name: 'Barbell Bench Press', inRoutine: true, workouts: 6, lastPerformedAt: '2026-11-24T10:00:00.000Z' },
      { exerciseKey: PUSH_UP, name: 'Push-up', inRoutine: true, workouts: 2, lastPerformedAt: '2026-11-24T10:00:00.000Z' },
    ],
  },
  { routineId: '66a0000000000000000000b2', name: 'Old Legs', deleted: true, lastPerformedAt: '2026-11-01T10:00:00.000Z', exercises: [{ exerciseKey: 'catalog:legs.barbell-back-squat', name: 'Barbell Back Squat', inRoutine: false, workouts: 1, lastPerformedAt: '2026-11-01T10:00:00.000Z' }] },
]

const none = { baselineSessionId: null, maxWeightKg: null, totalReps: null, volumeKg: null, bestE1rmKg: null, sameWeightReps: null }
const noRecords = { maxWeightKg: null, bestE1rmKg: null, volumeKg: null, repsAtWeight: [] }
const e1rm = (w: number, r: number) => Math.round(w * (1 + r / 30) * 10) / 10
const pct = (a: number, b: number) => Math.round(((a - b) / b) * 1000) / 10

const PLAN: { day: string; sets: [number, number, ('normal' | 'warmup')?][] }[] = [
  { day: '2026-10-30', sets: [[70, 8], [70, 8], [70, 7]] },
  { day: '2026-11-03', sets: [[40, 10, 'warmup'], [72.5, 8], [72.5, 7]] },
  { day: '2026-11-08', sets: [[75, 8], [75, 8], [75, 6], [70, 10]] },
  { day: '2026-11-13', sets: [[75, 9], [75, 8]] },
  { day: '2026-11-18', sets: [[77.5, 6]] },
  { day: '2026-11-24', sets: [[40, 10, 'warmup'], [80, 8], [80, 6], [75, 8]] },
]

const BASE: ComparisonWorkout[] = PLAN.map(({ day, sets }, index) => {
  const working = sets.filter(([, , type]) => type !== 'warmup')
  const metrics = {
    maxWeightKg: Math.max(...working.map(([w]) => w)),
    completedSets: working.length,
    totalReps: working.reduce((sum, [, r]) => sum + r, 0),
    volumeKg: working.reduce((sum, [w, r]) => sum + w * r, 0),
    bestE1rmKg: Math.max(...working.map(([w, r]) => e1rm(w, r))),
  }
  return {
    sessionId: `66a0000000000000000000${String(index + 10)}`,
    startedAt: `${day}T10:00:00.000Z`,
    localStartDate: day,
    timeZone: 'UTC',
    routineName: 'Push Day',
    sets: sets.map(([weightKg, reps, type]) => ({ type: type ?? 'normal', weightKg, reps, e1rmKg: type === 'warmup' ? null : e1rm(weightKg, reps) })),
    metrics,
    changes: none,
    records: index === 0 ? { ...noRecords, maxWeightKg: 'initial', bestE1rmKg: 'initial', volumeKg: 'initial' } : index === 2 || index === 5 ? { ...noRecords, maxWeightKg: 'new', bestE1rmKg: 'new' } : index === 3 ? { ...noRecords, maxWeightKg: 'tie', repsAtWeight: [{ weightKg: 75, reps: 9, status: 'new' }] } : noRecords,
  }
})

/** Each workout's changes against the one before it. */
const SIX: ComparisonWorkout[] = BASE.map((rest, index) => {
  const previous = BASE[index - 1]
  if (!previous) return rest
  const m = rest.metrics
  const p = previous.metrics
  return {
    ...rest,
    changes: {
      baselineSessionId: previous.sessionId,
      maxWeightKg: pct(m.maxWeightKg!, p.maxWeightKg!),
      totalReps: pct(m.totalReps!, p.totalReps!),
      volumeKg: pct(m.volumeKg!, p.volumeKg!),
      bestE1rmKg: pct(m.bestE1rmKg!, p.bestE1rmKg!),
      sameWeightReps: index === 3 ? { weightKg: 75, reps: 9, previousReps: 8, percent: 12.5 } : null,
    },
  }
})

export function benchComparison(workouts: number): ExerciseComparison {
  const shown = SIX.slice(-workouts)
  const from = shown[0]!.metrics.bestE1rmKg!
  const to = shown.at(-1)!.metrics.bestE1rmKg!
  const last = SIX[5]!
  return {
    routine: { routineId: PUSH_DAY, name: 'Push Day', deleted: false },
    exerciseKey: BENCH,
    exercise: { name: 'Barbell Bench Press', loadType: 'external', loading: 'bilateral' },
    workouts: shown,
    records: {
      maxWeightKg: { value: 80, sessionId: last.sessionId, startedAt: last.startedAt },
      bestE1rmKg: { value: last.metrics.bestE1rmKg!, sessionId: last.sessionId, startedAt: last.startedAt },
      maxVolumeKg: { value: SIX[2]!.metrics.volumeKg!, sessionId: SIX[2]!.sessionId, startedAt: SIX[2]!.startedAt },
      maxReps: { value: 10, sessionId: SIX[2]!.sessionId, startedAt: SIX[2]!.startedAt },
    },
    strength: shown.length < 2 ? { metric: 'bestE1rmKg', available: false, reason: 'single', from: null, to: null, percent: null } : { metric: 'bestE1rmKg', available: true, reason: null, from, to, percent: pct(to, from) },
    otherConventionWorkouts: 0,
  }
}

export const pushUpComparison: ExerciseComparison = {
  routine: { routineId: PUSH_DAY, name: 'Push Day', deleted: false },
  exerciseKey: PUSH_UP,
  exercise: { name: 'Push-up', loadType: 'bodyweight', loading: 'bilateral' },
  workouts: [
    { ...SIX[4]!, sets: [{ type: 'normal', weightKg: null, reps: 15, e1rmKg: null }], metrics: { maxWeightKg: null, completedSets: 1, totalReps: 15, volumeKg: null, bestE1rmKg: null }, changes: none, records: noRecords },
    {
      ...SIX[5]!,
      sets: [{ type: 'normal', weightKg: null, reps: 18, e1rmKg: null }, { type: 'normal', weightKg: null, reps: 14, e1rmKg: null }],
      metrics: { maxWeightKg: null, completedSets: 2, totalReps: 32, volumeKg: null, bestE1rmKg: null },
      changes: { ...none, baselineSessionId: SIX[4]!.sessionId, totalReps: 113.3, sameWeightReps: { weightKg: null, reps: 18, previousReps: 15, percent: 20 } },
      records: { ...noRecords, repsAtWeight: [{ weightKg: null, reps: 18, status: 'new' }] },
    },
  ],
  records: { maxWeightKg: null, bestE1rmKg: null, maxVolumeKg: null, maxReps: { value: 18, sessionId: SIX[5]!.sessionId, startedAt: SIX[5]!.startedAt } },
  strength: { metric: 'bestE1rmKg', available: false, reason: 'bodyweight', from: null, to: null, percent: null },
  otherConventionWorkouts: 0,
}

/** Answers by `<exerciseKey>|<workouts>`, as the mock API looks them up. */
export const comparisonAnswers = {
  options: comparisonRoutines,
  answers: Object.fromEntries([2, 3, 6].flatMap((n) => [[`${BENCH}|${n}`, benchComparison(n)], [`${PUSH_UP}|${n}`, pushUpComparison]])) as Record<string, ExerciseComparison>,
}
