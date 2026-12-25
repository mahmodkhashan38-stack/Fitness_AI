import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { ApiError } from '@/services/api/errors'
import type { StoredWorkout } from '@/features/workouts/session/session-store'
import { editSetValues } from '@/features/workouts/session/session-state'
import { SAVE_DELAY_MS, WorkoutSync, type OwnerCheck, type SyncApi } from '@/features/workouts/session/workout-sync'
import type { SessionResponse, WorkoutSession } from '@/types/workout-session'

const T = Date.parse('2026-11-28T10:00:00.000Z')

const session = (overrides: Partial<WorkoutSession> = {}): WorkoutSession => ({
  id: 'w1',
  routineId: null,
  routineName: 'Workout',
  status: 'active',
  revision: 0,
  startedAt: new Date(T).toISOString(),
  timeZone: 'UTC',
  localStartDate: '2026-11-28',
  exercises: [
    { itemId: 'i1', source: 'catalog', exerciseId: 'chest.barbell-bench-press', exerciseKey: 'catalog:chest.barbell-bench-press', name: 'Bench', loadType: 'external', loading: 'bilateral', restSeconds: 90, sets: [{ setId: 's1', type: 'normal', corrected: false }] },
  ],
  createdAt: new Date(T).toISOString(),
  updatedAt: new Date(T).toISOString(),
  ...overrides,
})

const stored = (overrides: Partial<StoredWorkout> = {}): StoredWorkout => ({ version: 1, userId: 'u1', session: session(), dirty: false, changeId: 0, context: [], clockOffsetMs: 0, ...overrides })

const httpError = (status: number, body?: unknown, retryAfterSeconds?: number) => new ApiError({ kind: 'http', method: 'PUT', path: '/x', status, body, retryAfterSeconds, message: `HTTP ${status}` })
const networkError = () => new ApiError({ kind: 'network', method: 'PUT', path: '/x', message: 'offline' })

type ApiMocks = { [K in keyof SyncApi]: Mock<SyncApi[K]> }

function setup(initial: StoredWorkout | null = stored(), api: Partial<ApiMocks> = {}, online = true, owner: () => OwnerCheck = () => 'same') {
  let revision = initial?.session.revision ?? 0
  const calls: ApiMocks = {
    autosave: vi.fn<SyncApi['autosave']>(async () => ({ revision: (revision += 1), updatedAt: new Date().toISOString(), serverNow: new Date().toISOString() })),
    complete: vi.fn<SyncApi['complete']>(async (): Promise<SessionResponse> => ({ session: session({ status: 'completed', revision: revision + 1 }), context: [], serverNow: new Date().toISOString() })),
    discard: vi.fn<SyncApi['discard']>(async () => {}),
    ...api,
  }
  const persisted: (StoredWorkout | null)[] = []
  const sessionLost: number[] = []
  const sync = new WorkoutSync(initial, {
    api: calls,
    now: () => Date.now(),
    isOnline: () => online,
    persist: (value) => {
      persisted.push(value)
      return true
    },
    remove: () => persisted.push(null),
    confirmOwner: vi.fn(async () => owner()),
    onSessionLost: () => sessionLost.push(Date.now()),
  })
  sync.start()
  return { sync, calls, persisted, sessionLost }
}

const changeReps = (sync: WorkoutSync, reps: number, immediate = false) => sync.change((s) => editSetValues(s, 0, 0, { reps }), { immediate })

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(T + 60_000)
})
afterEach(() => vi.useRealTimers())

