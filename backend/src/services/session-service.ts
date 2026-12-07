import { randomUUID } from 'node:crypto'
import mongoose, { Types, type ClientSession } from 'mongoose'
import type { ExerciseSnapshot, PlannedTarget } from '../models/workout-parts.js'
import { WorkoutRoutineModel } from '../models/workout-routine.js'
import { WorkoutSessionModel, type RestTimer, type SessionExercise, type SessionSet, type WorkoutSession } from '../models/workout-session.js'
import { HttpError } from '../utils/http-error.js'
import { isDuplicateKeyError } from '../utils/mongo-errors.js'
import { validationError } from '../utils/validation.js'
import { catalogExerciseIdentity, type ExerciseIdentity } from '../workouts/exercise-snapshot.js'
import { personalRecords, type PersonalRecords } from '../workouts/records.js'
import { routineNotFound } from '../workouts/routine-validation.js'
import { exerciseKey, WORKOUT_LIMITS, type Equipment, type ExerciseSource, type Loading, type LoadType, type MuscleGroup, type SessionStatus, type SetType } from '../workouts/rules.js'
import { sessionNotFound, type AutosaveInput, type CompletedEditInput, type CompleteInput, type SessionItemInput, type StartInput } from '../workouts/session-validation.js'
import { timelineProblems, type ExerciseSummary, type SessionSummary } from '../workouts/timeline.js'
import { lockAccountForWrite } from './account-write-guard.js'
import { identityOf, mapWriteErrors, ownCustomExercises } from './routine-service.js'

/**
 * A user's workout sessions (FIT-39, WM-10). Every query is filtered by the session's user id, so
 * another user's workout is reported exactly like one that doesn't exist (404).
 *
 * - Start, autosave and complete run in a transaction that first calls `lockAccountForWrite`
 *   (account deletion can't leave orphans; concurrent writers conflict and retry), load the
 *   document by `_id` and `userId`, check the `revision`, apply the change and `save()` it, so the
 *   schema's FIT-30/31 rules (snapshots, loading, timeline, summaries) always run.
 * - One active workout per user and start idempotency are enforced by unique indexes; the
 *   duplicate-key errors are mapped to `409 ACTIVE_SESSION_EXISTS` and to the session the start key
 *   already created.
 * - The workout never changes its routine's exercises. Completing it only records the routine's
 *   `lastPerformedAt` (a metadata field, without touching its revision or `updatedAt`).
 * - Exercise metadata and planned targets are server-built. Changing a recorded set (weight, reps,
 *   set type or times) marks it `corrected`; the timeline rules still apply to corrected times
 *   (FIT-52). A running set's start can't be moved.
 * - A finished workout is changed only through `editCompletedSession` (FIT-52, `?status=completed`):
 *   its start, finish, status, time zone and routine never change, and the schema recalculates its
 *   summaries, so history, records, progress and analytics (all read from them) follow.
 */

const EMPTY_WORKOUT_NAME = 'Workout'

export interface PublicSessionSet {
  setId: string
  type: SetType
  planned?: { reps?: number; minReps: number; maxReps: number; weightKg?: number }
  weightKg?: number
  reps?: number
  startedAt?: string
  endedAt?: string
  restTargetSeconds?: number
  corrected: boolean
}

export interface PublicSessionExercise {
  itemId: string
  source: ExerciseSource
  exerciseId: string
  exerciseKey: string
  name: string
  muscleGroup?: MuscleGroup
  equipment?: Equipment
  loadType: LoadType
  loading: Loading
  restSeconds: number
  notes?: string
  sets: PublicSessionSet[]
  summary?: ExerciseSummary
}

export interface PublicRestTimer {
  afterSetId: string
  startedAt: string
  targetSeconds: number
  adjustSeconds: number
  pausedAt?: string
  pausedMs: number
  dismissedAt?: string
}

export interface PublicSession {
  id: string
  routineId: string | null
  routineName: string
  status: SessionStatus
  revision: number
  startedAt: string
  finishedAt?: string
  timeZone: string
  localStartDate: string
  exercises: PublicSessionExercise[]
  restTimer?: PublicRestTimer
  summary?: SessionSummary
  createdAt: string
  updatedAt: string
}

