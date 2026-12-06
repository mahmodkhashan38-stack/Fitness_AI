import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import HistoryList from '@/features/workouts/history/HistoryList'
import WorkoutDetailView from '@/features/workouts/history/WorkoutDetailView'
import { stubDialogs } from '@/test/workout-api'
import type { HistoryItem } from '@/types/workout-history'
import type { WorkoutSession } from '@/types/workout-session'

const summary = { durationMs: 3_600_000, activeSetMs: 120_000, restMs: 180_000, transitionMs: 60_000, unattributedMs: 0, completedSets: 3, warmupSets: 1, totalReps: 24, volumeKg: 1440, untimedSets: 0 }

const item = (index: number): HistoryItem => ({
  id: `66a00000000000000000000${index}`,
  routineId: null,
  routineName: `Workout ${index}`,
  startedAt: `2026-11-2${index}T16:00:00.000Z`,
  finishedAt: `2026-11-2${index}T17:00:00.000Z`,
  timeZone: 'Asia/Jerusalem',
  localStartDate: `2026-11-2${index}`,
  exerciseCount: 2,
  summary,
})

const session = (overrides: Partial<WorkoutSession> = {}): WorkoutSession => ({
  id: '66a000000000000000000001',
  routineId: null,
  routineName: 'Push Day',
  status: 'completed',
  revision: 4,
  startedAt: '2026-11-24T16:00:00.000Z',
  finishedAt: '2026-11-24T17:00:00.000Z',
  timeZone: 'Asia/Jerusalem',
  localStartDate: '2026-11-24',
  exercises: [
    {
      itemId: 'item-1',
      source: 'catalog',
      exerciseId: 'chest.barbell-bench-press',
      exerciseKey: 'catalog:chest.barbell-bench-press',
      name: 'Old Bench Name',
      loadType: 'external',
      loading: 'bilateral',
      restSeconds: 120,
      notes: 'Felt strong',
      sets: [
        { setId: 's1', type: 'warmup', weightKg: 40, reps: 10, startedAt: '2026-11-24T16:01:00.000Z', endedAt: '2026-11-24T16:01:30.000Z', corrected: false },
        { setId: 's2', type: 'normal', weightKg: 60, reps: 8, startedAt: '2026-11-24T16:03:30.000Z', endedAt: '2026-11-24T16:04:10.000Z', corrected: true },
        { setId: 's3', type: 'normal', weightKg: 60, reps: 7, endedAt: '2026-11-24T16:08:00.000Z', corrected: false },
        { setId: 's4', type: 'normal', corrected: false },
      ],
      summary: { completedSets: 2, warmupSets: 1, reps: 15, totalReps: 15, volumeKg: 900, maxWeightKg: 60, maxReps: 8, bestE1rmKg: 76, activeSetMs: 40_000, restMs: 120_000, untimedSets: 1 },
    },
  ],
  summary: { ...summary, unattributedMs: 230_000, untimedSets: 1 },
  createdAt: '2026-11-24T16:00:00.000Z',
  updatedAt: '2026-11-24T17:00:00.000Z',
  ...overrides,
})

type Handler = (method: string, url: URL) => Response | Promise<Response>
let calls: { method: string; url: string }[]
function stubFetch(handler: Handler) {
  calls = []
  vi.stubEnv('VITE_API_BASE_URL', '/api')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET'
      calls.push({ method, url: String(input) })
      return handler(method, new URL(String(input), 'http://localhost'))
    }),
  )
}
const json = (body: unknown, status = 200) => Response.json(body, { status })