describe('saving', () => {
  it('stores every change on the device at once and sends one save about 2 s after the last change', async () => {
    const { sync, calls, persisted } = setup()
    changeReps(sync, 1)
    changeReps(sync, 2)
    changeReps(sync, 3)
    expect(persisted.at(-1)).toMatchObject({ dirty: true, changeId: 3 })
    expect(sync.getSnapshot().status).toBe('pending')
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS - 10)
    expect(calls.autosave).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(20)
    expect(calls.autosave).toHaveBeenCalledTimes(1)
    expect(calls.autosave.mock.calls[0]![1].exercises[0]!.sets[0]!.reps).toBe(3)
    expect(sync.getSnapshot()).toMatchObject({ status: 'saved', stored: { dirty: false, session: { revision: 1 } } })
  })

  it('sends at once after a finished set, never two at a time and at most one a second', async () => {
    let release: () => void = () => {}
    const { sync, calls } = setup(stored(), {
      autosave: vi.fn<SyncApi['autosave']>(() => new Promise((resolve) => (release = () => resolve({ revision: 1, updatedAt: new Date().toISOString(), serverNow: new Date().toISOString() })))),
    })
    changeReps(sync, 1, true)
    await vi.advanceTimersByTimeAsync(0)
    expect(calls.autosave).toHaveBeenCalledTimes(1)
    changeReps(sync, 2, true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(calls.autosave).toHaveBeenCalledTimes(1)
    // The change made during the request stays pending, based on the new revision.
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(sync.getSnapshot().stored).toMatchObject({ dirty: true, session: { revision: 1 } })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(calls.autosave).toHaveBeenCalledTimes(2)
    expect(calls.autosave.mock.calls[1]![1]).toMatchObject({ revision: 1 })
  })

  it('keeps everything on the device while offline and retries with backoff (Retry-After respected)', async () => {
    const autosave = vi.fn<SyncApi['autosave']>().mockRejectedValueOnce(networkError()).mockRejectedValueOnce(httpError(429, undefined, 30)).mockResolvedValue({ revision: 1, updatedAt: new Date().toISOString(), serverNow: new Date().toISOString() })
    const { sync } = setup(stored(), { autosave })
    changeReps(sync, 1, true)
    await vi.advanceTimersByTimeAsync(0)
    expect(sync.getSnapshot()).toMatchObject({ status: 'offline', stored: { dirty: true } })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(autosave).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(autosave).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(autosave).toHaveBeenCalledTimes(3)
    expect(sync.getSnapshot()).toMatchObject({ status: 'saved', stored: { dirty: false } })
  })

  it('retries at once when the device comes back online', async () => {
    const autosave = vi.fn<SyncApi['autosave']>().mockRejectedValueOnce(networkError()).mockResolvedValue({ revision: 1, updatedAt: new Date().toISOString(), serverNow: new Date().toISOString() })
    const { sync } = setup(stored(), { autosave })
    changeReps(sync, 1, true)
    await vi.advanceTimersByTimeAsync(0)
    sync.retryNow()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(autosave).toHaveBeenCalledTimes(2)
  })

  it('uses keepalive in the background only for bodies under the 64 KiB limit', async () => {
    const { sync, calls } = setup()
    changeReps(sync, 1)
    sync.flushOnHide()
    await vi.advanceTimersByTimeAsync(0)
    expect(calls.autosave.mock.calls[0]![2]).toEqual({ keepalive: true })
    sync.change((s) => ({ ...s, exercises: [{ ...s.exercises[0]!, notes: 'x'.repeat(70_000) }] }))
    await vi.advanceTimersByTimeAsync(1_000)
    sync.flushOnHide()
    await vi.advanceTimersByTimeAsync(0)
    expect(calls.autosave.mock.calls.at(-1)![2]).toEqual({ keepalive: false })
  })

  it('sends stored unsent changes as soon as it starts (after a refresh or reopening the app)', async () => {
    const { calls } = setup(stored({ dirty: true, changeId: 4 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(calls.autosave).toHaveBeenCalledTimes(1)
  })
})

describe('conflicts and refusals', () => {
  const conflict = (current: WorkoutSession, code = 'SESSION_REVISION_CONFLICT') => httpError(409, { error: { code, current } })

  it('asks which version to keep; "mine" saves over the other, "theirs" replaces this copy', async () => {
    const server = editSetValues(session({ revision: 5 }), 0, 0, { reps: 99 })
    const autosave = vi.fn<SyncApi['autosave']>().mockRejectedValueOnce(conflict(server)).mockResolvedValue({ revision: 6, updatedAt: new Date().toISOString(), serverNow: new Date().toISOString() })
    const { sync } = setup(stored(), { autosave })
    changeReps(sync, 1, true)
    await vi.advanceTimersByTimeAsync(0)
    expect(sync.getSnapshot()).toMatchObject({ status: 'conflict', conflict: { server: { revision: 5 } } })
    // Further changes stay local until the user chooses.
    changeReps(sync, 2)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(autosave).toHaveBeenCalledTimes(1)
    sync.resolveConflict('mine')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(autosave.mock.calls[1]![1]).toMatchObject({ revision: 5 })
    expect(autosave.mock.calls[1]![1].exercises[0]!.sets[0]!.reps).toBe(2)

    const second = setup(stored(), { autosave: vi.fn<SyncApi['autosave']>().mockRejectedValue(conflict(server)) })
    changeReps(second.sync, 1, true)
    await vi.advanceTimersByTimeAsync(0)
    second.sync.resolveConflict('theirs')
    expect(second.sync.getSnapshot()).toMatchObject({ status: 'saved', stored: { dirty: false, session: { revision: 5 } } })
    expect(second.sync.getSnapshot().stored!.session.exercises[0]!.sets[0]!.reps).toBe(99)
  })

  it('continues silently when the server already has the same content (another tab saved it)', async () => {
    const local = editSetValues(session(), 0, 0, { reps: 3 })
    const { sync } = setup(stored(), { autosave: vi.fn<SyncApi['autosave']>().mockRejectedValue(conflict({ ...local, revision: 2 })) })
    changeReps(sync, 3, true)
    await vi.advanceTimersByTimeAsync(0)
    expect(sync.getSnapshot()).toMatchObject({ status: 'saved', conflict: null, stored: { dirty: false, session: { revision: 2 } } })
  })

  it('a refused save (400) keeps the data and reports it; the next change tries again', async () => {
    const autosave = vi.fn<SyncApi['autosave']>().mockRejectedValueOnce(httpError(400, { error: { code: 'VALIDATION_FAILED', fields: { 'exercises.0.sets.0': 'Overlaps another set.' } } }))
    const { sync } = setup(stored(), { autosave })
    changeReps(sync, 1, true)
    await vi.advanceTimersByTimeAsync(0)
    expect(sync.getSnapshot()).toMatchObject({ status: 'error', message: 'Overlaps another set.', stored: { dirty: true } })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(autosave).toHaveBeenCalledTimes(1)
    changeReps(sync, 2)
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    expect(autosave).toHaveBeenCalledTimes(2)
  })

  it('a workout discarded or finished on another device ends here too', async () => {
    const gone = setup(stored(), { autosave: vi.fn<SyncApi['autosave']>().mockRejectedValue(httpError(404, { error: { code: 'SESSION_NOT_FOUND' } })) })
    changeReps(gone.sync, 1, true)
    await vi.advanceTimersByTimeAsync(0)
    expect(gone.sync.getSnapshot()).toMatchObject({ stored: null, ending: { kind: 'discarded-elsewhere' } })
    expect(gone.persisted.at(-1)).toBeNull()

    const finished = setup(stored(), { autosave: vi.fn<SyncApi['autosave']>().mockRejectedValue(conflict(session({ status: 'completed' }), 'SESSION_COMPLETED')) })
    changeReps(finished.sync, 1, true)
    await vi.advanceTimersByTimeAsync(0)
    expect(finished.sync.getSnapshot().ending).toMatchObject({ kind: 'completed-elsewhere' })
  })
})

describe('rollback safety', () => {
  it('a 404 that isn’t SESSION_NOT_FOUND (routes missing after a rollback) keeps the workout and retries', async () => {
    const autosave = vi.fn<SyncApi['autosave']>().mockRejectedValueOnce(httpError(404, { error: { code: 'NOT_FOUND' } })).mockResolvedValue({ revision: 1, updatedAt: new Date().toISOString(), serverNow: new Date().toISOString() })
    const { sync, persisted } = setup(stored(), { autosave })
    changeReps(sync, 1, true)
    await vi.advanceTimersByTimeAsync(0)
    expect(sync.getSnapshot()).toMatchObject({ status: 'offline', ending: null, stored: { dirty: true } })
    expect(persisted).not.toContain(null)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(sync.getSnapshot()).toMatchObject({ status: 'saved', stored: { dirty: false } })
  })
})

describe('finishing and discarding', () => {
  it('saves the last changes, then completes, then removes the device copy', async () => {
    const { sync, calls, persisted } = setup()
    const finished = editSetValues(session(), 0, 0, { reps: 8 })
    sync.finish(finished, new Date(T + 30 * 60_000).toISOString())
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(calls.autosave).toHaveBeenCalledTimes(1)
    expect(calls.complete).toHaveBeenCalledWith('w1', { revision: 1, finishedAt: new Date(T + 30 * 60_000).toISOString() })
    expect(sync.getSnapshot()).toMatchObject({ stored: null, ending: { kind: 'completed' } })
    expect(persisted.at(-1)).toBeNull()
  })

  it('finishing offline is queued until the connection returns; a lost answer is repeated safely', async () => {
    const complete = vi.fn<SyncApi['complete']>().mockRejectedValueOnce(networkError()).mockResolvedValue({ session: session({ status: 'completed' }), context: [], serverNow: new Date().toISOString() })
    const { sync } = setup(stored(), { complete })
    sync.finish(session(), new Date(T + 60_000).toISOString())
    await vi.advanceTimersByTimeAsync(0)
    expect(sync.getSnapshot()).toMatchObject({ status: 'offline', stored: { finishing: { finishedAt: new Date(T + 60_000).toISOString() } } })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(complete).toHaveBeenCalledTimes(2)
    expect(sync.getSnapshot().ending?.kind).toBe('completed')
  })

  it('discard is queued too; a workout already gone counts as discarded', async () => {
    const { sync, calls } = setup(stored(), { discard: vi.fn<SyncApi['discard']>().mockRejectedValue(httpError(404, { error: { code: 'SESSION_NOT_FOUND' } })) })
    sync.discard()
    await vi.advanceTimersByTimeAsync(0)
    expect(calls.discard).toHaveBeenCalledWith('w1')
    expect(sync.getSnapshot()).toMatchObject({ stored: null, ending: { kind: 'discarded' } })
  })
})

describe('before signing out (FIT-40 follow-up)', () => {
  it('syncNow resolves true once everything is confirmed, false as soon as it can’t be saved', async () => {
    const { sync } = setup()
    expect(await sync.syncNow()).toBe(true)
    changeReps(sync, 1)
    expect(sync.hasUnsavedWork()).toBe(true)
    const saved = sync.syncNow()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await saved).toBe(true)
    expect(sync.hasUnsavedWork()).toBe(false)

    const offline = setup(stored(), { autosave: vi.fn<SyncApi['autosave']>().mockRejectedValue(networkError()) })
    changeReps(offline.sync, 1)
    const failed = offline.sync.syncNow()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await failed).toBe(false)
    // Nothing was dropped: the changes are still on the device.
    expect(offline.sync.getSnapshot().stored).toMatchObject({ dirty: true })
  })

  it('syncNow answers at once while the device is offline (nothing can be sent)', async () => {
    const { sync, calls } = setup(stored(), {}, false)
    changeReps(sync, 1)
    expect(await sync.syncNow()).toBe(false)
    expect(calls.autosave).not.toHaveBeenCalled()
    expect(sync.getSnapshot().stored).toMatchObject({ dirty: true })
  })

  it('a workout that ended on another device while this one was closed ends here without a request', async () => {
    const { sync, calls, persisted } = setup(stored())
    await sync.endedElsewhere({ kind: 'discarded-elsewhere' })
    expect(sync.getSnapshot()).toMatchObject({ stored: null, ending: { kind: 'discarded-elsewhere' } })
    expect(persisted.at(-1)).toBeNull()
    expect(calls.discard).not.toHaveBeenCalled()
  })
})

describe('session expiry and other accounts (FIT-51)', () => {
  it('an instance that is built but never started (React discarded the render) sends nothing and keeps no timer', async () => {
    const autosave = vi.fn<SyncApi['autosave']>()
    new WorkoutSync(stored({ dirty: true }), { api: { autosave, complete: vi.fn(), discard: vi.fn() }, persist: () => true, remove: () => {} })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(autosave).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  const unauthorized = () => httpError(401, { error: { code: 'UNAUTHENTICATED' } })
  const sessionNotFound = () => httpError(404, { error: { code: 'SESSION_NOT_FOUND' } })

  it('an expired session (401) keeps every change on the device, asks the app once to check, and retries', async () => {
    const autosave = vi.fn<SyncApi['autosave']>().mockRejectedValue(unauthorized())
    const { sync, persisted, sessionLost } = setup(stored(), { autosave })
    changeReps(sync, 8, true)
    await vi.advanceTimersByTimeAsync(0)
    expect(sync.getSnapshot()).toMatchObject({ status: 'offline', stored: { dirty: true } })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(autosave.mock.calls.length).toBeGreaterThan(1)
    // Asked once per streak, never removed.
    expect(sessionLost).toHaveLength(1)
    expect(persisted).not.toContain(null)
    expect(persisted.at(-1)).toMatchObject({ dirty: true, session: { exercises: [{ sets: [{ reps: 8 }] }] } })
  })

  it('the same user signs in again: the stored changes and the finish are sent exactly once', async () => {
    const offline = setup(stored(), { autosave: vi.fn<SyncApi['autosave']>().mockRejectedValue(unauthorized()) })
    changeReps(offline.sync, 8, true)
    offline.sync.finish(offline.sync.getSnapshot().stored!.session, new Date(T + 3_600_000).toISOString())
    await vi.advanceTimersByTimeAsync(0)
    const copy = offline.persisted.at(-1)!
    offline.sync.dispose()
    expect(copy).toMatchObject({ dirty: true, finishing: { finishedAt: new Date(T + 3_600_000).toISOString() } })

    // After signing in again the app starts from the stored copy.
    const again = setup(copy)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(again.calls.autosave).toHaveBeenCalledTimes(1)
    expect(again.calls.autosave.mock.calls[0]![1].exercises[0]!.sets[0]!.reps).toBe(8)
    expect(again.calls.complete).toHaveBeenCalledTimes(1)
    expect(again.sync.getSnapshot()).toMatchObject({ stored: null, ending: { kind: 'completed' } })
  })

  it('another account signed in elsewhere (shared cookie): its SESSION_NOT_FOUND never removes this user’s copy', async () => {
    let owner: OwnerCheck = 'not-same'
    const autosave = vi.fn<SyncApi['autosave']>().mockRejectedValue(sessionNotFound())
    const { sync, persisted, sessionLost } = setup(stored(), { autosave }, true, () => owner)
    changeReps(sync, 5, true)
    await vi.advanceTimersByTimeAsync(0)
    expect(sync.getSnapshot()).toMatchObject({ status: 'offline', stored: { dirty: true }, ending: null })
    expect(persisted).not.toContain(null)
    expect(sessionLost).toHaveLength(1)
    // Can't tell (offline check): still kept.
    owner = 'unknown'
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sync.getSnapshot().stored).not.toBeNull()
    // Only once the server confirms the same user is the workout really gone.
    owner = 'same'
    await vi.advanceTimersByTimeAsync(120_000)
    expect(sync.getSnapshot()).toMatchObject({ stored: null, ending: { kind: 'discarded-elsewhere' } })
  })

  it('a queued discard or a workout gone while closed: removed only for the confirmed owner', async () => {
    const discard = setup(stored(), { discard: vi.fn<SyncApi['discard']>().mockRejectedValue(sessionNotFound()) }, true, () => 'not-same')
    discard.sync.discard()
    await vi.advanceTimersByTimeAsync(0)
    expect(discard.sync.getSnapshot().stored).toMatchObject({ discarding: true })
    expect(discard.persisted).not.toContain(null)

    const closed = setup(stored({ dirty: true }), {}, true, () => 'not-same')
    await closed.sync.endedElsewhere({ kind: 'discarded-elsewhere' })
    expect(closed.sync.getSnapshot().stored).not.toBeNull()
    expect(closed.persisted).not.toContain(null)
  })
})
