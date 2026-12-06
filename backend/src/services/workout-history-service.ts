import mongoose, { Types } from 'mongoose'
import { WorkoutRoutineModel } from '../models/workout-routine.js'
import { WorkoutSessionModel, type SessionExercise } from '../models/workout-session.js'
import { HttpError } from '../utils/http-error.js'
import { validationError } from '../utils/validation.js'
import {
  exerciseSeries,
  exerciseWeeks,
  mondayOf,
  rangeWeeks,
  weeklySummary,
  type ExerciseSeries,
  type ExerciseSessionSource,
  type ExerciseWeek,
  type WeekRange,
  type WeeklySummaryRow,
} from '../workouts/analytics.js'
import { personalRecords, type PersonalRecords } from '../workouts/records.js'
import { localDateIn, type Loading, type LoadType } from '../workouts/rules.js'
import { sessionNotFound } from '../workouts/session-validation.js'
import type { SessionSummary } from '../workouts/timeline.js'
import { lockAccountForWrite } from './account-write-guard.js'
import { mapWriteErrors } from './routine-service.js'

/**
 * Workout history (FIT-42), exercise progress and records (FIT-43) and weekly analytics (FIT-44).
 * Everything is read from completed sessions of the signed-in user (every query filters by
 * `userId`) and worked out from the summaries stored at completion: nothing derived is stored, so
 * deleting a workout updates records and analytics by definition. Exercise names, load types and
 * loading come from each workout's own snapshot, never from the current catalog or custom exercise.
 */

// ---------------------------------------------------------------------------------------------
// History list (FIT-42)

export interface HistoryItem {
  id: string
  routineId: string | null
  routineName: string
  startedAt: string
  finishedAt: string
  timeZone: string
  localStartDate: string
  exerciseCount: number
  summary: SessionSummary
}

export interface HistoryPage {
  sessions: HistoryItem[]
  /** Pass as `before` for the next page; null on the last page. */
  nextCursor: string | null
}

interface Cursor {
  d: string
  s: string
  i: string
}

export const HISTORY_PAGE_LIMITS = { default: 20, max: 50 } as const

const encodeCursor = (cursor: Cursor) => Buffer.from(JSON.stringify(cursor)).toString('base64url')

/** Parses `before` (an opaque cursor from the previous page) and `limit`; anything else is 400. */
export function parseHistoryQuery(query: Record<string, unknown>): { before: Cursor | null; limit: number } {
  const fields: Record<string, string> = {}
  const { status, before, limit } = query
  if (status !== undefined && status !== 'completed') fields.status = 'Only completed workouts are listed.'
  let cursor: Cursor | null = null
  if (before !== undefined) {
    try {
      const value: unknown = typeof before === 'string' && before.length <= 200 ? JSON.parse(Buffer.from(before, 'base64url').toString('utf8')) : null
      const record = value as Partial<Cursor> | null
      if (
        !record ||
        typeof record.d !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(record.d) ||
        typeof record.s !== 'string' ||
        Number.isNaN(Date.parse(record.s)) ||
        typeof record.i !== 'string' ||
        !/^[a-f\d]{24}$/i.test(record.i)
      ) {
        throw new Error('bad cursor')
      }
      cursor = { d: record.d, s: record.s, i: record.i }
    } catch {
      fields.before = 'Reload the history and try again.'
    }
  }
  let size: number = HISTORY_PAGE_LIMITS.default
  if (limit !== undefined) {
    const parsed = typeof limit === 'string' && /^\d{1,3}$/.test(limit) ? Number(limit) : NaN
    if (!(parsed >= 1 && parsed <= HISTORY_PAGE_LIMITS.max)) fields.limit = `Use 1–${HISTORY_PAGE_LIMITS.max}.`
    else size = parsed
  }
  if (Object.keys(fields).length > 0) throw validationError(fields)
  return { before: cursor, limit: size }
}

/** The fields the list reads (a projection of the session). */
interface HistoryDoc {
  _id: Types.ObjectId
  routineId: Types.ObjectId | null
  routineName: string
  startedAt: Date
  finishedAt: Date
  timeZone: string
  localStartDate: string
  summary: SessionSummary
  exercises: { itemId: string }[]
}