let restoreDialogs: () => void
beforeEach(() => {
  restoreDialogs = stubDialogs()
})
afterEach(() => {
  restoreDialogs()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

function renderRoutes(path: string) {
  const router = createMemoryRouter(
    [
      { path: '/workouts', element: <HistoryList /> },
      { path: '/workouts/history/:id', element: <WorkoutDetailView /> },
      { path: '/progress', element: <h1>Progress</h1> },
    ],
    { initialEntries: [path] },
  )
  render(<RouterProvider router={router} />)
  return router
}

describe('History list (FIT-42)', () => {
  it('shows completed workouts newest first with their totals, and loads older ones by cursor', async () => {
    stubFetch((_method, url) => {
      if (url.searchParams.get('before') === 'next-1') return json({ sessions: [item(1)], nextCursor: null })
      return json({ sessions: [item(3), item(2)], nextCursor: 'next-1' })
    })
    renderRoutes('/workouts')
    const first = await screen.findByRole('article', { name: 'Workout 3' })
    expect(first.textContent).toContain('1:00:00')
    expect(first.textContent).toContain('1,440 kg')
    expect(first.textContent).toContain('24')
    expect(screen.getAllByRole('article').map((card) => card.getAttribute('aria-labelledby') && within(card).getByRole('heading').textContent)).toEqual(['Workout 3', 'Workout 2'])
    expect(calls[0]!.url).toBe('/api/users/me/workout-sessions?status=completed&limit=20')
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Show older workouts' })))
    expect(await screen.findByRole('article', { name: 'Workout 1' })).toBeTruthy()
    expect(calls[1]!.url).toContain('before=next-1')
    expect(screen.queryByRole('button', { name: 'Show older workouts' })).toBeNull()
  })

  it('a bodyweight-only workout shows its volume as "—", not "0 kg"', async () => {
    stubFetch(() => json({ sessions: [{ ...item(1), summary: { ...summary, volumeKg: 0 } }], nextCursor: null }))
    renderRoutes('/workouts')
    const card = await screen.findByRole('article', { name: 'Workout 1' })
    expect(within(card).getByText('Volume').nextElementSibling!.textContent).toBe('—')
    expect(card.textContent).not.toContain('0 kg')
  })

  it('has empty and error states; retry loads again', async () => {
    let fail = true
    stubFetch(() => (fail ? json({ error: { code: 'INTERNAL_ERROR', message: 'x' } }, 500) : json({ sessions: [], nextCursor: null })))
    renderRoutes('/workouts')
    expect(await screen.findByText('Couldn’t load your history')).toBeTruthy()
    fail = false
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry' })))
    expect(await screen.findByRole('heading', { name: 'No completed workouts yet' })).toBeTruthy()
  })
})

describe('Workout details (FIT-42)', () => {
  it('shows every set with its actual weight, reps, time and rest, notes and the snapshot name', async () => {
    stubFetch(() => json({ session: session(), context: [], serverNow: '2026-11-29T10:00:00.000Z' }))
    renderRoutes('/workouts/history/66a000000000000000000001')
    expect(await screen.findByRole('heading', { level: 1, name: 'Push Day' })).toBeTruthy()
    const exercise = screen.getByRole('article', { name: 'Old Bench Name' })
    const rows = within(exercise).getAllByRole('row').slice(1)
    expect(rows.map((row) => row.textContent)).toEqual(['1 · Warm-up40 kg × 100:30—', '260 kg × 8Corrected0:402:00', '360 kg × 7Untimed—'])
    expect(exercise.textContent).toContain('Notes: Felt strong')
    expect(screen.getByText('Untimed sets')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Progress of Old Bench Name' }).getAttribute('href')).toBe('/progress?exercise=catalog%3Achest.barbell-bench-press')
  })

  it('deletes after confirmation and returns to the history', async () => {
    stubFetch((method) => (method === 'DELETE' ? new Response(null, { status: 204 }) : json({ session: session(), context: [], serverNow: '2026-11-29T10:00:00.000Z' })))
    const router = renderRoutes('/workouts/history/66a000000000000000000001')
    const deleteButton = await screen.findByRole('button', { name: 'Delete' })
    await act(async () => fireEvent.click(deleteButton))
    const dialog = screen.getByRole('alertdialog', { name: 'Delete this workout?' })
    expect(dialog.textContent).toContain('recalculated')
    await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: 'Keep it' })))
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Delete' })))
    await act(async () => fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete workout' })))
    expect(calls.find((call) => call.method === 'DELETE')!.url).toBe('/api/users/me/workout-sessions/66a000000000000000000001?status=completed')
    expect(router.state.location.pathname).toBe('/workouts')
    expect(router.state.location.search).toBe('?tab=history')
    expect(router.state.location.state).toEqual({ flash: 'Workout deleted from your history.' })
  })

  it('a failed delete keeps the dialog open with an error', async () => {
    stubFetch((method) => (method === 'DELETE' ? json({ error: { code: 'INTERNAL_ERROR', message: 'x' } }, 500) : json({ session: session(), context: [], serverNow: '2026-11-29T10:00:00.000Z' })))
    renderRoutes('/workouts/history/66a000000000000000000001')
    const deleteButton = await screen.findByRole('button', { name: 'Delete' })
    await act(async () => fireEvent.click(deleteButton))
    await act(async () => fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete workout' })))
    expect(await screen.findByText('Couldn’t delete the workout. Check your connection and try again.')).toBeTruthy()
  })

  it('shows "not found" for a missing or still active workout', async () => {
    stubFetch(() => json({ error: { code: 'SESSION_NOT_FOUND', message: 'x' } }, 404))
    renderRoutes('/workouts/history/66a000000000000000000009')
    expect(await screen.findByRole('heading', { name: 'Workout not found' })).toBeTruthy()
  })

  it('an active workout is never shown as history', async () => {
    stubFetch(() => json({ session: session({ status: 'active', finishedAt: undefined, summary: undefined }), context: [], serverNow: '2026-11-29T10:00:00.000Z' }))
    renderRoutes('/workouts/history/66a000000000000000000001')
    expect(await screen.findByRole('heading', { name: 'Workout not found' })).toBeTruthy()
  })
})
