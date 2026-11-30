import mongoose, { Types } from 'mongoose'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { JSON_BODY_LIMIT } from '../src/app.js'
import { WorkoutRoutineModel } from '../src/models/workout-routine.js'
import { WorkoutSessionModel } from '../src/models/workout-session.js'
import { EXERCISE_CATALOG } from '../src/workouts/exercise-catalog.js'
import { isValidNotes, WORKOUT_LIMITS } from '../src/workouts/rules.js'
import { startTestDatabase } from './support/mongo.js'

/**
 * Worst-case sizes (FIT-30, updated for the FIT-31 loading field): the largest routine and session the schemas accept, with every
 * string at its maximum length in 3-byte UTF-8 characters (the most bytes per character that
 * the length limits allow) and every number at its longest. Measured, not estimated; the numbers
 * are recorded in docs/workout-architecture.md.
 */

const BODY_LIMIT_BYTES = Number.parseInt(JSON_BODY_LIMIT, 10) * 1024 // express '100kb' = 102 400 bytes
/** Browsers cap the bodies of all in-flight `fetch(…, { keepalive: true })` requests at 64 KiB. */
const KEEPALIVE_LIMIT_BYTES = 64 * 1024

const wide = (length: number) => '一'.repeat(length) // CJK: 1 UTF-16 unit, 3 UTF-8 bytes
const id = (n: number) => `${'x'.repeat(30)}-${String(n).padStart(5, '0')}` // 36 characters
/**
 * New catalog items must exist in the catalog (FIT-31), so the measured documents use its longest
 * id with its own load type and loading. The rules still allow an 80-character id with the longest
 * load type ("bodyweight") and loading ("unilateral"): the slack below adds what such a snapshot
 * would cost, so the limits are checked for the true maximum.
 */
const longest = EXERCISE_CATALOG.reduce((a, b) => (b.id.length > a.id.length ? b : a))
const catalogId = longest.id
const EXERCISES = WORKOUT_LIMITS.exercisesPerWorkout
const SETS_EACH = WORKOUT_LIMITS.setsPerWorkout / EXERCISES
/** Extra JSON bytes per exercise snapshot (exerciseId, loadType, loading at their longest). */
const SNAPSHOT_SLACK = 80 - catalogId.length + ('bodyweight'.length - longest.loadType.length) + ('unilateral'.length - longest.loading.length)
/** Extra bytes per stored or returned `exerciseKey` (carries the id again). */
const KEY_SLACK = 80 - catalogId.length

/**
 * Summary numbers at their longest JSON form (FIT-31 summaries): volume < 4 000 000 kg per exercise
 * (20 × 999.75 × 100 × 2) and < 30 000 000 kg per workout, with up to two decimals; durations < 12 h.
 */
const LONGEST_EXERCISE_SUMMARY = {
  completedSets: 20,
  warmupSets: 20,
  reps: 2000,
  totalReps: 4000,
  volumeKg: 3999999.99,
  maxWeightKg: 999.75,
  maxReps: 100,
  bestE1rmKg: 1399.7,
  activeSetMs: 43_199_999,
  restMs: 43_199_999,
  untimedSets: 20,
}
const LONGEST_SESSION_SUMMARY = {
  durationMs: 43_199_999,
  activeSetMs: 43_199_999,
  restMs: 43_199_999,
  transitionMs: 43_199_999,
  unattributedMs: 43_199_999,
  completedSets: 150,
  warmupSets: 150,
  totalReps: 30000,
  volumeKg: 29999999.99,
  untimedSets: 150,
}
/** Bytes a summary would gain if every number had its longest form. */
const summarySlack = (summary: object | null | undefined, longestForm: Record<string, number>) =>
  Object.entries(longestForm).reduce((sum, [key, value]) => sum + Math.max(0, String(value).length - JSON.stringify((summary as Record<string, unknown>)?.[key] ?? 0).length), 0)

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8')

function worstRoutine(userId: Types.ObjectId) {
  return {
    userId,
    name: wide(60),
    exercises: Array.from({ length: EXERCISES }, (_, e) => ({
      itemId: id(e),
      source: 'catalog' as const,
      exerciseId: catalogId,
      name: wide(60),
      muscleGroup: 'shoulders' as const,
      equipment: 'smith-machine' as const,
      loadType: longest.loadType,
      loading: longest.loading,
      restSeconds: 600,
      notes: wide(WORKOUT_LIMITS.notesMaxLength),
      sets: Array.from({ length: SETS_EACH }, (_, s) => ({ setId: id(1000 + e * 100 + s), type: 'warmup' as const, reps: 100, minReps: 100, maxReps: 100, weightKg: 999.75 })),
    })),
  }
}

