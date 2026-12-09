import { describe, expect, it } from 'vitest'
import {
  addExercises,
  addSet,
  canReplace,
  cancelSet,
  changeRest,
  correctSetTimes,
  editSetValues,
  exerciseSummary,
  finishSet,
  finishTime,
  logSet,
  moveExercise,
  newRecords,
  nextSetIndex,
  prepareFinish,
  removeExercise,
  removeSet,
  replaceExercise,
  runningSet,
  sameContent,
  setSetType,
  startSet,
  suggestedValues,
  toAutosave,
} from '@/features/workouts/session/session-state'
import type { ExerciseContext, SessionExercise, WorkoutSession } from '@/types/workout-session'

const T = Date.parse('2026-11-28T10:00:00.000Z')
const at = (minutes: number) => new Date(T + minutes * 60_000).toISOString()
const now = (minutes: number) => T + minutes * 60_000

const exercise = (overrides: Partial<SessionExercise> = {}): SessionExercise => ({
  itemId: 'bench',
  source: 'catalog',
  exerciseId: 'chest.barbell-bench-press',
  exerciseKey: 'catalog:chest.barbell-bench-press',
  name: 'Barbell Bench Press',
  loadType: 'external',
  loading: 'bilateral',
  restSeconds: 90,
  sets: [
    { setId: 'b1', type: 'normal', planned: { reps: 8, minReps: 8, maxReps: 8, weightKg: 60 }, corrected: false },
    { setId: 'b2', type: 'normal', planned: { minReps: 6, maxReps: 10 }, corrected: false },
  ],
  ...overrides,
})

const session = (overrides: Partial<WorkoutSession> = {}): WorkoutSession => ({
  id: 'w1',
  routineId: 'r1',
  routineName: 'Push Day',
  status: 'active',
  revision: 3,
  startedAt: at(0),
  timeZone: 'UTC',
  localStartDate: '2026-11-28',
  exercises: [
    exercise(),
    exercise({ itemId: 'curl', exerciseId: 'biceps.dumbbell-curl', exerciseKey: 'catalog:biceps.dumbbell-curl', name: 'Dumbbell Curl', loading: 'paired', restSeconds: 60, sets: [{ setId: 'c1', type: 'normal', corrected: false }] }),
  ],
  createdAt: at(0),
  updatedAt: at(0),
  ...overrides,
})

const ok = <T extends { ok: boolean }>(result: T) => {
  if (!result.ok) throw new Error(`refused: ${JSON.stringify(result)}`)
  return (result as unknown as { session: WorkoutSession }).session
}

