import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ProgressView from '@/features/workouts/progress/ProgressView'
import { parseExerciseComparison } from '@/services/api/exercise-comparison'
import type { ComparisonOptionRoutine, ComparisonWorkout, ExerciseComparison } from '@/types/exercise-comparison'

/** FIT-56, FIT-57: the Exercise progress tab with a stubbed API. */
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const BENCH = 'catalog:chest.barbell-bench-press'
const PUSH_UP = 'catalog:chest.push-up'
const routines: ComparisonOptionRoutine[] = [
  {
    routineId: '66a0000000000000000000a1',
    name: 'Push Day',
    deleted: false,
    lastPerformedAt: '2026-11-20T10:00:00.000Z',
    exercises: [
      { exerciseKey: BENCH, name: 'Barbell Bench Press', inRoutine: true, workouts: 6, lastPerformedAt: '2026-11-20T10:00:00.000Z' },
      { exerciseKey: PUSH_UP, name: 'Push-up', inRoutine: true, workouts: 2, lastPerformedAt: '2026-11-20T10:00:00.000Z' },
      { exerciseKey: 'catalog:chest.cable-fly', name: 'Cable Fly', inRoutine: false, workouts: 1, lastPerformedAt: '2026-10-01T10:00:00.000Z' },
    ],
  },
  { routineId: '66a0000000000000000000b2', name: 'Old Legs', deleted: true, lastPerformedAt: '2026-11-01T10:00:00.000Z', exercises: [{ exerciseKey: 'catalog:legs.barbell-back-squat', name: 'Barbell Back Squat', inRoutine: false, workouts: 1, lastPerformedAt: '2026-11-01T10:00:00.000Z' }] },
  { routineId: null, name: 'Without a routine', deleted: false, lastPerformedAt: '2026-10-20T10:00:00.000Z', exercises: [{ exerciseKey: PUSH_UP, name: 'Push-up', inRoutine: false, workouts: 1, lastPerformedAt: '2026-10-20T10:00:00.000Z' }] },
  { routineId: '66a0000000000000000000c3', name: 'Pull Day', deleted: false, lastPerformedAt: null, exercises: [{ exerciseKey: 'catalog:back.barbell-row', name: 'Barbell Row', inRoutine: true, workouts: 0, lastPerformedAt: null }] },
]

const flags = { maxWeightKg: null, bestE1rmKg: null, volumeKg: null, repsAtWeight: [] }
const noChange = { baselineSessionId: null, maxWeightKg: null, totalReps: null, volumeKg: null, bestE1rmKg: null, sameWeightReps: null }

function benchWorkout(n: number, sets: [number, number, ('normal' | 'warmup')?][], extra: Partial<ComparisonWorkout> = {}): ComparisonWorkout {
  const working = sets.filter(([, , type]) => type !== 'warmup')
  const e1rm = Math.max(...working.map(([w, r]) => Math.round(w * (1 + r / 30) * 10) / 10))
  return {
    sessionId: `66a00000000000000000000${n}`,
    startedAt: `2026-11-${String(n * 3).padStart(2, '0')}T10:00:00.000Z`,
    localStartDate: `2026-11-${String(n * 3).padStart(2, '0')}`,
    timeZone: 'UTC',
    routineName: 'Push Day',
    sets: sets.map(([weightKg, reps, type]) => ({ type: type ?? 'normal', weightKg, reps, e1rmKg: type === 'warmup' ? null : Math.round(weightKg * (1 + reps / 30) * 10) / 10 })),
    metrics: { maxWeightKg: Math.max(...working.map(([w]) => w)), completedSets: working.length, totalReps: working.reduce((s, [, r]) => s + r, 0), volumeKg: working.reduce((s, [w, r]) => s + w * r, 0), bestE1rmKg: e1rm },
    changes: noChange,
    records: flags,
    ...extra,
  }
}