function worstSession(userId: Types.ObjectId, status: 'active' | 'completed') {
  const start = new Date(Date.now() - 11 * 60 * 60_000)
  let minute = 0
  const next = () => new Date(start.getTime() + (minute += 1) * 60_000)
  const exercises = Array.from({ length: EXERCISES }, (_, e) => ({
    itemId: id(e),
    source: 'catalog' as const,
    exerciseId: catalogId,
    name: wide(60),
    muscleGroup: 'shoulders' as const,
    equipment: 'smith-machine' as const,
    loadType: longest.loadType,
    loading: longest.loading,
    restSeconds: 600,
    notes: wide(WORKOUT_LIMITS.notesMaxLength),
    // Working sets, so every summary field is filled; one 12-rep set per exercise gives a 1RM estimate.
    sets: Array.from({ length: SETS_EACH }, (_, s) => ({
      setId: id(1000 + e * 100 + s),
      type: 'normal' as const,
      planned: { reps: 100, minReps: 100, maxReps: 100, weightKg: 999.75 },
      weightKg: 999.75,
      reps: s === SETS_EACH - 1 ? 12 : 100,
      startedAt: next(),
      endedAt: next(),
      restTargetSeconds: 600,
      corrected: false, // "false" is one byte longer than "true"
    })),
  }))
  return {
    userId,
    routineId: new Types.ObjectId(),
    routineName: wide(60),
    status,
    startKey: 'k'.repeat(64),
    revision: 999_999,
    startedAt: start,
    timeZone: 'America/Argentina/ComodRivadavia',
    exercises,
    ...(status === 'completed' ? { finishedAt: next() } : {}),
  }
}

let db: Awaited<ReturnType<typeof startTestDatabase>>
beforeAll(async () => {
  db = await startTestDatabase()
})
afterAll(async () => {
  await db.stop()
})

