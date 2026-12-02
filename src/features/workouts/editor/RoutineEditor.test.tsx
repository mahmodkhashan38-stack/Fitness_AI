import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import RoutineEditor from '@/features/workouts/editor/RoutineEditor'
import { installWorkoutApi, routine, stubDialogs, type WorkoutApi } from '@/test/workout-api'

let api: WorkoutApi
let restoreDialogs: () => void
beforeEach(() => {
  restoreDialogs = stubDialogs()
})
afterEach(() => {
  restoreDialogs()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

function renderEditor(path: string) {
  const router = createMemoryRouter(
    [
      { path: '/workouts', element: <h1>Workouts list</h1> },
      { path: '/workouts/new', element: <RoutineEditor /> },
      { path: '/workouts/:id/edit', Component: function Edit() { return <RoutineEditor routineId="665f1c2b9d3e4a0012345678" /> } },
    ],
    { initialEntries: [path] },
  )
  render(<RouterProvider router={router} />)
  return router
}
const sheet = () => screen.getByRole('dialog', { name: 'Add exercises' })
const item = (name: string) => screen.getByRole('article', { name: new RegExp(`${name}$`) })
const lastCall = () => api.calls.at(-1)!
const withoutIds = (sets: unknown) => (sets as Record<string, unknown>[]).map((set) => Object.fromEntries(Object.entries(set).filter(([key]) => key !== 'setId')))

async function openSheet() {
  await act(async () => fireEvent.click(screen.getAllByRole('button', { name: 'Add exercises' }).at(-1)!))
  return sheet()
}

describe('routine editor (FIT-36, FIT-37, FIT-38)', () => {
  it('creates a routine: library by muscle group, multi-select, sets, rest and notes, then saves exactly what the API accepts', async () => {
    api = installWorkoutApi()
    const router = renderEditor('/workouts/new')
    expect(screen.getByRole('heading', { level: 1, name: 'New routine' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText(/Routine name/), { target: { value: '  Push   Day ' } })

    const dialog = await openSheet()
    fireEvent.click(within(dialog).getByRole('button', { name: /^Chest\s*10 exercises/ }))
    expect(within(dialog).getByRole('heading', { name: /Chest/ })).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Barbell Bench Press/ }))
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Push-up/ }))
    await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: 'Add (2)' })))

    expect(item('Barbell Bench Press')).toBeTruthy()
    const pushUp = item('Push-up')
    expect(within(pushUp).getAllByLabelText('Added weight (kg)')).toHaveLength(1)
    const bench = item('Barbell Bench Press')
    // FIT-49: one set to start, 10 reps and no weight; Min/Max reps are gone.
    expect(within(bench).queryByLabelText(/Min reps|Max reps/)).toBeNull()
    const [kg, reps] = [within(bench).getByLabelText('Weight (kg)') as HTMLInputElement, within(bench).getByLabelText('Reps') as HTMLInputElement]
    expect([kg.value, reps.value]).toEqual(['', '10'])
    expect([kg.getAttribute('inputmode'), reps.getAttribute('inputmode')]).toEqual(['decimal', 'numeric'])
    fireEvent.change(kg, { target: { value: '62,5' } })
    fireEvent.change(reps, { target: { value: '6' } })
    fireEvent.change(within(bench).getByRole('combobox', { name: /Set 1 type/ }), { target: { value: 'warmup' } })
    fireEvent.click(within(bench).getByRole('button', { name: 'Add set' }))
    // The new set starts as a copy of the previous one.
    expect(within(bench).getAllByLabelText('Weight (kg)').map((input) => (input as HTMLInputElement).value)).toEqual(['62.5', '62.5'])
    expect(within(bench).getAllByLabelText('Reps').map((input) => (input as HTMLInputElement).value)).toEqual(['6', '6'])
    fireEvent.change(within(bench).getByRole('combobox', { name: /Set 2 type/ }), { target: { value: 'normal' } })
    fireEvent.change(within(bench).getAllByLabelText('Weight (kg)')[1]!, { target: { value: '80' } })
    fireEvent.click(within(bench).getByRole('button', { name: 'Add set' }))
    expect((within(bench).getAllByLabelText('Weight (kg)')[2] as HTMLInputElement).value).toBe('80')
    fireEvent.click(within(bench).getByRole('button', { name: /Remove set 3/ }))
    fireEvent.change(within(bench).getByLabelText('Rest between sets'), { target: { value: '150' } })
    fireEvent.change(within(bench).getByLabelText('Notes'), { target: { value: 'Pause on the chest' } })
    fireEvent.click(within(pushUp).getByRole('button', { name: 'Add set' }))

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save routine' })))
    const call = lastCall()
    expect([call.method, call.url]).toEqual(['POST', '/api/users/me/workout-routines'])
    const body = call.body as { name: string; exercises: Record<string, unknown>[] }
    expect(body.name).toBe('Push Day')
    expect(body.exercises.map((entry) => Object.keys(entry).sort())).toEqual([
      ['exerciseId', 'itemId', 'notes', 'restSeconds', 'sets', 'source'],
      ['exerciseId', 'itemId', 'restSeconds', 'sets', 'source'],
    ])
    expect(body.exercises[0]).toMatchObject({ source: 'catalog', exerciseId: 'chest.barbell-bench-press', restSeconds: 150, notes: 'Pause on the chest' })
    expect((body.exercises[0]!.sets as unknown[]).length).toBe(2)
    expect(withoutIds(body.exercises[0]!.sets)).toEqual([
      { type: 'warmup', reps: 6, weightKg: 62.5 },
      { type: 'normal', reps: 6, weightKg: 80 },
    ])
    // Bodyweight: no weight, and the added set copies the 10 reps.
    expect(withoutIds(body.exercises[1]!.sets)).toEqual([
      { type: 'normal', reps: 10 },
      { type: 'normal', reps: 10 },
    ])
    expect(router.state.location.pathname).toBe('/workouts')
    expect(router.state.location.state).toEqual({ flash: 'Saved “Push Day”.' })
  })

  it('validates like the API with field messages, focuses the first problem and sends nothing', async () => {
    api = installWorkoutApi()
    renderEditor('/workouts/new')
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save routine' })))
    expect(screen.getByText('Check the highlighted fields and try again.')).toBeTruthy()
    expect(screen.getByText('Add at least one exercise.')).toBeTruthy()
    await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
    expect(document.activeElement).toBe(screen.getByLabelText(/Routine name/))

    fireEvent.change(screen.getByLabelText(/Routine name/), { target: { value: 'Legs' } })
    const dialog = await openSheet()
    fireEvent.change(within(dialog).getByLabelText('Search exercises'), { target: { value: 'squat' } })
    fireEvent.click(within(dialog).getAllByRole('checkbox')[0]!)
    await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: 'Add (1)' })))
    const squat = screen.getAllByRole('article')[0]!
    fireEvent.change(within(squat).getByLabelText('Reps'), { target: { value: '0' } })
    fireEvent.change(within(squat).getByLabelText(/kg/), { target: { value: '60.1' } })
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save routine' })))
    expect(within(squat).getByText('Enter whole reps from 1 to 100.')).toBeTruthy()
    expect(within(squat).getByText(/steps of 0.25/)).toBeTruthy()
    expect(api.calls.filter((call) => call.method === 'POST')).toEqual([])
  })

  it('shows field messages from the API on the same fields', async () => {
    api = installWorkoutApi()
    api.override = (method) =>
      method === 'POST' ? Response.json({ error: { code: 'VALIDATION_FAILED', message: 'x', fields: { 'exercises.0.exerciseId': 'Choose an exercise from the catalog or your own exercises.' } } }, { status: 400 }) : undefined
    renderEditor('/workouts/new')
    fireEvent.change(screen.getByLabelText(/Routine name/), { target: { value: 'Legs' } })
    const dialog = await openSheet()
    fireEvent.change(within(dialog).getByLabelText('Search exercises'), { target: { value: 'squat' } })
    fireEvent.click(within(dialog).getAllByRole('checkbox')[0]!)
    await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: 'Add (1)' })))
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save routine' })))
    expect(within(screen.getAllByRole('article')[0]!).getByText('Choose an exercise from the catalog or your own exercises.')).toBeTruthy()
  })

  it('creates a custom exercise in the sheet: saved, then selected and added', async () => {
    api = installWorkoutApi()
    renderEditor('/workouts/new')
    const dialog = await openSheet()
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Create custom exercise' }))
    fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: 'Landmine Press' } })
    fireEvent.change(within(dialog).getByLabelText(/Muscle group/), { target: { value: 'shoulders' } })
    fireEvent.change(within(dialog).getByLabelText(/^Loading/), { target: { value: 'unilateral' } })
    await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: 'Create and select' })))
    expect(lastCall()).toEqual({ method: 'POST', url: '/api/users/me/custom-exercises', body: { name: 'Landmine Press', muscleGroup: 'shoulders', loadType: 'external', loading: 'unilateral' } })
    expect(within(dialog).getByRole('tab', { name: 'Library' }).getAttribute('aria-selected')).toBe('true')
    await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: 'Add (1)' })))
    expect(item('Landmine Press')).toBeTruthy()
    expect(within(item('Landmine Press')).getAllByLabelText('Weight (kg per side)')).toHaveLength(1)
  })

  it('search and filters combine, and the user’s own exercises are searchable', async () => {
    api = installWorkoutApi({ custom: [{ id: '668000000000000000000001', name: 'Zebra Fly', muscleGroup: 'chest', equipment: 'cable', loadType: 'external', loading: 'paired', revision: 0, createdAt: '', updatedAt: '' }] })
    renderEditor('/workouts/new')
    const dialog = await openSheet()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Chest', pressed: false }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cable', pressed: false }))
    const options = within(dialog).getAllByRole('checkbox').map((box) => box.closest('[data-option]')!.getAttribute('data-option'))
    expect(options[0]).toBe('custom:668000000000000000000001')
    expect(options.every((key) => key!.startsWith('custom:') || key!.startsWith('catalog:chest.'))).toBe(true)
    fireEvent.change(within(dialog).getByLabelText('Search exercises'), { target: { value: 'zebra' } })
    expect(within(dialog).getAllByRole('checkbox')).toHaveLength(1)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear search and filters' }))
    expect(within(dialog).getByRole('heading', { name: 'Browse by muscle group' })).toBeTruthy()
  })

  it('moves and removes exercises with the keyboard-reachable buttons', async () => {
    api = installWorkoutApi()
    renderEditor('/workouts/new')
    const dialog = await openSheet()
    fireEvent.click(within(dialog).getByRole('button', { name: /^Chest\s*10 exercises/ }))
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Barbell Bench Press/ }))
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Push-up/ }))
    await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: 'Add (2)' })))
    const order = () => screen.getAllByRole('article').map((article) => article.querySelector('h3')!.textContent!.replace(/^Exercise \d+ of \d+: /, ''))
    expect(order()).toEqual(['Barbell Bench Press', 'Push-up'])
    expect(screen.getByRole('button', { name: 'Move Barbell Bench Press up' })).toHaveProperty('disabled', true)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Move Push-up up' })))
    expect(order()).toEqual(['Push-up', 'Barbell Bench Press'])
    expect(screen.getByRole('status').textContent).toContain('Moved Push-up to position 1')
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Remove Push-up' })))
    expect(order()).toEqual(['Barbell Bench Press'])
  })

  it('edits an existing routine with its revision; a 409 offers reload or overwrite', async () => {
    const stored = routine({ revision: 3 })
    api = installWorkoutApi({ routines: [stored] })
    const router = renderEditor(`/workouts/${stored.id}/edit`)
    const name = await screen.findByLabelText(/Routine name/)
    expect((name as HTMLInputElement).value).toBe('Push Day')
    fireEvent.change(name, { target: { value: 'Push Day A' } })

    // Someone else saved meanwhile.
    api.routines = [{ ...stored, name: 'Push Day (phone)', revision: 4 }]
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save changes' })))
    expect(lastCall()).toMatchObject({ method: 'PUT', body: { revision: 3, name: 'Push Day A' } })
    const conflict = screen.getByRole('alertdialog', { name: 'This routine changed elsewhere' })
    await act(async () => fireEvent.click(within(conflict).getByRole('button', { name: 'Load latest version' })))
    expect((screen.getByLabelText(/Routine name/) as HTMLInputElement).value).toBe('Push Day (phone)')

    fireEvent.change(screen.getByLabelText(/Routine name/), { target: { value: 'Push Day B' } })
    api.routines = [{ ...stored, name: 'Push Day (tablet)', revision: 5 }]
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save changes' })))
    expect(lastCall().body).toMatchObject({ revision: 4 })
    await act(async () => fireEvent.click(within(screen.getByRole('alertdialog', { name: 'This routine changed elsewhere' })).getByRole('button', { name: 'Overwrite with mine' })))
    expect(lastCall()).toMatchObject({ method: 'PUT', body: { revision: 5, name: 'Push Day B' } })
    expect(router.state.location.pathname).toBe('/workouts')
  })

  it('keeps sets planned as rep ranges before FIT-49 and converts only the set given exact reps', async () => {
    const base = routine().exercises[0]!
    const stored = routine({
      exercises: [
        {
          ...base,
          sets: [
            { setId: 'legacy-1', type: 'warmup', minReps: 8, maxReps: 12, weightKg: 40 },
            { setId: 'legacy-2', type: 'normal', minReps: 6, maxReps: 8, weightKg: 80 },
            { setId: 'exact-1', type: 'normal', reps: 5, minReps: 5, maxReps: 5, weightKg: 90 },
          ],
        },
      ],
    })
    api = installWorkoutApi({ routines: [stored] })
    renderEditor(`/workouts/${stored.id}/edit`)
    await screen.findByLabelText(/Routine name/)
    const bench = item('Barbell Bench Press')
    const reps = within(bench).getAllByLabelText('Reps') as HTMLInputElement[]
    expect(reps.map((input) => [input.value, input.placeholder])).toEqual([
      ['', '8–12'],
      ['', '6–8'],
      ['5', ''],
    ])
    expect(within(bench).getByText('Planned as 8–12 reps')).toBeTruthy()
    expect(within(bench).getByText('Planned as 6–8 reps')).toBeTruthy()

    // Adding after a legacy range uses the defaults; it does not invent exact reps from the range.
    fireEvent.click(within(bench).getByRole('button', { name: /Remove set 3/ }))
    fireEvent.click(within(bench).getByRole('button', { name: 'Add set' }))
    expect((within(bench).getAllByLabelText('Reps')[2] as HTMLInputElement).value).toBe('10')
    fireEvent.click(within(bench).getByRole('button', { name: /Remove set 3/ }))

    fireEvent.change(within(bench).getAllByLabelText('Reps')[1]!, { target: { value: '7' } })
    expect(within(bench).queryByText('Planned as 6–8 reps')).toBeNull()
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save changes' })))
    const sets = (lastCall().body as { exercises: { sets: unknown[] }[] }).exercises[0]!.sets
    expect(sets).toEqual([
      { setId: 'legacy-1', type: 'warmup', minReps: 8, maxReps: 12, weightKg: 40 },
      { setId: 'legacy-2', type: 'normal', reps: 7, weightKg: 80 },
    ])
  })

  it('a routine that no longer exists shows "Routine not found"', async () => {
    api = installWorkoutApi()
    renderEditor('/workouts/665f1c2b9d3e4a0012345678/edit')
    expect(await screen.findByRole('heading', { name: 'Routine not found' })).toBeTruthy()
  })

  it('asks before leaving with unsaved changes; leaving freely when nothing changed', async () => {
    api = installWorkoutApi({ routines: [routine()] })
    const router = renderEditor('/workouts/665f1c2b9d3e4a0012345678/edit')
    await screen.findByLabelText(/Routine name/)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' })))
    expect(router.state.location.pathname).toBe('/workouts')

    await act(async () => router.navigate('/workouts/665f1c2b9d3e4a0012345678/edit'))
    fireEvent.change(await screen.findByLabelText(/Routine name/), { target: { value: 'Changed' } })
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' })))
    const leave = screen.getByRole('alertdialog', { name: 'Leave without saving?' })
    await act(async () => fireEvent.click(within(leave).getByRole('button', { name: 'Keep editing' })))
    expect(router.state.location.pathname).toBe('/workouts/665f1c2b9d3e4a0012345678/edit')
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' })))
    await act(async () => fireEvent.click(within(screen.getByRole('alertdialog', { name: 'Leave without saving?' })).getByRole('button', { name: 'Discard changes' })))
    expect(router.state.location.pathname).toBe('/workouts')
  })

  it('shows the duplicated-routine convention warning on the affected item (FIT-36)', async () => {
    const copy = routine({ exercises: [{ ...routine().exercises[0]!, itemId: 'new-1', source: 'custom', exerciseId: '668000000000000000000001', name: 'Fly', loading: 'bilateral' }] })
    api = installWorkoutApi({ routines: [copy] })
    const router = createMemoryRouter([{ path: '/workouts/:id/edit', element: <RoutineEditor routineId={copy.id} /> }], {
      initialEntries: [{ pathname: `/workouts/${copy.id}/edit`, state: { conventionChanges: { 'new-1': { from: { loading: 'paired', loadType: 'external' }, to: { loading: 'bilateral', loadType: 'external' } } } } }],
    })
    render(<RouterProvider router={router} />)
    const fly = await screen.findByRole('article', { name: /Fly$/ })
    expect(within(fly).getByText('Check the target weights')).toBeTruthy()
    expect(fly.textContent).toContain('Weight of one dumbbell')
  })
})