/** What the user did last time, and their records, for one exercise (shown during the workout). */
export interface ExerciseContext {
  exerciseKey: string
  /** The most recent completed workout with this exercise, or null. Only its done sets. */
  previous: {
    sessionId: string
    startedAt: string
    loadType: LoadType
    loading: Loading
    sets: { type: SetType; weightKg?: number; reps: number }[]
  } | null
  /** One entry per load type and loading the exercise was recorded with (records/recordKey). */
  records: PersonalRecords[]
}

export interface SessionResponse {
  session: PublicSession
  /** For the exercises of the session (start and resume). */
  context: ExerciseContext[]
  /** The server's clock, so the client can work out its offset. */
  serverNow: string
}

const iso = (value: Date | null | undefined) => (value instanceof Date ? value.toISOString() : undefined)
const num = (value: number | null | undefined) => (typeof value === 'number' ? value : undefined)

function toPublicPlanned(planned: PlannedTarget): NonNullable<PublicSessionSet['planned']> {
  return {
    ...(typeof planned.reps === 'number' ? { reps: planned.reps } : {}),
    minReps: planned.minReps,
    maxReps: planned.maxReps,
    ...(typeof planned.weightKg === 'number' ? { weightKg: planned.weightKg } : {}),
  }
}

function toPublicSet(set: SessionSet): PublicSessionSet {
  const optional = {
    weightKg: num(set.weightKg),
    reps: num(set.reps),
    startedAt: iso(set.startedAt),
    endedAt: iso(set.endedAt),
    restTargetSeconds: num(set.restTargetSeconds),
  }
  return {
    setId: set.setId,
    type: set.type,
    ...(set.planned ? { planned: toPublicPlanned(set.planned) } : {}),
    ...Object.fromEntries(Object.entries(optional).filter(([, value]) => value !== undefined)),
    corrected: set.corrected === true,
  }
}

function toPublicExercise(exercise: SessionExercise): PublicSessionExercise {
  return {
    itemId: exercise.itemId,
    source: exercise.source,
    exerciseId: exercise.exerciseId,
    exerciseKey: exercise.exerciseKey,
    name: exercise.name,
    ...(exercise.muscleGroup ? { muscleGroup: exercise.muscleGroup } : {}),
    ...(exercise.equipment ? { equipment: exercise.equipment } : {}),
    loadType: exercise.loadType,
    loading: exercise.loading,
    restSeconds: exercise.restSeconds,
    ...(exercise.notes ? { notes: exercise.notes } : {}),
    sets: exercise.sets.map(toPublicSet),
    ...(exercise.summary ? { summary: plainSummary(exercise.summary) } : {}),
  }
}

/** Summaries without Mongoose internals, in a stable key order. */
function plainSummary<T extends object>(summary: T): T {
  const value = (summary as { toObject?: () => T }).toObject?.() ?? summary
  return { ...value }
}

function toPublicRestTimer(timer: RestTimer): PublicRestTimer {
  return {
    afterSetId: timer.afterSetId,
    startedAt: timer.startedAt.toISOString(),
    targetSeconds: timer.targetSeconds,
    adjustSeconds: timer.adjustSeconds,
    ...(timer.pausedAt ? { pausedAt: timer.pausedAt.toISOString() } : {}),
    pausedMs: timer.pausedMs,
    ...(timer.dismissedAt ? { dismissedAt: timer.dismissedAt.toISOString() } : {}),
  }
}

export function toPublicSession(session: WorkoutSession): PublicSession {
  return {
    id: session._id.toString(),
    routineId: session.routineId ? session.routineId.toString() : null,
    routineName: session.routineName,
    status: session.status,
    revision: session.revision,
    startedAt: session.startedAt.toISOString(),
    ...(session.finishedAt ? { finishedAt: session.finishedAt.toISOString() } : {}),
    timeZone: session.timeZone,
    localStartDate: session.localStartDate,
    exercises: session.exercises.map(toPublicExercise),
    ...(session.restTimer ? { restTimer: toPublicRestTimer(session.restTimer) } : {}),
    ...(session.summary ? { summary: plainSummary(session.summary) } : {}),
    createdAt: session.createdAt.toISOString(),
    updatedAt: session.updatedAt.toISOString(),
  }
}