/** Completed workouts, newest first (by local start date, then start time), a page at a time. */
export async function listHistory(userId: Types.ObjectId, { before, limit }: { before: Cursor | null; limit: number }): Promise<HistoryPage> {
  const after = before
    ? {
        $or: [
          { localStartDate: { $lt: before.d } },
          { localStartDate: before.d, startedAt: { $lt: new Date(before.s) } },
          { localStartDate: before.d, startedAt: new Date(before.s), _id: { $lt: new Types.ObjectId(before.i) } },
        ],
      }
    : {}
  // The history_by_local_date index serves the filter and the order; only the list's fields are read.
  const docs = await WorkoutSessionModel.find({ userId, status: 'completed', ...after }, { routineId: 1, routineName: 1, startedAt: 1, finishedAt: 1, timeZone: 1, localStartDate: 1, summary: 1, 'exercises.itemId': 1 })
    .sort({ localStartDate: -1, startedAt: -1, _id: -1 })
    .limit(limit + 1)
    .lean<HistoryDoc[]>()
  const page = docs.slice(0, limit)
  const last = page.at(-1)
  return {
    sessions: page.map((doc) => ({
      id: doc._id.toString(),
      routineId: doc.routineId ? doc.routineId.toString() : null,
      routineName: doc.routineName,
      startedAt: doc.startedAt.toISOString(),
      finishedAt: doc.finishedAt.toISOString(),
      timeZone: doc.timeZone,
      localStartDate: doc.localStartDate,
      exerciseCount: doc.exercises.length,
      summary: { ...(doc.summary as SessionSummary) },
    })),
    nextCursor: docs.length > limit && last ? encodeCursor({ d: last.localStartDate, s: last.startedAt.toISOString(), i: last._id.toString() }) : null,
  }
}

// ---------------------------------------------------------------------------------------------
// Deleting a completed workout (FIT-42)

/**
 * Deletes one completed workout. Records and analytics are calculated from the remaining history,
 * so they update by themselves; the routine's "last performed" date is recalculated from its
 * remaining workouts (cleared when none is left). An active workout is never deleted here.
 */
export async function deleteCompletedSession(userId: Types.ObjectId, id: string): Promise<void> {
  await mapWriteErrors(() =>
    mongoose.connection.transaction(async (session) => {
      await lockAccountForWrite(userId, session)
      const doc = await WorkoutSessionModel.findOne({ _id: id, userId }, { status: 1, routineId: 1 }).session(session)
      if (!doc) throw sessionNotFound()
      if (doc.status !== 'completed') throw new HttpError(409, 'SESSION_ACTIVE', 'This workout is still in progress. Finish or discard it instead.')
      await WorkoutSessionModel.deleteOne({ _id: doc._id, userId, status: 'completed' }, { session })
      if (doc.routineId) {
        const latest = await WorkoutSessionModel.findOne({ userId, routineId: doc.routineId, status: 'completed' }, { startedAt: 1 }).sort({ startedAt: -1 }).session(session).lean()
        await WorkoutRoutineModel.updateOne(
          { _id: doc.routineId, userId },
          latest ? { $set: { lastPerformedAt: latest.startedAt } } : { $unset: { lastPerformedAt: 1 } },
          { session, timestamps: false },
        )
      }
    }),
  )
}

// ---------------------------------------------------------------------------------------------
// Exercise progress and records (FIT-43)

/** Every completed workout with this exercise, through the completed_by_exercise index. */
async function exerciseSources(userId: Types.ObjectId, key: string): Promise<ExerciseSessionSource[]> {
  const rows = await WorkoutSessionModel.aggregate<{ _id: Types.ObjectId; startedAt: Date; localStartDate: string; routineName: string; exercise: SessionExercise }>([
    { $match: { userId, 'exercises.exerciseKey': key, status: 'completed' } },
    { $project: { startedAt: 1, localStartDate: 1, routineName: 1, exercises: { exerciseKey: 1, name: 1, loadType: 1, loading: 1, summary: 1 } } },
    { $unwind: '$exercises' },
    { $match: { 'exercises.exerciseKey': key } },
    { $project: { startedAt: 1, localStartDate: 1, routineName: 1, exercise: '$exercises' } },
  ])
  return rows
    .filter((row) => row.exercise.summary)
    .map((row) => ({
      sessionId: row._id.toString(),
      startedAt: row.startedAt,
      localStartDate: row.localStartDate,
      routineName: row.routineName,
      exerciseKey: key,
      name: row.exercise.name,
      loadType: row.exercise.loadType,
      loading: row.exercise.loading,
      summary: row.exercise.summary!,
    }))
}

/**
 * Points returned per series (newest). Records and record flags are always computed over the whole
 * history; only the list is cut, so a multi-year history stays a small response (FIT-45: 1,040
 * workouts of one exercise were 340 KB). The weekly endpoint carries the long-range trend.
 */