describe('the set flow', () => {
  it('start → finish records values, times and the rest target, and starts the countdown', () => {
    let s = ok(startSet(session(), 0, 0, now(1)))
    expect(runningSet(s)).toEqual({ exercise: 0, set: 0 })
    s = ok(finishSet(s, 0, 0, { weightKg: 60, reps: 8 }, now(2)))
    expect(s.exercises[0]!.sets[0]).toMatchObject({ weightKg: 60, reps: 8, startedAt: at(1), endedAt: at(2), restTargetSeconds: 90 })
    expect(s.restTimer).toEqual({ afterSetId: 'b1', startedAt: at(2), targetSeconds: 90, adjustSeconds: 0, pausedMs: 0 })
    // Starting the next set ends the countdown.
    s = ok(startSet(s, 0, 1, now(3.5)))
    expect(s.restTimer?.dismissedAt).toBe(at(3.5))
  })

  it('never two running sets; never a start before an earlier set ended (a clock that went back)', () => {
    const s = ok(startSet(session(), 0, 0, now(5)))
    expect(startSet(s, 1, 0, now(6))).toEqual({ ok: false, problem: 'another-set-running' })
    expect(logSet(s, 1, 0, { reps: 5 }, now(6))).toEqual({ ok: false, problem: 'another-set-running' })
    const finished = ok(finishSet(s, 0, 0, { reps: 8 }, now(6)))
    const back = ok(startSet(finished, 0, 1, now(4)))
    expect(back.exercises[0]!.sets[1]!.startedAt).toBe(at(6))
  })

  it('a set left running ends at the 60-minute limit; a running set can be cancelled', () => {
    const s = ok(startSet(session(), 0, 0, now(1)))
    expect(ok(finishSet(s, 0, 0, { reps: 8 }, now(200))).exercises[0]!.sets[0]!.endedAt).toBe(at(61))
    expect(cancelSet(s, 0, 0).exercises[0]!.sets[0]!.startedAt).toBeUndefined()
  })

  it('logs a set without the timer (end only) and corrects recorded values without touching times', () => {
    let s = ok(logSet(session(), 1, 0, { weightKg: 12, reps: 10 }, now(3)))
    expect(s.exercises[1]!.sets[0]).toMatchObject({ endedAt: at(3), reps: 10, weightKg: 12 })
    expect(s.exercises[1]!.sets[0]!.startedAt).toBeUndefined()
    s = editSetValues(s, 1, 0, { reps: 9, weightKg: null })
    expect(s.exercises[1]!.sets[0]).toMatchObject({ endedAt: at(3), reps: 9 })
    expect(s.exercises[1]!.sets[0]!.weightKg).toBeUndefined()
    // A done set always keeps its reps.
    expect(editSetValues(s, 1, 0, { reps: null })).toBe(s)
  })

  it('suggests the entered values, then the plan, then last time, then the previous set', () => {
    const context: ExerciseContext = { exerciseKey: 'x', previous: { sessionId: 'p', startedAt: at(-10_000), loadType: 'external', loading: 'bilateral', sets: [{ type: 'normal', weightKg: 55, reps: 9 }, { type: 'normal', weightKg: 57.5, reps: 7 }] }, records: [] }
    const bench = exercise()
    expect(suggestedValues(bench, 0, context)).toEqual({ weightKg: 60, reps: 8 })
    expect(suggestedValues(bench, 1, context)).toEqual({ weightKg: 57.5, reps: 7 })
    expect(suggestedValues(bench, 1, undefined)).toEqual({ reps: 6 })
    const entered = editSetValues(session(), 0, 1, { weightKg: 70, reps: 5 }).exercises[0]!
    expect(suggestedValues(entered, 1, context)).toEqual({ weightKg: 70, reps: 5 })
  })

  it('finds the next set: the running one, else the first not done', () => {
    let s = ok(logSet(session(), 0, 0, { reps: 8 }, now(1)))
    expect(nextSetIndex(s.exercises[0]!)).toBe(1)
    s = ok(logSet(s, 0, 1, { reps: 8 }, now(2)))
    expect(nextSetIndex(s.exercises[0]!)).toBe(-1)
  })
})

