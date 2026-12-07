import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import WorkoutDetailView from '@/features/workouts/history/WorkoutDetailView'
import WorkoutEditView from '@/features/workouts/history/WorkoutEditView'
import { stubDialogs } from '@/test/workout-api'
import type { WorkoutSession } from '@/types/workout-session'

/** FIT-52: editing a finished workout from its details. */
const ID = '66a000000000000000000001'
const summary = { durationMs: 3_600_000, activeSetMs: 70_000, restMs: 120_000, transitionMs: 60_000, unattributedMs: 230_000, completedSets: 2, warmupSets: 1, totalReps: 15, volumeKg: 900, untimedSets: 1 }

const workout = (overrides: Partial<WorkoutSession> = {}): WorkoutSession => ({
  id: ID,
  routineId: null,
  routineName: 'Push Day',
  status: 'completed',
  revision: 4,
  startedAt: '2026-11-24T16:00:00.000Z',
  finishedAt: '2026-11-24T17:00:00.000Z',
  timeZone: 'UTC',
  localStartDate: '2026-11-24',
  exercises: [
    {
      itemId: 'item-1',
      source: 'catalog',
      exerciseId: 'chest.barbell-bench-press',
      exerciseKey: 'catalog:chest.barbell-bench-press',
      name: 'Barbell Bench Press',
      loadType: 'external',
      loading: 'bilateral',
      restSeconds: 120,
      notes: 'Felt strong',
      sets: [
        { setId: 's1', type: 'warmup', weightKg: 40, reps: 10, startedAt: '2026-11-24T16:01:00.000Z', endedAt: '2026-11-24T16:01:30.000Z', corrected: false },
        { setId: 's2', type: 'normal', planned: { reps: 8, minReps: 8, maxReps: 8, weightKg: 60 }, weightKg: 60, reps: 8, startedAt: '2026-11-24T16:03:30.000Z', endedAt: '2026-11-24T16:04:10.000Z', corrected: false },
        { setId: 's3', type: 'normal', weightKg: 60, reps: 7, endedAt: '2026-11-24T16:08:00.000Z', corrected: false },
        { setId: 's4', type: 'normal', planned: { reps: 6, minReps: 6, maxReps: 6, weightKg: 62.5 }, corrected: false },
      ],
      summary: { completedSets: 2, warmupSets: 1, reps: 15, totalReps: 15, volumeKg: 900, maxWeightKg: 60, maxReps: 8, bestE1rmKg: 76, activeSetMs: 70_000, restMs: 120_000, untimedSets: 1 },
    },
  ],
  summary,
  createdAt: '2026-11-24T16:00:00.000Z',
  updatedAt: '2026-11-24T17:00:00.000Z',
  ...overrides,
})

type Call = { method: string; url: string; body?: unknown }
let calls: Call[]
const json = (body: unknown, status = 200) => Response.json(body, { status })
const respond = (session: WorkoutSession) => json({ session, context: [], serverNow: '2026-11-29T10:00:00.000Z' })

function stubFetch(handler: (call: Call) => Response | Promise<Response>) {
  calls = []
  vi.stubEnv('VITE_API_BASE_URL', '/api')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const call = { method: init.method ?? 'GET', url: String(input), ...(typeof init.body === 'string' ? { body: JSON.parse(init.body) } : {}) }
      calls.push(call)
      return handler(call)
    }),
  )
}
const puts = () => calls.filter((call) => call.method === 'PUT')