const conflict = (session: WorkoutSession) =>
  new HttpError(409, 'SESSION_REVISION_CONFLICT', 'This workout was changed on another device. Choose which version to keep.', { current: toPublicSession(session) })
const alreadyCompleted = (session: WorkoutSession) =>
  new HttpError(409, 'SESSION_COMPLETED', 'This workout was already finished.', { current: toPublicSession(session) })
const activeExists = (session: WorkoutSession) =>
  new HttpError(409, 'ACTIVE_SESSION_EXISTS', 'You already have a workout in progress. Resume or discard it first.', { current: toPublicSession(session) })

/** Timeline violations as a 400 with per-field messages (they name the rule, never a value). */
function assertTimeline(session: Parameters<typeof timelineProblems>[0], now: Date): void {
  const problems = timelineProblems(session, now)
  if (problems.length === 0) return
  const fields: Record<string, string> = {}
  for (const problem of problems) {
    const split = problem.indexOf(': ')
    const path = problem.slice(0, split)
    fields[path] ??= `${problem.slice(split + 2).replace(/^./, (first) => first.toUpperCase())}.`
  }
  throw validationError(fields)
}

// ---------------------------------------------------------------------------------------------
// Previous performance and records

/**
 * For each exercise key: its most recent completed workout (done sets only) and its records over
 * the whole history (never truncated), grouped by load type and loading.
 */
export async function exerciseContext(userId: Types.ObjectId, keys: readonly string[]): Promise<ExerciseContext[]> {
  const unique = [...new Set(keys)]
  if (unique.length === 0) return []
  const match = { $match: { userId, status: 'completed', 'exercises.exerciseKey': { $in: unique } } }
  const onlyKeys = { $match: { 'exercises.exerciseKey': { $in: unique } } }
  const [latest, records] = await Promise.all([
    WorkoutSessionModel.aggregate<{ _id: string; sessionId: Types.ObjectId; startedAt: Date; exercise: SessionExercise }>([
      match,
      { $sort: { localStartDate: -1, startedAt: -1, _id: -1 } },
      { $project: { startedAt: 1, exercises: { itemId: 1, exerciseKey: 1, loadType: 1, loading: 1, sets: { type: 1, weightKg: 1, reps: 1, endedAt: 1 } } } },
      { $unwind: { path: '$exercises', includeArrayIndex: 'position' } },
      onlyKeys,
      // The first occurrence of the exercise in the latest workout that has it.
      { $sort: { startedAt: -1, _id: -1, position: 1 } },
      { $group: { _id: '$exercises.exerciseKey', sessionId: { $first: '$_id' }, startedAt: { $first: '$startedAt' }, exercise: { $first: '$exercises' } } },
    ]),
    WorkoutSessionModel.aggregate<{ exerciseKey: string; loadType: LoadType; loading: Loading; summary: Pick<ExerciseSummary, 'maxWeightKg' | 'bestE1rmKg' | 'maxReps' | 'volumeKg' | 'totalReps'> }>([
      match,
      { $project: { exercises: { exerciseKey: 1, loadType: 1, loading: 1, summary: { maxWeightKg: 1, bestE1rmKg: 1, maxReps: 1, volumeKg: 1, totalReps: 1 } } } },
      { $unwind: '$exercises' },
      onlyKeys,
      {
        $group: {
          _id: { key: '$exercises.exerciseKey', loadType: '$exercises.loadType', loading: '$exercises.loading' },
          maxWeightKg: { $max: '$exercises.summary.maxWeightKg' },
          bestE1rmKg: { $max: '$exercises.summary.bestE1rmKg' },
          maxReps: { $max: '$exercises.summary.maxReps' },
          volumeKg: { $max: '$exercises.summary.volumeKg' },
          totalReps: { $max: '$exercises.summary.totalReps' },
        },
      },
      {
        $project: {
          _id: 0,
          exerciseKey: '$_id.key',
          loadType: '$_id.loadType',
          loading: '$_id.loading',
          summary: { maxWeightKg: '$maxWeightKg', bestE1rmKg: '$bestE1rmKg', maxReps: '$maxReps', volumeKg: '$volumeKg', totalReps: '$totalReps' },
        },
      },
    ]),
  ])
  const byKey = new Map(latest.map((entry) => [entry._id, entry]))
  const recordList = [...personalRecords(records).values()].sort((a, b) => a.recordKey.localeCompare(b.recordKey))
  return unique.map((key) => {
    const entry = byKey.get(key)
    return {
      exerciseKey: key,
      previous: entry
        ? {
            sessionId: entry.sessionId.toString(),
            startedAt: entry.startedAt.toISOString(),
            loadType: entry.exercise.loadType,
            loading: entry.exercise.loading,
            sets: entry.exercise.sets
              .filter((set) => set.endedAt instanceof Date)
              .map((set) => ({ type: set.type, ...(typeof set.weightKg === 'number' ? { weightKg: set.weightKg } : {}), reps: set.reps ?? 0 })),
          }
        : null,
      records: recordList.filter((record) => record.exerciseKey === key),
    }
  })
}

