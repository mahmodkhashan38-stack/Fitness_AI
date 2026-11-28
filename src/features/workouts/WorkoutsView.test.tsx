import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import WorkoutsView from '@/features/workouts/WorkoutsView'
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

function renderAt(path = '/workouts') {
  const router = createMemoryRouter(
    [
      { path: '/workouts', element: <WorkoutsView /> },
      { path: '/workouts/new', element: <h1>New routine</h1> },
      { path: '/workouts/:id/edit', element: <h1>Edit routine</h1> },
    ],
    { initialEntries: [path] },
  )
  render(<RouterProvider router={router} />)
  return router
}
const card = (name: string) => screen.getByRole('article', { name })

describe('Workouts page (FIT-35)', () => {
  it('lists real routines with count, last performed date, Start (not yet available) and a menu', async () => {
    api = installWorkoutApi({ routines: [routine({ lastPerformedAt: '2026-11-25T18:00:00.000Z' }), routine({ id: '665f1c2b9d3e4a0012345679', name: 'Legs', exercises: [] })] })
    renderAt()
    expect(await screen.findByRole('article', { name: 'Push Day' })).toBeTruthy()
    expect(within(card('Push Day')).getByText('1 exercise')).toBeTruthy()
    expect(within(card('Push Day')).getByText('Last performed Nov 25, 2026')).toBeTruthy()
    expect(within(card('Legs')).getByText('Not performed yet')).toBeTruthy()
    const start = within(card('Push Day')).getByRole('button', { name: 'Start' })
    expect(start.getAttribute('aria-disabled')).toBe('true')
    expect(start.getAttribute('aria-describedby')).toBeTruthy()
    expect(document.getElementById(start.getAttribute('aria-describedby')!)?.textContent).toMatch(/available soon/)
    expect(within(card('Push Day')).getByRole('button', { name: 'Actions for Push Day' }).getAttribute('aria-haspopup')).toBe('menu')
    expect(api.calls).toEqual([{ method: 'GET', url: '/api/users/me/workout-routines', body: undefined }])
  })

  it('shows the empty state with Create Workout, and an error state with Retry', async () => {
    api = installWorkoutApi()
    const router = renderAt()
    expect(await screen.findByRole('heading', { name: 'No routines yet' })).toBeTruthy()
    await act(async () => fireEvent.click(screen.getAllByRole('button', { name: 'Create Workout' })[0]!))
    expect(router.state.location.pathname).toBe('/workouts/new')
  })

  it('retries after a failed load', async () => {
    api = installWorkoutApi({ routines: [routine()] })
    api.override = (method) => (method === 'GET' ? Response.json({ error: { code: 'INTERNAL_ERROR', message: 'x' } }, { status: 500 }) : undefined)
    renderAt()
    expect(await screen.findByText('Couldn’t load your routines')).toBeTruthy()
    api.override = null
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Try again' })))
    expect(await screen.findByRole('article', { name: 'Push Day' })).toBeTruthy()
  })

  it('Edit opens the editor; Duplicate adds the copy first; Delete asks first and removes the card', async () => {
    api = installWorkoutApi({ routines: [routine()] })
    const router = renderAt()
    await screen.findByRole('article', { name: 'Push Day' })

    fireEvent.click(screen.getByRole('button', { name: 'Actions for Push Day' }))
    await act(async () => fireEvent.click(screen.getByRole('menuitem', { name: 'Duplicate' })))
    expect(await screen.findByRole('article', { name: 'Push Day (copy)' })).toBeTruthy()
    expect(screen.getAllByRole('article').map((article) => article.getAttribute('aria-labelledby') && article.querySelector('h3')?.textContent)).toEqual(['Push Day (copy)', 'Push Day'])
    expect(screen.getByText('Created “Push Day (copy)”.')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Actions for Push Day (copy)' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Delete this routine?' })
    expect(dialog.textContent).toContain('stay in your history')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(api.calls.some((call) => call.method === 'DELETE')).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Actions for Push Day (copy)' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    await act(async () => fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete routine' })))
    expect(screen.queryByRole('article', { name: 'Push Day (copy)' })).toBeNull()
    expect(screen.getByText('Deleted “Push Day (copy)”.')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Actions for Push Day' }))
    await act(async () => fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' })))
    expect(router.state.location.pathname).toBe('/workouts/665f1c2b9d3e4a0012345678/edit')
  })

  it('shows API errors from Duplicate (e.g. the routine limit)', async () => {
    api = installWorkoutApi({ routines: [routine()] })
    api.override = (method, url) => (method === 'POST' && url.endsWith('/duplicate') ? Response.json({ error: { code: 'ROUTINE_LIMIT', message: 'x' } }, { status: 409 }) : undefined)
    renderAt()
    await screen.findByRole('article', { name: 'Push Day' })
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Push Day' }))
    await act(async () => fireEvent.click(screen.getByRole('menuitem', { name: 'Duplicate' })))
    expect((await screen.findByRole('alert')).textContent).toContain('routine limit')
  })

  it('warns when a duplicated custom exercise now logs weight differently, and links to the copy (FIT-36)', async () => {
    const original = routine({
      exercises: [{ ...routine().exercises[0]!, source: 'custom', exerciseId: '668000000000000000000001', name: 'Fly', equipment: 'dumbbell', loading: 'paired' }],
    })
    api = installWorkoutApi({ routines: [original] })
    api.override = (method, url) => {
      if (method !== 'POST' || !url.endsWith('/duplicate')) return undefined
      const copy = { ...original, id: '667000000000000000000009', name: 'Push Day (copy)', exercises: [{ ...original.exercises[0]!, itemId: 'new-1', loading: 'bilateral' as const }] }
      api.routines.unshift(copy)
      return Response.json(copy, { status: 201 })
    }
    const router = renderAt()
    await screen.findByRole('article', { name: 'Push Day' })
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Push Day' }))
    await act(async () => fireEvent.click(screen.getByRole('menuitem', { name: 'Duplicate' })))
    expect(await screen.findByText('Check the target weights')).toBeTruthy()
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Review “Push Day (copy)”' })))
    expect(router.state.location.pathname).toBe('/workouts/667000000000000000000009/edit')
    expect(router.state.location.state).toEqual({ conventionChanges: { 'new-1': { from: { loading: 'paired', loadType: 'external' }, to: { loading: 'bilateral', loadType: 'external' } } } })
  })

  it('keeps the selected tab in the URL; History shows its empty state', async () => {
    api = installWorkoutApi({ routines: [routine()] })
    const router = renderAt('/workouts?tab=history')
    expect(screen.getByRole('tab', { name: 'History' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('heading', { name: 'No completed workouts yet' })).toBeTruthy()
    await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Routines' })))
    expect(router.state.location.search).toBe('')
    expect(await screen.findByRole('article', { name: 'Push Day' })).toBeTruthy()
  })

  it('shows the editor’s “Saved” message once', async () => {
    api = installWorkoutApi({ routines: [routine()] })
    const router = createMemoryRouter([{ path: '/workouts', element: <WorkoutsView /> }], { initialEntries: [{ pathname: '/workouts', state: { flash: 'Saved “Push Day”.' } }] })
    render(<RouterProvider router={router} />)
    expect(screen.getByText('Saved “Push Day”.')).toBeTruthy()
    await screen.findByRole('article', { name: 'Push Day' })
    expect(router.state.location.state).toBeNull()
  })
})