export const PROGRESS_POINT_LIMITS = { default: 20, max: 200 } as const

export function parseProgressQuery(query: Record<string, unknown>): { limit: number } {
  if (query.limit === undefined) return { limit: PROGRESS_POINT_LIMITS.default }
  const parsed = typeof query.limit === 'string' && /^\d{1,3}$/.test(query.limit) ? Number(query.limit) : NaN
  if (!(parsed >= 1 && parsed <= PROGRESS_POINT_LIMITS.max)) throw validationError({ limit: `Use 1–${PROGRESS_POINT_LIMITS.max}.` })
  return { limit: parsed }
}

export interface ExerciseProgress {
  exerciseKey: string
  /** The name in the most recent workout with the exercise (each workout keeps its own). */
  name: string | null
  /** Each series' records over its whole history, its `totalPoints`, and its newest points (oldest first). */
  series: (ExerciseSeries & { totalPoints: number })[]
  /** The most recent workout's done sets (previous performance; set n is set n). */
  previous: { sessionId: string; startedAt: string; loadType: LoadType; loading: Loading; sets: { type: 'normal' | 'warmup'; weightKg?: number; reps: number }[] } | null
}

export async function exerciseProgress(userId: Types.ObjectId, key: string, { limit }: { limit: number } = { limit: PROGRESS_POINT_LIMITS.default }): Promise<ExerciseProgress> {
  const sources = await exerciseSources(userId, key)
  const series = exerciseSeries(sources).map((entry) => ({ ...entry, totalPoints: entry.points.length, points: entry.points.slice(-limit) }))
  const latest = [...sources].sort((a, b) => b.localStartDate.localeCompare(a.localStartDate) || b.startedAt.getTime() - a.startedAt.getTime())[0]
  let previous: ExerciseProgress['previous'] = null
  if (latest) {
    const doc = await WorkoutSessionModel.findOne({ _id: latest.sessionId, userId }, { startedAt: 1, exercises: 1 }).lean()
    const exercise = doc?.exercises.find((entry) => entry.exerciseKey === key)
    if (doc && exercise) {
      previous = {
        sessionId: latest.sessionId,
        startedAt: doc.startedAt.toISOString(),
        loadType: exercise.loadType,
        loading: exercise.loading,
        sets: exercise.sets
          .filter((set) => set.endedAt instanceof Date)
          .map((set) => ({ type: set.type, ...(typeof set.weightKg === 'number' ? { weightKg: set.weightKg } : {}), reps: set.reps ?? 0 })),
      }
    }
  }
  return { exerciseKey: key, name: latest?.name ?? null, series, previous }
}

export interface RecordListEntry extends PersonalRecords {
  name: string
  workouts: number
  lastPerformedAt: string
}

/** Records of every exercise in the history, most recently performed first. */
export async function listPersonalRecords(userId: Types.ObjectId): Promise<RecordListEntry[]> {
  const rows = await WorkoutSessionModel.aggregate<{
    _id: { key: string; loadType: LoadType; loading: Loading }
    name: string
    workouts: number
    last: Date
    maxWeightKg: number | null
    bestE1rmKg: number | null
    maxReps: number | null
    volumeKg: number | null
    totalReps: number | null
  }>([
    { $match: { userId, status: 'completed' } },
    { $project: { startedAt: 1, localStartDate: 1, exercises: { exerciseKey: 1, name: 1, loadType: 1, loading: 1, summary: 1 } } },
    { $sort: { localStartDate: -1, startedAt: -1 } },
    { $unwind: '$exercises' },
    {
      $group: {
        _id: { key: '$exercises.exerciseKey', loadType: '$exercises.loadType', loading: '$exercises.loading' },
        name: { $first: '$exercises.name' },
        workouts: { $sum: 1 },
        last: { $first: '$startedAt' },
        maxWeightKg: { $max: '$exercises.summary.maxWeightKg' },
        bestE1rmKg: { $max: '$exercises.summary.bestE1rmKg' },
        maxReps: { $max: '$exercises.summary.maxReps' },
        volumeKg: { $max: '$exercises.summary.volumeKg' },
        totalReps: { $max: '$exercises.summary.totalReps' },
      },
    },
  ])
  const meta = new Map(rows.map((row) => [`${row._id.key}#${row._id.loadType}/${row._id.loading}`, row]))
  const records = personalRecords(
    rows.map((row) => ({
      exerciseKey: row._id.key,
      loadType: row._id.loadType,
      loading: row._id.loading,
      summary: { maxWeightKg: row.maxWeightKg, bestE1rmKg: row.bestE1rmKg, maxReps: row.maxReps, volumeKg: row.volumeKg ?? undefined, totalReps: row.totalReps ?? undefined },
    })),
  )
  return [...records.values()]
    .map((record) => {
      const row = meta.get(record.recordKey)!
      return { ...record, name: row.name, workouts: row.workouts, lastPerformedAt: row.last.toISOString() }
    })
    .sort((a, b) => b.lastPerformedAt.localeCompare(a.lastPerformedAt) || a.name.localeCompare(b.name))
}