let restoreDialogs: () => void
beforeEach(() => {
  restoreDialogs = stubDialogs()
})
afterEach(() => {
  restoreDialogs()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

function renderRoutes(path: string) {
  const router = createMemoryRouter(
    [
      { path: '/workouts', element: <h1>Workouts</h1> },
      { path: '/workouts/history/:id', element: <WorkoutDetailView /> },
      { path: '/workouts/history/:id/edit', element: <WorkoutEditView /> },
    ],
    { initialEntries: [path] },
  )
  render(<RouterProvider router={router} />)
  return router
}

const setRow = (index: number) => within(screen.getByRole('list', { name: 'Sets of Barbell Bench Press' })).getAllByRole('listitem')[index]!
const type = async (element: HTMLElement, value: string) => act(async () => fireEvent.change(element, { target: { value } }))
const click = async (element: HTMLElement) => act(async () => fireEvent.click(element))

async function openEditor(handler?: (call: Call) => Response | Promise<Response>) {
  stubFetch(handler ?? (() => respond(workout())))
  const router = renderRoutes(`/workouts/history/${ID}/edit`)
  await screen.findByRole('heading', { level: 1, name: 'Edit workout' })
  await screen.findByRole('heading', { level: 3, name: 'Barbell Bench Press' })
  return router
}

describe('Edit workout (FIT-52)', () => {
  it('opens from Workout details', async () => {
    stubFetch(() => respond(workout()))
    const router = renderRoutes(`/workouts/history/${ID}`)
    await click(await screen.findByRole('button', { name: 'Edit workout' }))
    expect(router.state.location.pathname).toBe(`/workouts/history/${ID}/edit`)
    expect(await screen.findByRole('heading', { level: 1, name: 'Edit workout' })).toBeTruthy()
  })

  it('shows planned and actual values apart, recorded times, and sets that weren’t done', async () => {
    await openEditor()
    expect(setRow(1).textContent).toContain('Target 8 reps · 60 kg')
    expect((within(setRow(1)).getByLabelText('Reps') as HTMLInputElement).value).toBe('8')
    expect(setRow(1).textContent).toContain('16:03:30–16:04:10 · 0:40')
    expect(setRow(2).textContent).toContain('Untimed · logged 16:08:00')
    expect(setRow(3).textContent).toContain('not done')
    expect(within(setRow(3)).getByRole('button', { name: 'Record set 4' })).toBeTruthy()
  })

  it('saves corrected weight, reps, type, notes, a recorded and an added set, and a removed set; returns to the details with a message', async () => {
    const router = await openEditor((call) => (call.method === 'PUT' ? respond(workout({ revision: 5 })) : respond(workout())))
    await type(within(setRow(1)).getByLabelText('Weight (kg)'), '62.5')
    await type(within(setRow(1)).getByLabelText('Reps'), '7')
    expect(within(setRow(1)).getByText('Corrected')).toBeTruthy()
    await type(within(setRow(2)).getByLabelText('Type'), 'warmup')
    await click(within(setRow(3)).getByRole('button', { name: 'Record set 4' }))
    await type(screen.getByLabelText('Notes'), 'Pause longer')
    await click(screen.getByRole('button', { name: 'Add set to Barbell Bench Press' }))
    // Removing a recorded set asks first.
    await click(within(setRow(0)).getByRole('button', { name: 'Remove set 1' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Remove set 1?' })
    await click(within(dialog).getByRole('button', { name: 'Remove' }))

    await click(screen.getByRole('button', { name: 'Save changes' }))
    const [put] = puts()
    expect(put!.url).toBe(`/api/users/me/workout-sessions/${ID}?status=completed`)
    const body = put!.body as { revision: number; exercises: { notes?: string; sets: Record<string, unknown>[] }[] }
    expect(Object.keys(body).sort()).toEqual(['exercises', 'revision'])
    expect(body.revision).toBe(4)
    expect(body.exercises[0]!.notes).toBe('Pause longer')
    expect(body.exercises[0]!.sets).toEqual([
      { setId: 's2', type: 'normal', weightKg: 62.5, reps: 7, startedAt: '2026-11-24T16:03:30.000Z', endedAt: '2026-11-24T16:04:10.000Z' },
      { setId: 's3', type: 'warmup', weightKg: 60, reps: 7, endedAt: '2026-11-24T16:08:00.000Z' },
      // A set recorded afterwards: the plan's values, untimed at the finish (no made-up duration).
      { setId: 's4', type: 'normal', weightKg: 62.5, reps: 6, endedAt: '2026-11-24T17:00:00.000Z' },
      { setId: expect.any(String), type: 'normal', weightKg: 62.5, reps: 6, endedAt: '2026-11-24T17:00:00.000Z' },
    ])
    expect(router.state.location.pathname).toBe(`/workouts/history/${ID}`)
    expect(await screen.findByText('Workout updated. Totals, records and statistics were recalculated.')).toBeTruthy()
  })

  it('corrects a set’s time; times that overlap another set are refused in the dialog', async () => {
    await openEditor((call) => (call.method === 'PUT' ? respond(workout({ revision: 5 })) : respond(workout())))
    await click(within(setRow(2)).getByRole('button', { name: 'Correct time of set 3' }))
    let dialog = screen.getByRole('dialog', { name: 'Correct the time of set 3 of Barbell Bench Press' })
    await type(within(dialog).getByLabelText('Started'), '16:03:50')
    await click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(within(dialog).getByText('These times overlap another set.')).toBeTruthy()
    await type(within(dialog).getByLabelText('Started'), '16:07:00')
    expect(dialog.textContent).toContain('Set time 1:00.')
    await click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(screen.queryByRole('dialog', { name: /Correct the time/ })).toBeNull()
    expect(setRow(2).textContent).toContain('16:07:00–16:08:00 · 1:00')
    expect(within(setRow(2)).getByText('Corrected')).toBeTruthy()

    // A time outside the workout.
    await click(within(setRow(1)).getByRole('button', { name: 'Correct time of set 2' }))
    dialog = screen.getByRole('dialog', { name: 'Correct the time of set 2 of Barbell Bench Press' })
    await type(within(dialog).getByLabelText(/^Finished/), '17:01:00')
    await click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(within(dialog).getByText('Use a time during the workout.')).toBeTruthy()
    await click(within(dialog).getByRole('button', { name: 'Cancel' }))

    await click(screen.getByRole('button', { name: 'Save changes' }))
    expect((puts()[0]!.body as { exercises: { sets: Record<string, unknown>[] }[] }).exercises[0]!.sets[2]).toEqual({ setId: 's3', type: 'normal', weightKg: 60, reps: 7, startedAt: '2026-11-24T16:07:00.000Z', endedAt: '2026-11-24T16:08:00.000Z' })
  })

  it('cancels without changes straight away, and asks before leaving with changes', async () => {
    const router = await openEditor()
    await click(screen.getByRole('button', { name: 'Cancel' }))
    expect(router.state.location.pathname).toBe(`/workouts/history/${ID}`)

    await act(async () => router.navigate(`/workouts/history/${ID}/edit`))
    await screen.findByRole('heading', { level: 3, name: 'Barbell Bench Press' })
    await type(within(setRow(1)).getByLabelText('Reps'), '6')
    await click(screen.getByRole('button', { name: 'Cancel' }))
    const leave = screen.getByRole('alertdialog', { name: 'Leave without saving?' })
    await click(within(leave).getByRole('button', { name: 'Keep editing' }))
    expect(router.state.location.pathname).toBe(`/workouts/history/${ID}/edit`)
    expect((within(setRow(1)).getByLabelText('Reps') as HTMLInputElement).value).toBe('6')
    await click(screen.getByRole('button', { name: 'Undo changes' }))
    expect((within(setRow(1)).getByLabelText('Reps') as HTMLInputElement).value).toBe('8')
    expect(puts()).toHaveLength(0)
  })

  it('checks the fields before saving: invalid weight and missing reps are never sent', async () => {
    await openEditor()
    await type(within(setRow(1)).getByLabelText('Weight (kg)'), '12.3')
    expect(within(setRow(1)).getByText('Use 0–1000 kg in steps of 0.25.')).toBeTruthy()
    await click(screen.getByRole('button', { name: 'Save changes' }))
    expect(screen.getByText('Check the highlighted sets and try again.')).toBeTruthy()
    await type(within(setRow(1)).getByLabelText('Weight (kg)'), '60')
    await type(within(setRow(1)).getByLabelText('Reps'), '')
    await click(screen.getByRole('button', { name: 'Save changes' }))
    expect(within(setRow(1)).getByText('Enter the reps you did.')).toBeTruthy()
    expect(puts()).toHaveLength(0)
  })

  it('is online only: offline it says so and doesn’t save', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    await openEditor()
    expect(screen.getByText('You’re offline')).toBeTruthy()
    await type(within(setRow(1)).getByLabelText('Reps'), '6')
    expect((screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(true)
    expect(puts()).toHaveLength(0)
  })

  it('keeps the changes after a failed save and shows the server’s field errors on the set', async () => {
    let attempt = 0
    await openEditor((call) => {
      if (call.method !== 'PUT') return respond(workout())
      attempt += 1
      return attempt === 1 ? json({ error: { code: 'INTERNAL_ERROR', message: 'x' } }, 500) : json({ error: { code: 'VALIDATION_FAILED', message: 'x', fields: { 'exercises.0.sets.2': 'Overlaps another set.' } } }, 400)
    })
    await type(within(setRow(1)).getByLabelText('Reps'), '6')
    await click(screen.getByRole('button', { name: 'Save changes' }))
    expect(screen.getByText('Couldn’t save your changes. They are still here: try again.')).toBeTruthy()
    expect((within(setRow(1)).getByLabelText('Reps') as HTMLInputElement).value).toBe('6')
    await click(screen.getByRole('button', { name: 'Save changes' }))
    expect(screen.getByText('Some changes can’t be saved. Check the highlighted sets.')).toBeTruthy()
    expect(within(setRow(2)).getByRole('alert').textContent).toBe('Overlaps another set.')
  })

  it('on a revision conflict, saves mine over the latest version when chosen', async () => {
    const latest = workout({ revision: 6, exercises: [{ ...workout().exercises[0]!, notes: 'Changed on the phone' }] })
    let attempt = 0
    await openEditor((call) => {
      if (call.method !== 'PUT') return respond(workout())
      attempt += 1
      return attempt === 1 ? json({ error: { code: 'SESSION_REVISION_CONFLICT', message: 'x', current: latest } }, 409) : respond(workout({ revision: 7 }))
    })
    await type(within(setRow(1)).getByLabelText('Reps'), '6')
    await click(screen.getByRole('button', { name: 'Save changes' }))
    const dialog = screen.getByRole('alertdialog', { name: 'This workout changed elsewhere' })
    await click(within(dialog).getByRole('button', { name: 'Overwrite with mine' }))
    expect(puts().map((call) => (call.body as { revision: number }).revision)).toEqual([4, 6])
  })

  it('loads the latest version when chosen, discarding the changes here', async () => {
    const latest = workout({ revision: 6, exercises: [{ ...workout().exercises[0]!, notes: 'Changed on the phone' }] })
    await openEditor((call) => (call.method === 'PUT' ? json({ error: { code: 'SESSION_REVISION_CONFLICT', message: 'x', current: latest } }, 409) : respond(workout())))
    await type(within(setRow(1)).getByLabelText('Reps'), '6')
    await click(screen.getByRole('button', { name: 'Save changes' }))
    await click(within(screen.getByRole('alertdialog', { name: 'This workout changed elsewhere' })).getByRole('button', { name: 'Load latest version' }))
    expect((screen.getByLabelText('Notes') as HTMLTextAreaElement).value).toBe('Changed on the phone')
    expect((within(setRow(1)).getByLabelText('Reps') as HTMLInputElement).value).toBe('8')
  })

  it('shows "not found" for a missing or unfinished workout', async () => {
    stubFetch(() => respond(workout({ status: 'active', finishedAt: undefined, summary: undefined })))
    renderRoutes(`/workouts/history/${ID}/edit`)
    expect(await screen.findByRole('heading', { name: 'Workout not found' })).toBeTruthy()
  })
})