async function respond(userId: Types.ObjectId, session: WorkoutSession, now = new Date()): Promise<SessionResponse> {
  const pub = toPublicSession(session)
  const context = await exerciseContext(userId, pub.exercises.map((exercise) => exercise.exerciseKey))
  return { session: pub, context, serverNow: now.toISOString() }
}

// ---------------------------------------------------------------------------------------------
// Start

type NewExercise = Omit<SessionExercise, 'exerciseKey' | 'summary'> & { exerciseKey: string }

async function exercisesFromRoutine(userId: Types.ObjectId, routineId: string, session: ClientSession): Promise<{ name: string; exercises: NewExercise[] }> {
  const routine = await WorkoutRoutineModel.findOne({ _id: routineId, userId }).session(session)
  if (!routine) throw routineNotFound()
  const custom = await ownCustomExercises(
    userId,
    routine.exercises.filter((item) => item.source === 'custom').map((item) => item.exerciseId),
    session,
  )
  const unavailable: Record<string, string> = {}
  const exercises = routine.exercises.map((item, e): NewExercise => {
    // Catalog items from the current catalog; custom items from the current custom exercise, or
    // the routine's snapshot when it was deleted (FIT-31).
    const identity: ExerciseIdentity | null = item.source === 'catalog' ? catalogExerciseIdentity(item.exerciseId) : (custom.get(item.exerciseId) ?? identityOf(item))
    if (!identity) unavailable[`exercises.${e}.exerciseId`] = 'This exercise is no longer in the catalog.'
    const built = identity ?? identityOf(item)
    return {
      itemId: randomUUID(),
      ...built,
      exerciseKey: exerciseKey(built.source, built.exerciseId),
      restSeconds: item.restSeconds,
      ...(item.notes ? { notes: item.notes } : {}),
      sets: item.sets.map((set) => ({
        setId: randomUUID(),
        type: set.type,
        // Exact reps (with their FIT-49 mirror) or a pre-FIT-49 range, as the routine has it.
        planned: {
          ...(typeof set.reps === 'number' ? { reps: set.reps } : {}),
          minReps: set.minReps,
          maxReps: set.maxReps,
          ...(typeof set.weightKg === 'number' ? { weightKg: set.weightKg } : {}),
        },
        corrected: false,
      })),
    }
  })
  if (Object.keys(unavailable).length > 0) {
    throw new HttpError(409, 'ROUTINE_EXERCISE_UNAVAILABLE', 'Some exercises in this routine are no longer available. Replace them in the routine, then start it.', {
      fields: unavailable,
    })
  }
  return { name: routine.name, exercises }
}

async function findByStartKey(userId: Types.ObjectId, startKey: string) {
  return WorkoutSessionModel.findOne({ userId, startKey })
}

/**
 * Starts a workout, or returns the one this start key already created (`created: false`). The
 * client's start time is kept when it is within the allowed clock skew of the server's, so the
 * timer the user saw is the one that is stored; otherwise the server's time is used.
 */