const SIX: ComparisonWorkout[] = [
  benchWorkout(1, [[70, 8], [70, 8], [70, 7]], { records: { ...flags, maxWeightKg: 'initial', bestE1rmKg: 'initial', volumeKg: 'initial' } }),
  benchWorkout(2, [[72.5, 8], [72.5, 7]], { changes: { ...noChange, baselineSessionId: '66a000000000000000000001', maxWeightKg: 3.6, totalReps: -34.8, volumeKg: -31, bestE1rmKg: 3.6 } }),
  benchWorkout(3, [[40, 10, 'warmup'], [75, 8], [75, 8], [75, 6]], { changes: { ...noChange, baselineSessionId: '66a000000000000000000002', maxWeightKg: 3.4, totalReps: 46.7, volumeKg: 51.7, bestE1rmKg: 3.4 }, records: { ...flags, maxWeightKg: 'new', bestE1rmKg: 'new', volumeKg: 'new' } }),
  benchWorkout(4, [[75, 9], [75, 8]], { changes: { ...noChange, baselineSessionId: '66a000000000000000000003', maxWeightKg: 0, totalReps: -22.7, volumeKg: -22.7, bestE1rmKg: 1.6, sameWeightReps: { weightKg: 75, reps: 9, previousReps: 8, percent: 12.5 } }, records: { ...flags, maxWeightKg: 'tie', repsAtWeight: [{ weightKg: 75, reps: 9, status: 'new' }] } }),
  benchWorkout(5, [[77.5, 6]], { changes: { ...noChange, baselineSessionId: '66a000000000000000000004', maxWeightKg: 3.3, totalReps: -64.7, volumeKg: -65.6, bestE1rmKg: -3.3 } }),
  benchWorkout(6, [[80, 8], [80, 6]], { changes: { ...noChange, baselineSessionId: '66a000000000000000000005', maxWeightKg: 3.2, totalReps: 133.3, volumeKg: 106.5, bestE1rmKg: 8.1, sameWeightReps: null }, records: { ...flags, maxWeightKg: 'new', bestE1rmKg: 'new' } }),
]

function bench(count: number): ExerciseComparison {
  const workouts = SIX.slice(-count)
  const first = workouts[0]!.metrics.bestE1rmKg!
  const last = workouts.at(-1)!.metrics.bestE1rmKg!
  return {
    routine: { routineId: routines[0]!.routineId, name: 'Push Day', deleted: false },
    exerciseKey: BENCH,
    exercise: { name: 'Barbell Bench Press', loadType: 'external', loading: 'bilateral' },
    workouts,
    records: { maxWeightKg: { value: 80, sessionId: SIX[5]!.sessionId, startedAt: SIX[5]!.startedAt }, bestE1rmKg: { value: 101.3, sessionId: SIX[5]!.sessionId, startedAt: SIX[5]!.startedAt }, maxVolumeKg: { value: 1650, sessionId: SIX[2]!.sessionId, startedAt: SIX[2]!.startedAt }, maxReps: { value: 9, sessionId: SIX[3]!.sessionId, startedAt: SIX[3]!.startedAt } },
    strength: { metric: 'bestE1rmKg', available: true, reason: null, from: first, to: last, percent: Math.round(((last - first) / first) * 1000) / 10 },
    otherConventionWorkouts: 0,
  }
}

const pushUps: ExerciseComparison = {
  routine: { routineId: routines[0]!.routineId, name: 'Push Day', deleted: false },
  exerciseKey: PUSH_UP,
  exercise: { name: 'Push-up', loadType: 'bodyweight', loading: 'bilateral' },
  workouts: [
    { ...benchWorkout(5, [[0, 15]]), sets: [{ type: 'normal', weightKg: null, reps: 15, e1rmKg: null }], metrics: { maxWeightKg: null, completedSets: 1, totalReps: 15, volumeKg: null, bestE1rmKg: null } },
    {
      ...benchWorkout(6, [[0, 18]]),
      sets: [{ type: 'normal', weightKg: null, reps: 18, e1rmKg: null }, { type: 'normal', weightKg: null, reps: 14, e1rmKg: null }],
      metrics: { maxWeightKg: null, completedSets: 2, totalReps: 32, volumeKg: null, bestE1rmKg: null },
      changes: { ...noChange, baselineSessionId: '66a000000000000000000005', totalReps: 113.3, sameWeightReps: { weightKg: null, reps: 18, previousReps: 15, percent: 20 } },
    },
  ],
  records: { maxWeightKg: null, bestE1rmKg: null, maxVolumeKg: null, maxReps: { value: 18, sessionId: SIX[5]!.sessionId, startedAt: SIX[5]!.startedAt } },
  strength: { metric: 'bestE1rmKg', available: false, reason: 'bodyweight', from: null, to: null, percent: null },
  otherConventionWorkouts: 0,
}

let urls: URL[]
function stubApi(handler: (url: URL) => unknown) {
  urls = []
  vi.stubEnv('VITE_API_BASE_URL', '/api')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const url = new URL(String(input), 'http://localhost')
      urls.push(url)
      const body = handler(url)
      return body instanceof Response ? body : Response.json(body)
    }),
  )
}