describe('editing the workout', () => {
  it('adds a set like the last one and removes sets (also the one the countdown follows)', () => {
    let s = editSetValues(session(), 0, 1, { weightKg: 65, reps: 6 })
    s = addSet(s, 0)
    expect(s.exercises[0]!.sets[2]).toMatchObject({ type: 'normal', weightKg: 65, reps: 6, corrected: false })
    expect(s.exercises[0]!.sets[2]!.planned).toBeUndefined()
    s = ok(logSet(s, 0, 0, { reps: 8 }, now(1)))
    s = removeSet(s, 0, 0)
    expect(s.restTimer).toBeUndefined()
    expect(s.exercises[0]!.sets.map((set) => set.setId)).toEqual(['b2', s.exercises[0]!.sets[1]!.setId])
  })

  it('replaces an exercise that has no recorded sets (sets and planned targets kept), reorders and removes', () => {
    const s = session()
    const replacement = exercise({ itemId: 'press', exerciseId: 'chest.flat-dumbbell-press', name: 'Flat Dumbbell Press', loading: 'paired', sets: [] })
    const replaced = replaceExercise(s, 0, replacement)
    expect(replaced.exercises[0]).toMatchObject({ itemId: 'press', name: 'Flat Dumbbell Press', restSeconds: 90 })
    expect(replaced.exercises[0]!.sets.map((set) => [set.setId, set.planned?.reps])).toEqual([
      ['b1', 8],
      ['b2', undefined],
    ])
    const recorded = ok(logSet(s, 0, 0, { reps: 8 }, now(1)))
    expect(canReplace(recorded.exercises[0]!)).toBe(false)
    expect(replaceExercise(recorded, 0, replacement)).toBe(recorded)
    expect(moveExercise(s, 0, 1).exercises.map((entry) => entry.itemId)).toEqual(['curl', 'bench'])
    expect(moveExercise(s, 0, -1)).toBe(s)
    expect(removeExercise(s, 1).exercises).toHaveLength(1)
  })

  it('never goes over 30 exercises', () => {
    const many = Array.from({ length: 40 }, (_, n) => exercise({ itemId: `x${n}`, sets: [] }))
    expect(addExercises(session(), many).exercises).toHaveLength(30)
  })

  it('rest controls go through the countdown', () => {
    const s = ok(logSet(session(), 0, 0, { reps: 8 }, now(1)))
    expect(changeRest(s, 'plus', now(1.5)).restTimer?.adjustSeconds).toBe(15)
    expect(changeRest(s, 'pause', now(1.5)).restTimer?.pausedAt).toBe(at(1.5))
    expect(changeRest(s, 'skip', now(1.5)).restTimer?.dismissedAt).toBe(at(1.5))
    expect(changeRest(session(), 'skip', now(1))).toEqual(session())
  })
})

describe('corrections of recorded sets (FIT-52)', () => {
  it('changes a set’s type: a done set is marked corrected, a set still to do is not, a running set keeps its type', () => {
    let s = ok(logSet(session(), 0, 0, { weightKg: 60, reps: 8 }, now(2)))
    s = setSetType(s, 0, 0, 'warmup')
    expect(s.exercises[0]!.sets[0]).toMatchObject({ type: 'warmup', corrected: true })
    s = setSetType(s, 0, 1, 'warmup')
    expect(s.exercises[0]!.sets[1]).toMatchObject({ type: 'warmup', corrected: false })
    expect(setSetType(s, 0, 1, 'warmup')).toBe(s)
    const running = ok(startSet(session(), 1, 0, now(1)))
    expect(setSetType(running, 1, 0, 'warmup')).toBe(running)
  })

  it('corrects a done set’s times (timed or untimed), marks it corrected and moves the countdown that follows it', () => {
    let s = ok(startSet(session(), 0, 0, now(1)))
    s = ok(finishSet(s, 0, 0, { weightKg: 60, reps: 8 }, now(2)))
    expect(s.restTimer?.startedAt).toBe(at(2))
    s = correctSetTimes(s, 0, 0, { startedAt: at(0.5), endedAt: at(1.5) })
    expect(s.exercises[0]!.sets[0]).toMatchObject({ startedAt: at(0.5), endedAt: at(1.5), reps: 8, corrected: true })
    // Rest begins when the set ends: the countdown starts at the corrected end.
    expect(s.restTimer).toMatchObject({ afterSetId: 'b1', startedAt: at(1.5) })
    // Without a start, the set is untimed.
    s = correctSetTimes(s, 0, 0, { startedAt: null, endedAt: at(1.5) })
    expect(s.exercises[0]!.sets[0]!.startedAt).toBeUndefined()
    // Same times: nothing changes; a set not done can't be corrected.
    expect(correctSetTimes(s, 0, 0, { startedAt: null, endedAt: at(1.5) })).toBe(s)
    expect(correctSetTimes(s, 0, 1, { startedAt: null, endedAt: at(3) })).toBe(s)
  })

  it('drops a countdown that was already skipped when its set’s end is corrected (recorded rest comes from set times)', () => {
    let s = ok(logSet(session(), 0, 0, { reps: 8 }, now(2)))
    s = changeRest(s, 'skip', now(2.5))
    expect(s.restTimer?.dismissedAt).toBe(at(2.5))
    s = correctSetTimes(s, 0, 0, { startedAt: at(2.4), endedAt: at(2.8) })
    expect(s.restTimer).toBeUndefined()
    expect(toAutosave(s).restTimer).toBeNull()
  })
})