export async function startSession(userId: Types.ObjectId, input: StartInput, now = new Date()): Promise<{ created: boolean; response: SessionResponse }> {
  const existing = await findByStartKey(userId, input.startKey)
  if (existing) return { created: false, response: await respond(userId, existing, now) }
  try {
    const created = await mapWriteErrors(() =>
      mongoose.connection.transaction(async (session) => {
        await lockAccountForWrite(userId, session)
        const repeated = await WorkoutSessionModel.findOne({ userId, startKey: input.startKey }).session(session)
        if (repeated) return { doc: repeated, created: false }
        const active = await WorkoutSessionModel.findOne({ userId, status: 'active' }).session(session)
        if (active) throw activeExists(active)
        const plan = input.routineId ? await exercisesFromRoutine(userId, input.routineId, session) : { name: EMPTY_WORKOUT_NAME, exercises: [] }
        const startedAt = Math.abs(input.clientStartedAt.getTime() - now.getTime()) <= WORKOUT_LIMITS.clockSkewMs ? input.clientStartedAt : now
        const [doc] = await WorkoutSessionModel.create(
          [
            {
              userId,
              routineId: input.routineId ? new Types.ObjectId(input.routineId) : null,
              routineName: plan.name,
              status: 'active',
              startKey: input.startKey,
              startedAt,
              timeZone: input.timeZone,
              exercises: plan.exercises,
            },
          ],
          { session },
        )
        return { doc: doc!, created: true }
      }),
    )
    return { created: created.created, response: await respond(userId, created.doc, now) }
  } catch (error) {
    // The unique indexes are the final word when two starts race outside one transaction's view.
    if (!isDuplicateKeyError(error)) throw error
    const repeated = await findByStartKey(userId, input.startKey)
    if (repeated) return { created: false, response: await respond(userId, repeated, now) }
    const active = await WorkoutSessionModel.findOne({ userId, status: 'active' })
    if (active) throw activeExists(active)
    throw error
  }
}

// ---------------------------------------------------------------------------------------------
// Read

export async function getActiveSession(userId: Types.ObjectId, now = new Date()): Promise<SessionResponse | null> {
  const active = await WorkoutSessionModel.findOne({ userId, status: 'active' })
  return active ? respond(userId, active, now) : null
}

export async function getSession(userId: Types.ObjectId, id: string, now = new Date()): Promise<SessionResponse> {
  const session = await WorkoutSessionModel.findOne({ _id: id, userId })
  if (!session) throw sessionNotFound()
  return respond(userId, session, now)
}

// ---------------------------------------------------------------------------------------------
// Autosave

const sameTime = (a: Date | null | undefined, b: Date | null | undefined) => (a instanceof Date ? a.getTime() : null) === (b instanceof Date ? b.getTime() : null)
const same = (a: number | null | undefined, b: number | null | undefined) => (a ?? null) === (b ?? null)

/**
 * The stored exercises for an autosave or a finished-workout edit (FIT-31 identity rules,
 * server-kept planned targets). A recorded set whose weight, reps, type or times change is marked
 * `corrected`; in a finished workout, a set recorded by the edit (added afterwards) is too.
 */