const standard = (url: URL) => {
  if (url.pathname.endsWith('/exercise-comparison/options')) return { routines }
  if (url.pathname.endsWith('/exercise-comparison')) return url.searchParams.get('exerciseKey') === PUSH_UP ? pushUps : bench(Number(url.searchParams.get('workouts')))
  throw new Error(`unexpected ${url}`)
}

function renderProgress(path = '/progress') {
  const router = createMemoryRouter([{ path: '/progress', element: <ProgressView /> }], { initialEntries: [path] })
  render(<RouterProvider router={router} />)
  return router
}

const params = (router: ReturnType<typeof renderProgress>) => new URLSearchParams(router.state.location.search)
const lastComparison = () => urls.filter((url) => url.pathname.endsWith('/exercise-comparison')).at(-1)!

describe('Exercise progress tab', () => {
  it('is the default tab; the most recent routine and its first trained exercise are chosen; Overview keeps the old page', async () => {
    stubApi((url) => (url.pathname.includes('exercise-comparison') ? standard(url) : url.pathname.endsWith('/personal-records') ? { records: [] } : { range: '12', currentWeek: '2026-11-23', firstWeek: '2026-11-23', weeks: [] }))
    const router = renderProgress()
    expect(screen.getByRole('tab', { name: 'Exercise progress' }).getAttribute('aria-selected')).toBe('true')
    expect(await screen.findByRole('heading', { name: 'Workout by workout' })).toBeTruthy()
    expect((screen.getByLabelText('Routine') as HTMLSelectElement).value).toBe(routines[0]!.routineId)
    expect((screen.getByLabelText('Exercise') as HTMLSelectElement).value).toBe(BENCH)
    expect(lastComparison().searchParams.toString()).toBe(`routineId=${routines[0]!.routineId}&exerciseKey=${encodeURIComponent(BENCH)}&workouts=3`)
    await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Overview' })))
    expect(params(router).get('tab')).toBe('overview')
    expect(await screen.findByRole('heading', { name: 'No progress to show yet' })).toBeTruthy()
  })

  it('Last workout, Last 3 and Last 6 show 2, 3 and 6 columns, oldest first, latest highlighted; kept in the URL', async () => {
    stubApi(standard)
    const router = renderProgress()
    const columns = async () => {
      await screen.findByRole('heading', { name: 'Workout by workout' })
      return [...screen.getByRole('table', { name: /^Barbell Bench Press: the last/ }).querySelectorAll<HTMLElement>('thead th')].slice(1)
    }
    expect(await columns()).toHaveLength(3)
    for (const [label, count] of [['Last workout', 2], ['Last 6 workouts', 6], ['Last 3 workouts', 3]] as const) {
      await act(async () => fireEvent.click(screen.getByRole('button', { name: label })))
      expect(screen.getByRole('button', { name: label }).getAttribute('aria-pressed')).toBe('true')
      const headers = await columns()
      expect(headers).toHaveLength(count)
      expect(params(router).get('workouts')).toBe(String(count))
      expect(headers.at(-1)!.textContent).toContain('Latest')
      expect(headers.at(-1)!.className).toContain('bg-primary-subtle')
      expect(headers[0]!.className).not.toContain('bg-primary-subtle')
    }
    // Oldest left: 3, 6, ... in date order.
    const dates = (await columns()).map((header) => header.querySelector('time')!.getAttribute('datetime'))
    expect(dates).toEqual(['2026-11-12', '2026-11-15', '2026-11-18'])
  })

  it('routine and exercise selectors depend on each other, use ids, and say which routines or exercises are past ones', async () => {
    stubApi(standard)
    const router = renderProgress()
    await screen.findByRole('heading', { name: 'Workout by workout' })
    const routine = screen.getByLabelText('Routine') as HTMLSelectElement
    expect([...routine.options].map((option) => option.text)).toEqual(['Push Day', 'Old Legs (deleted)', 'Without a routine', 'Pull Day'])
    expect([...(screen.getByLabelText('Exercise') as HTMLSelectElement).options].map((option) => option.text)).toEqual(['Barbell Bench Press', 'Push-up', 'Cable Fly (no longer in this routine)'])

    await act(async () => fireEvent.change(screen.getByLabelText('Exercise'), { target: { value: PUSH_UP } }))
    expect(params(router).get('exerciseKey')).toBe(PUSH_UP)
    expect(await screen.findByText('at bodyweight (+20%)')).toBeTruthy()

    await act(async () => fireEvent.change(routine, { target: { value: 'none' } }))
    expect(params(router).get('routine')).toBe('none')
    // The exercise resets to the new routine's own.
    expect(params(router).get('exerciseKey')).toBeNull()
    expect(lastComparison().searchParams.get('routineId')).toBe('none')
    expect(lastComparison().searchParams.get('exerciseKey')).toBe(PUSH_UP)
  })

  it('summary cards: latest working weight and 1RM with changes, the all-time record and the strength change, each defined', async () => {
    stubApi(standard)
    renderProgress('/progress?workouts=3')
    const summary = await screen.findByLabelText('Summary')
    const text = summary.textContent!.replace(/\s+/g, ' ')
    expect(text).toContain('Working weight80 kg')
    expect(text).toContain('Up +3.2% vs previous workout')
    expect(text).toContain('Estimated 1RM101.3 kg')
    expect(text).toContain('Personal record101.3 kg')
    expect(text).toContain('Strength change+3.9%')
    expect(text).toContain('97.5 kg → 101.3 kg')
    expect(text).toContain('Heaviest working set, latest workout')
    expect(text).toContain('An estimate, not a tested maximum')
  })

  it('a negative change says down; bodyweight has no 1RM or strength change', async () => {
    stubApi((url) => (url.pathname.endsWith('/exercise-comparison') && url.searchParams.get('workouts') === '2' ? { ...bench(2), workouts: [SIX[3]!, SIX[4]!] } : standard(url)))
    renderProgress('/progress?workouts=2')
    const summary = await screen.findByLabelText('Summary')
    expect(summary.textContent).toContain('Down −3.3% vs previous workout')

    cleanup()
    stubApi(standard)
    renderProgress(`/progress?exerciseKey=${encodeURIComponent(PUSH_UP)}`)
    expect(await screen.findByText('at bodyweight (+20%)')).toBeTruthy()
    const cards = screen.getByLabelText('Summary')
    expect(cards.textContent).toContain('Not estimated for bodyweight exercises.')
    expect(cards.textContent).toContain('Added weightBodyweight')
    expect(cards.textContent).toContain('Most reps in a set')
  })

  it('table: working sets numbered on their own, warm-ups apart, a dash for a missing set, records and same-weight reps', async () => {
    stubApi(standard)
    renderProgress('/progress?workouts=6')
    const table = await screen.findByRole('table', { name: /^Barbell Bench Press: the last/ })
    const row = (label: string) => within(table).getAllByRole('row').find((r) => within(r).queryByRole('rowheader')?.textContent?.startsWith(label))!
    const cells = (label: string) => within(row(label)).getAllByRole('cell').map((cell) => cell.textContent)
    expect(cells('Set 1')).toEqual(['70 kg × 8', '72.5 kg × 8', '75 kg × 8', '75 kg × 9', '77.5 kg × 6', '80 kg × 8'])
    expect(cells('Set 3')).toEqual(['70 kg × 7', '—none', '75 kg × 6', '—none', '—none', '—none'])
    expect(cells('Warm-ups')[2]).toBe('40 kg × 10')
    expect(cells('Reps at same weight')[3]).toBe('+1 repat 75 kg (+12.5%)')
    // The first workout is the baseline: one neutral label, no trophy, not counted as an improvement.
    expect(cells('Records')[0]).toBe('Initial record')
    expect(cells('Records')[3]).toContain('Tied weight')
    expect(cells('Records')[3]).toContain('New reps · 75 kg')
    // The first column has no earlier workout shown: no change.
    expect(cells('Working weight').length).toBe(6)
    expect(screen.getByRole('region', { name: 'Comparison table (scrolls sideways)' }).getAttribute('tabindex')).toBe('0')
  })

  it('charts: area, bar with a metric choice, radar of first and latest, lines indexed to 100 with show/hide; each with a data table', async () => {
    stubApi(standard)
    renderProgress('/progress?workouts=3')
    await screen.findByRole('heading', { name: 'Performance analytics' })
    const analytics = screen.getByRole('region', { name: 'Performance analytics' })
    expect(within(analytics).getByRole('tab', { name: 'Area' }).getAttribute('aria-selected')).toBe('true')
    expect(within(analytics).getByRole('img').querySelector('title')!.textContent).toContain('Estimated 1RM by workout')
    expect(within(analytics).getByRole('button', { name: /^Nov 18 \(latest\): Estimated 1RM 101.3 kg$/ })).toBeTruthy()

    await act(async () => fireEvent.click(within(analytics).getByRole('tab', { name: 'Bar' })))
    await act(async () => fireEvent.change(within(analytics).getByLabelText('Metric'), { target: { value: 'volumeKg' } }))
    expect(within(analytics).getByRole('img').querySelector('title')!.textContent).toContain('Volume by workout')
    expect(analytics.querySelectorAll('rect')).toHaveLength(3)

    await act(async () => fireEvent.click(within(analytics).getByRole('tab', { name: 'Radar' })))
    expect(within(analytics).getByRole('img').querySelector('title')!.textContent).toMatch(/first and latest workout/)
    expect(analytics.textContent).toContain('it isn’t a fitness score')

    await act(async () => fireEvent.click(within(analytics).getByRole('tab', { name: 'Lines' })))
    expect(within(analytics).getByRole('img').querySelector('title')!.textContent).toContain('Trends, first workout = 100')
    const weight = within(analytics).getByRole('button', { name: 'Working weight' })
    expect(weight.getAttribute('aria-pressed')).toBe('true')
    await act(async () => fireEvent.click(weight))
    expect(weight.getAttribute('aria-pressed')).toBe('false')
    expect(within(analytics).getByRole('img').querySelector('title')!.textContent).not.toContain('Working weight')
    expect(within(analytics).getAllByText('Show data').length).toBeGreaterThan(0)
  })

  it('one workout: no comparison, no radar or trends, never invented values', async () => {
    stubApi((url) => (url.pathname.endsWith('/exercise-comparison') ? { ...bench(3), workouts: [SIX[0]!], strength: { metric: 'bestE1rmKg', available: false, reason: 'single', from: null, to: null, percent: null } } : standard(url)))
    renderProgress()
    expect(await screen.findByText('Only one completed workout so far: nothing to compare with yet.')).toBeTruthy()
    expect(screen.getByLabelText('Summary').textContent).toContain('Needs at least two workouts.')
    const analytics = screen.getByRole('region', { name: 'Performance analytics' })
    await act(async () => fireEvent.click(within(analytics).getByRole('tab', { name: 'Radar' })))
    expect(analytics.textContent).toContain('appears after your second workout')
    expect(screen.queryByText(/NaN|Infinity/)).toBeNull()
  })

  it('states: loading, error with retry, offline, server waking up, nothing trained yet, an exercise not done yet', async () => {
    let mode: 'fail' | 'waking' | 'ok' = 'fail'
    stubApi((url) => {
      if (url.pathname.endsWith('/options')) {
        if (mode === 'fail') return Response.json({ error: { code: 'INTERNAL_ERROR', message: 'x' } }, { status: 500 })
        if (mode === 'waking') return Response.json({ error: { code: 'UPSTREAM_UNAVAILABLE', message: 'x' } }, { status: 503 })
      }
      return standard(url)
    })
    renderProgress()
    expect(screen.getByLabelText('Loading exercise progress')).toBeTruthy()
    expect(await screen.findByText('Couldn’t load your routines')).toBeTruthy()
    mode = 'waking'
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry' })))
    expect(await screen.findByText('The server is starting up')).toBeTruthy()
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    await act(async () => window.dispatchEvent(new Event('offline')))
    expect(screen.getByText('You’re offline')).toBeTruthy()
    vi.restoreAllMocks()
    mode = 'ok'
    await act(async () => window.dispatchEvent(new Event('online')))
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry' })))
    expect(await screen.findByRole('heading', { name: 'Workout by workout' })).toBeTruthy()

    cleanup()
    stubApi((url) => (url.pathname.endsWith('/options') ? { routines: [] } : standard(url)))
    renderProgress()
    expect(await screen.findByRole('heading', { name: 'Nothing to compare yet' })).toBeTruthy()

    cleanup()
    stubApi((url) => (url.pathname.endsWith('/exercise-comparison') ? { ...bench(3), routine: { routineId: routines[3]!.routineId, name: 'Pull Day', deleted: false }, exercise: null, workouts: [], strength: null } : standard(url)))
    renderProgress(`/progress?routine=${routines[3]!.routineId}`)
    expect(await screen.findByText(/No completed workouts of Barbell Row in Pull Day yet/)).toBeTruthy()
  })
})

describe('comparison payload', () => {
  it('rejects unexpected answers instead of drawing them', () => {
    expect(parseExerciseComparison(bench(3))).toBeTruthy()
    expect(() => parseExerciseComparison({ ...bench(3), workouts: [{ ...SIX[0], metrics: { ...SIX[0]!.metrics, volumeKg: 'big' } }] })).toThrow()
    expect(() => parseExerciseComparison({ ...bench(3), strength: { ...bench(3).strength, reason: 'other' } })).toThrow()
  })
})