describe('finishing and syncing', () => {
  it('clears a running set and the countdown; the finish time is never before the last set nor over 12 hours', () => {
    let s = ok(logSet(session(), 0, 0, { reps: 8 }, now(30)))
    s = ok(startSet(s, 0, 1, now(31)))
    const prepared = prepareFinish(s, now(32))
    expect(runningSet(prepared)).toBeNull()
    expect(prepared.restTimer?.dismissedAt).toBeDefined()
    expect(finishTime(prepared, now(10))).toBe(at(30))
    expect(finishTime(prepared, now(40))).toBe(at(40))
    expect(finishTime(prepared, now(15 * 60))).toBe(at(12 * 60))
  })

  it('sends only what the client owns, and compares copies by content', () => {
    const s = ok(logSet(session(), 0, 0, { weightKg: 60, reps: 8 }, now(1)))
    const body = toAutosave(s)
    expect(body.revision).toBe(3)
    expect(JSON.stringify(body)).not.toMatch(/"name"|"planned"|"corrected"|"loading"|"summary"/)
    expect(body.exercises[0]!.sets[0]).toEqual({ setId: 'b1', type: 'normal', weightKg: 60, reps: 8, endedAt: at(1), restTargetSeconds: 90 })
    expect(sameContent(s, { ...s, revision: 9, updatedAt: at(5) })).toBe(true)
    expect(sameContent(s, editSetValues(s, 0, 0, { reps: 7 }))).toBe(false)
  })
})

describe('exercise summary', () => {
  it('matches the server: working sets only, loading factors, rest between this exercise’s sets', () => {
    let s = session()
    s = ok(startSet(s, 0, 0, now(1)))
    s = ok(finishSet(s, 0, 0, { weightKg: 60, reps: 8 }, now(2)))
    s = ok(startSet(s, 0, 1, now(4)))
    s = ok(finishSet(s, 0, 1, { weightKg: 62.5, reps: 6 }, now(5)))
    s = ok(startSet(s, 1, 0, now(7)))
    s = ok(finishSet(s, 1, 0, { weightKg: 12, reps: 10 }, now(8)))
    expect(exerciseSummary(s, 0)).toMatchObject({ completedSets: 2, reps: 14, totalReps: 14, volumeKg: 855, maxWeightKg: 62.5, activeSetMs: 120_000, restMs: 120_000, untimedSets: 0 })
    // Paired: volume ×2, reps per arm; the move from bench to curls is a transition, not rest.
    expect(exerciseSummary(s, 1)).toMatchObject({ completedSets: 1, totalReps: 10, volumeKg: 240, restMs: 0 })
  })

  it('flags records beaten against the records loaded at the start', () => {
    const bench = exercise()
    const summary = { completedSets: 1, warmupSets: 0, reps: 8, totalReps: 8, volumeKg: 520, maxWeightKg: 65, maxReps: 8, bestE1rmKg: 82.3, activeSetMs: 0, restMs: 0, untimedSets: 0 }
    const context: ExerciseContext = { exerciseKey: bench.exerciseKey, previous: null, records: [{ recordKey: 'k', exerciseKey: bench.exerciseKey, loadType: 'external', loading: 'bilateral', maxWeightKg: 60, bestE1rmKg: 90, maxReps: 8 }] }
    expect(newRecords(bench, summary, context)).toEqual({ maxWeightKg: true, bestE1rmKg: false, maxReps: false })
    // No history yet: nothing to beat.
    expect(newRecords(bench, summary, undefined)).toEqual({ maxWeightKg: false, bestE1rmKg: false, maxReps: false })
  })
})