async function buildSessionExercises(userId: Types.ObjectId, items: SessionItemInput[], doc: WorkoutSession, session: ClientSession, mode: 'active' | 'completed' = 'active'): Promise<NewExercise[]> {
  const stored = new Map(doc.exercises.map((exercise) => [exercise.itemId, exercise as ExerciseSnapshot]))
  const storedSets = new Map(doc.exercises.flatMap((exercise) => exercise.sets.map((set) => [set.setId, set] as const)))
  const custom = await ownCustomExercises(
    userId,
    items.filter((item) => item.source === 'custom' && !stored.has(item.itemId)).map((item) => item.exerciseId),
    session,
  )
  const fields: Record<string, string> = {}
  const built = items.map((item, e): NewExercise | undefined => {
    const before = stored.get(item.itemId)
    let identity: ExerciseIdentity | null
    if (before) {
      if (before.source !== item.source || before.exerciseId !== item.exerciseId) {
        fields[`exercises.${e}.exerciseId`] = 'This item already holds another exercise. Add it as a new item.'
        return undefined
      }
      identity = identityOf(before)
    } else {
      identity = item.source === 'catalog' ? catalogExerciseIdentity(item.exerciseId) : (custom.get(item.exerciseId) ?? null)
      if (!identity) {
        fields[`exercises.${e}.exerciseId`] = 'Choose an exercise from the catalog or your own exercises.'
        return undefined
      }
    }
    const sets = item.sets.map((set, s): SessionSet => {
      const path = `exercises.${e}.sets.${s}`
      const previous = storedSets.get(set.setId)
      const recorded = previous?.endedAt instanceof Date
      if (!recorded && previous?.startedAt instanceof Date && set.startedAt !== null && !sameTime(set.startedAt, previous.startedAt)) {
        // A running set may be finished or cancelled (start cleared), not moved.
        fields[`${path}.startedAt`] = 'A running set’s start can’t be changed.'
      }
      // A recorded set may be corrected (FIT-52): its values, type and times; the timeline rules
      // (inside the workout, no overlap, at most 60 minutes) are checked on the whole workout.
      const changed =
        recorded &&
        (!same(set.weightKg, previous.weightKg) || !same(set.reps, previous.reps) || set.type !== previous.type || !sameTime(set.startedAt, previous.startedAt) || !sameTime(set.endedAt, previous.endedAt))
      // A set first recorded while editing a finished workout was added afterwards.
      const addedAfterwards = mode === 'completed' && !recorded && set.endedAt !== null
      const corrected = previous?.corrected === true || changed || addedAfterwards
      return {
        setId: set.setId,
        type: set.type,
        // Planned targets come from the routine at the start and follow their set id; never from the client.
        ...(previous?.planned ? { planned: toPublicPlanned(previous.planned) } : {}),
        ...(set.weightKg !== null ? { weightKg: set.weightKg } : {}),
        ...(set.reps !== null ? { reps: set.reps } : {}),
        ...(set.startedAt ? { startedAt: set.startedAt } : {}),
        ...(set.endedAt ? { endedAt: set.endedAt } : {}),
        ...(set.restTargetSeconds !== null ? { restTargetSeconds: set.restTargetSeconds } : {}),
        corrected,
      }
    })
    return {
      itemId: item.itemId,
      ...identity,
      exerciseKey: exerciseKey(identity.source, identity.exerciseId),
      restSeconds: item.restSeconds,
      ...(item.notes ? { notes: item.notes } : {}),
      sets,
    }
  })
  if (Object.keys(fields).length > 0) throw validationError(fields)
  return built as NewExercise[]
}

/** Same JSON as the response, so "nothing changed" means exactly what the client would see. */
const contentKey = (exercises: readonly SessionExercise[], restTimer: RestTimer | null | undefined) =>
  JSON.stringify({
    // Summaries are calculated by the server (finished workouts), never part of what was sent.
    exercises: exercises.map((exercise) => Object.fromEntries(Object.entries(toPublicExercise(exercise)).filter(([key]) => key !== 'summary'))),
    restTimer: restTimer ? toPublicRestTimer(restTimer) : null,
  })

export interface AutosaveResult {
  revision: number
  updatedAt: string
  serverNow: string
}

/** Replaces the active workout's exercises and rest countdown; `revision` is the one the changes were made to. */
export async function autosaveSession(userId: Types.ObjectId, id: string, input: AutosaveInput, now = new Date()): Promise<AutosaveResult> {
  return mapWriteErrors(() =>
    mongoose.connection.transaction(async (session) => {
      await lockAccountForWrite(userId, session)
      const doc = await WorkoutSessionModel.findOne({ _id: id, userId }).session(session)
      if (!doc) throw sessionNotFound()
      if (doc.status === 'completed') throw alreadyCompleted(doc)
      if (doc.revision !== input.revision) throw conflict(doc)

      const exercises = await buildSessionExercises(userId, input.exercises, doc, session)
      const restTimer = input.restTimer ? { ...input.restTimer } : null
      assertTimeline({ status: 'active', startedAt: doc.startedAt, exercises, restTimer }, now)
      const result = (revision: number, updatedAt: Date) => ({ revision, updatedAt: updatedAt.toISOString(), serverNow: now.toISOString() })
      if (contentKey(exercises as SessionExercise[], restTimer as RestTimer | null) === contentKey(doc.exercises, doc.restTimer)) return result(doc.revision, doc.updatedAt)

      doc.set('exercises', exercises)
      doc.set('restTimer', restTimer)
      doc.revision += 1
      await doc.save({ session })
      return result(doc.revision, doc.updatedAt)
    }),
  )
}