// ---------------------------------------------------------------------------------------------
// Weekly analytics (FIT-44)

export interface WeeklyQuery {
  range: WeekRange
  /** The device's time zone: decides which week is "this week". */
  timeZone: string
}

export function parseWeeklyQuery(query: Record<string, unknown>, isTimeZone: (value: string) => boolean): WeeklyQuery {
  const fields: Record<string, string> = {}
  const range = query.range ?? '12'
  if (range !== '4' && range !== '8' && range !== '12' && range !== 'all') fields.range = 'Choose 4, 8 or 12 weeks, or all time.'
  const timeZone = query.timeZone ?? 'UTC'
  if (typeof timeZone !== 'string' || !isTimeZone(timeZone)) fields.timeZone = 'Use an IANA time zone, e.g. "Europe/Berlin".'
  if (Object.keys(fields).length > 0) throw validationError(fields)
  return { range: range === 'all' ? 'all' : (Number(range) as 4 | 8 | 12), timeZone: timeZone as string }
}

export interface WeeklyAnalytics {
  range: WeekRange | 'all'
  currentWeek: string
  /** The first week shown: for "all", the week of the first workout (nothing is left out). */
  firstWeek: string
  weeks: WeeklySummaryRow[]
}

async function firstWorkoutDate(userId: Types.ObjectId): Promise<string | null> {
  const first = await WorkoutSessionModel.findOne({ userId, status: 'completed' }, { localStartDate: 1 }).sort({ localStartDate: 1 }).lean()
  return first?.localStartDate ?? null
}

export async function weeklyAnalytics(userId: Types.ObjectId, { range, timeZone }: WeeklyQuery, now = new Date()): Promise<WeeklyAnalytics> {
  const currentWeek = mondayOf(localDateIn(now, timeZone))
  const weeks = rangeWeeks(range, currentWeek, range === 'all' ? await firstWorkoutDate(userId) : null)
  const sessions = await WorkoutSessionModel.find({ userId, status: 'completed', localStartDate: { $gte: weeks[0]! } }, { localStartDate: 1, summary: 1 }).lean()
  return {
    range,
    currentWeek,
    firstWeek: weeks[0]!,
    weeks: weeklySummary(
      sessions.filter((session) => session.summary).map((session) => ({ localStartDate: session.localStartDate, summary: session.summary as SessionSummary })),
      weeks,
      currentWeek,
    ),
  }
}

export interface ExerciseWeekly {
  exerciseKey: string
  name: string | null
  range: WeekRange | 'all'
  currentWeek: string
  firstWeek: string
  /** One series per convention (recordKey), never joined. */
  series: { recordKey: string; loadType: LoadType; loading: Loading; records: ExerciseSeries['records']; weeks: ExerciseWeek[] }[]
}

export async function exerciseWeekly(userId: Types.ObjectId, key: string, { range, timeZone }: WeeklyQuery, now = new Date()): Promise<ExerciseWeekly> {
  const sources = await exerciseSources(userId, key)
  const series = exerciseSeries(sources)
  const currentWeek = mondayOf(localDateIn(now, timeZone))
  const first = sources.reduce<string | null>((min, source) => (min === null || source.localStartDate < min ? source.localStartDate : min), null)
  const weeks = rangeWeeks(range, currentWeek, first)
  const latest = [...sources].sort((a, b) => b.localStartDate.localeCompare(a.localStartDate) || b.startedAt.getTime() - a.startedAt.getTime())[0]
  return {
    exerciseKey: key,
    name: latest?.name ?? null,
    range,
    currentWeek,
    firstWeek: weeks[0]!,
    series: series.map((entry) => ({ recordKey: entry.recordKey, loadType: entry.loadType, loading: entry.loading, records: entry.records, weeks: exerciseWeeks(entry, weeks, currentWeek) })),
  }
}