/** JSON with every non-ASCII character written as a \\uXXXX escape (valid JSON some non-browser clients produce). */
const asciiEscapedBytes = (value: unknown) =>
  Buffer.byteLength(JSON.stringify(value).replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`), 'utf8')

describe('JSON encoding cost of the characters the limits allow (FIT-30)', () => {
  it('no allowed character costs more than 3 bytes per counted character in JSON.stringify output', () => {
    // Lengths are counted in UTF-16 code units (String.prototype.length), as the schema does.
    let worst = 0
    let worstChar = ''
    for (let code = 0; code <= 0xffff; code += 1) {
      const char = String.fromCharCode(code)
      if (code >= 0xd800 && code <= 0xdfff) continue // lone surrogates are rejected by the schema
      if (!isValidNotes(char)) continue // control characters other than line breaks are rejected
      const bytes = Buffer.byteLength(JSON.stringify(char), 'utf8') - 2 // without the quotes
      if (bytes > worst) [worst, worstChar] = [bytes, char]
    }
    expect(worst).toBe(3)
    expect(worstChar.codePointAt(0)).toBe(0x0800) // the first 3-byte character
    // Escaped characters cost less: \" and \\ and \n are 2 bytes; astral characters are 4 bytes per 2 code units.
    for (const char of ['"', '\\', '\n', '\u2028', '😀', '𝔸']) {
      expect(Buffer.byteLength(JSON.stringify(char), 'utf8') - 2).toBeLessThanOrEqual(3 * char.length)
    }
  })
})

describe('worst-case workout document and request sizes (FIT-30)', () => {
  it('the largest routine is accepted, and its save request fits the 100 KB body limit', async () => {
    const routine = await WorkoutRoutineModel.create(worstRoutine(new Types.ObjectId()))
    const request = { revision: 0, name: routine.name, exercises: routine.toJSON().exercises }
    const stored = mongoose.mongo.BSON.calculateObjectSize(routine.toObject())
    // eslint-disable-next-line no-console -- the measured sizes are reported on purpose
    console.info(
      `[sizes] routine: save request ${bytes(request)} B JSON (${asciiEscapedBytes(request)} B if all non-ASCII is \\u-escaped), stored ${stored} B BSON (limit ${BODY_LIMIT_BYTES} B; +${SNAPSHOT_SLACK * EXERCISES} B at the longest snapshot values)`,
    )
    expect(bytes(request) + SNAPSHOT_SLACK * EXERCISES).toBeLessThan(BODY_LIMIT_BYTES)
  })

  it('the largest active session is accepted; its autosave request fits 100 KB but not a 64 KiB keepalive request', async () => {
    const session = await WorkoutSessionModel.create(worstSession(new Types.ObjectId(), 'active'))
    const json = session.toJSON()
    const lastSet = json.exercises[0]!.sets[0]!
    const autosave = {
      revision: json.revision,
      // The client sends exercises without the server-derived key and summaries.
      exercises: json.exercises.map((exercise) => {
        const sent: Partial<typeof exercise> = { ...exercise }
        delete sent.summary
        delete sent.exerciseKey
        return sent
      }),
      restTimer: { afterSetId: lastSet.setId, startedAt: lastSet.endedAt, targetSeconds: 600, adjustSeconds: -600, pausedAt: lastSet.endedAt, pausedMs: 43_200_000, dismissedAt: lastSet.endedAt },
    }
    const stored = mongoose.mongo.BSON.calculateObjectSize(session.toObject())
    // eslint-disable-next-line no-console -- the measured sizes are reported on purpose
    console.info(
      `[sizes] active session: autosave request ${bytes(autosave)} B JSON (${asciiEscapedBytes(autosave)} B if all non-ASCII is \\u-escaped), stored ${stored} B BSON (keepalive limit ${KEEPALIVE_LIMIT_BYTES} B; +${SNAPSHOT_SLACK * EXERCISES} B at the longest snapshot values)`,
    )
    // Same text with JSON-escaped quotes and backslashes instead of 3-byte characters is smaller.
    const quoted = JSON.parse(JSON.stringify(autosave).replace(/\u4e00/g, '\\"')) as unknown
    expect(bytes(quoted)).toBeLessThan(bytes(autosave))
    expect(bytes(autosave) + SNAPSHOT_SLACK * EXERCISES).toBeLessThan(BODY_LIMIT_BYTES)
    // Recorded on purpose: the future autosave (WM-11) must not depend on keepalive for a full session.
    expect(bytes(autosave)).toBeGreaterThan(KEEPALIVE_LIMIT_BYTES)
  })

  it('the largest completed session, with its summaries, is accepted and stays far below MongoDB limits', async () => {
    const session = await WorkoutSessionModel.create(worstSession(new Types.ObjectId(), 'completed'))
    const response = session.toJSON()
    const stored = mongoose.mongo.BSON.calculateObjectSize(session.toObject())
    const slack =
      (SNAPSHOT_SLACK + KEY_SLACK) * EXERCISES +
      summarySlack(response.summary, LONGEST_SESSION_SUMMARY) +
      response.exercises.reduce((sum, exercise) => sum + summarySlack(exercise.summary, LONGEST_EXERCISE_SUMMARY), 0)
    // eslint-disable-next-line no-console -- the measured sizes are reported on purpose
    console.info(`[sizes] completed session: response ${bytes(response)} B JSON, stored ${stored} B BSON (+${slack} B JSON at the longest snapshot and summary values)`)
    expect(session.summary).toMatchObject({ completedSets: WORKOUT_LIMITS.setsPerWorkout, warmupSets: 0 })
    expect(session.exercises.every((exercise) => exercise.summary!.bestE1rmKg !== null && exercise.summary!.maxWeightKg === 999.75)).toBe(true)
    expect(stored + (SNAPSHOT_SLACK + KEY_SLACK) * EXERCISES).toBeLessThan(16 * 1024 * 1024)
    expect(bytes(response) + slack).toBeLessThan(BODY_LIMIT_BYTES)
  })

  it('one more set or a longer note than the limits allow is rejected', async () => {
    const tooManySets = worstRoutine(new Types.ObjectId())
    tooManySets.exercises[0]!.sets.push({ ...tooManySets.exercises[0]!.sets[0]!, setId: 'extra' })
    await expect(WorkoutRoutineModel.create(tooManySets)).rejects.toThrow(/at most 150 sets/)
    const longNotes = worstRoutine(new Types.ObjectId())
    longNotes.exercises[0]!.notes = wide(WORKOUT_LIMITS.notesMaxLength + 1)
    await expect(WorkoutRoutineModel.create(longNotes)).rejects.toThrow(/notes/)
  })
})