// ---------------------------------------------------------------------------------------------
// Editing a finished workout (FIT-52)

const notCompleted = (session: WorkoutSession) =>
  new HttpError(409, 'SESSION_NOT_COMPLETED', 'This workout isn’t finished yet. Change it in the workout itself.', { current: toPublicSession(session) })

/**
 * Corrects a finished workout's exercises and sets (`revision` is the one the changes were made
 * to). The start, finish, status, time zone and routine never change, nor does the routine's
 * "last performed" date. The schema recalculates the summaries on save, so the history, records,
 * exercise progress, previous performance and weekly analytics (all read from the stored
 * summaries) reflect the correction at once. Nothing changes when the edit changes nothing.
 */
export async function editCompletedSession(userId: Types.ObjectId, id: string, input: CompletedEditInput, now = new Date()): Promise<SessionResponse> {
  const doc = await mapWriteErrors(() =>
    mongoose.connection.transaction(async (session) => {
      await lockAccountForWrite(userId, session)
      const doc = await WorkoutSessionModel.findOne({ _id: id, userId }).session(session)
      if (!doc) throw sessionNotFound()
      if (doc.status !== 'completed') throw notCompleted(doc)
      if (doc.revision !== input.revision) throw conflict(doc)

      const exercises = await buildSessionExercises(userId, input.exercises, doc, session, 'completed')
      assertTimeline({ status: 'completed', startedAt: doc.startedAt, finishedAt: doc.finishedAt, exercises, restTimer: null }, now)
      if (contentKey(exercises as SessionExercise[], null) === contentKey(doc.exercises, null)) return doc

      doc.set('exercises', exercises)
      doc.revision += 1
      await doc.save({ session })
      return doc
    }),
  )
  return respond(userId, doc, now)
}

// ---------------------------------------------------------------------------------------------
// Complete and discard

/**
 * Completes the active workout; the schema calculates the summaries from the stored sets (a
 * summary is never taken from the client). Completing again returns the completed workout.
 */
export async function completeSession(userId: Types.ObjectId, id: string, input: CompleteInput, now = new Date()): Promise<SessionResponse> {
  const doc = await mapWriteErrors(() =>
    mongoose.connection.transaction(async (session) => {
      await lockAccountForWrite(userId, session)
      const doc = await WorkoutSessionModel.findOne({ _id: id, userId }).session(session)
      if (!doc) throw sessionNotFound()
      if (doc.status === 'completed') return doc
      if (doc.revision !== input.revision) throw conflict(doc)

      // The rest countdown ends with the workout.
      assertTimeline({ status: 'completed', startedAt: doc.startedAt, finishedAt: input.finishedAt, exercises: doc.exercises, restTimer: null }, now)
      doc.status = 'completed'
      doc.finishedAt = input.finishedAt
      doc.set('restTimer', null)
      doc.revision += 1
      await doc.save({ session })

      if (doc.routineId) {
        // Only the routine's "last performed" date, never its exercises, revision or updatedAt.
        await WorkoutRoutineModel.updateOne(
          { _id: doc.routineId, userId, $or: [{ lastPerformedAt: { $exists: false } }, { lastPerformedAt: null }, { lastPerformedAt: { $lt: doc.startedAt } }] },
          { $set: { lastPerformedAt: doc.startedAt } },
          { session, timestamps: false },
        )
      }
      return doc
    }),
  )
  return respond(userId, doc, now)
}

/** Discards (deletes) the active workout. A finished workout can't be discarded here. */
export async function discardSession(userId: Types.ObjectId, id: string): Promise<void> {
  const { deletedCount } = await WorkoutSessionModel.deleteOne({ _id: id, userId, status: 'active' })
  if (deletedCount === 1) return
  const completed = await WorkoutSessionModel.findOne({ _id: id, userId, status: 'completed' })
  if (completed) throw alreadyCompleted(completed)
  throw sessionNotFound()
}
