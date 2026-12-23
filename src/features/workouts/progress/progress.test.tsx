import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { compareWithLastWeek, parseRange, repsRecordLabel, totalRepsLabel, weightRecordLabel } from '@/features/workouts/progress/progress-format'
import ProgressView from '@/features/workouts/progress/ProgressView'
import TrendChart from '@/features/workouts/progress/TrendChart'
import { formatKg } from '@/features/workouts/session/workout-format'
import type { ExerciseProgress, ExerciseWeekly, RecordListEntry, WeeklyAnalytics, WeeklySummaryRow } from '@/types/workout-history'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('progress labels', () => {
  it('reads the range from the URL with a 12-week default', () => {
    expect(parseRange('4')).toBe('4')
    expect(parseRange('all')).toBe('all')
    expect(parseRange('13')).toBe('12')
    expect(parseRange(null)).toBe('12')
  })
  it('compares with last week; nothing to compare gives null', () => {
    expect(compareWithLastWeek(5, 3, String)).toBe('+2 vs last week')
    expect(compareWithLastWeek(1000, 1250.5, formatKg)).toBe('−250.5 kg vs last week')
    expect(compareWithLastWeek(2, 2, String)).toBe('Same as last week')
    expect(compareWithLastWeek(null, 2, String)).toBeNull()
    expect(compareWithLastWeek(2, null, String)).toBeNull()
  })
  it('names records by loading convention', () => {
    expect(weightRecordLabel('paired', 'external')).toBe('Heaviest (each dumbbell)')
    expect(weightRecordLabel('unilateral', 'external')).toBe('Heaviest (per side)')
    expect(weightRecordLabel('bilateral', 'bodyweight')).toBe('Most added weight')
    expect(repsRecordLabel('paired')).toBe('Most reps per arm')
    expect(totalRepsLabel('unilateral')).toBe('Total reps (both sides)')
  })
})

describe('TrendChart', () => {
  it('draws gaps for missing weeks, describes the data and lists every value', () => {
    render(
      <TrendChart
        title="Heaviest weight by week"
        kind="line"
        format={formatKg}
        points={[
          { key: 'a', label: '2 Nov', value: 60 },
          { key: 'b', label: '9 Nov', value: null },
          { key: 'c', label: '16 Nov', value: 62.5, record: true },
          { key: 'd', label: '23 Nov', value: 65, partial: true },
        ]}
      />,
    )
    const chart = screen.getByRole('img')
    expect(chart.textContent).toBe('Heaviest weight by week, 2 Nov to 23 Nov: from 60 kg to 65 kg; 1 week without data.')
    // Two lines: the gap is never drawn as zero.
    expect(chart.querySelectorAll('polyline')).toHaveLength(2)
    const rows = within(screen.getByRole('table', { name: 'Heaviest weight by week' })).getAllByRole('row').slice(1)
    expect(rows.map((row) => row.textContent)).toEqual(['2 Nov60 kg', '9 NovNo data', '16 Nov62.5 kg · New record', '23 Nov (so far)65 kg'])
  })
})

const week = (weekStart: string, overrides: Partial<WeeklySummaryRow> = {}): WeeklySummaryRow => ({
  weekStart,
  weekEnd: weekStart,
  partial: false,
  workouts: 0,
  durationMs: 0,
  averageDurationMs: null,
  completedSets: 0,
  warmupSets: 0,
  totalReps: 0,
  volumeKg: 0,
  activeSetMs: 0,
  restMs: 0,
  transitionMs: 0,
  unattributedMs: 0,
  untimedSets: 0,
  ...overrides,
})

const weekly = (range: WeeklyAnalytics['range'], weeks: WeeklySummaryRow[]): WeeklyAnalytics => ({ range, currentWeek: weeks[weeks.length - 1]!.weekStart, firstWeek: weeks[0]!.weekStart, weeks })
const flags = { maxWeightKg: false, maxReps: false, volumeKg: false, bestE1rmKg: false }

const records: RecordListEntry[] = [
  { recordKey: 'catalog:bench|external|bilateral', exerciseKey: 'catalog:bench', name: 'Bench Press', loadType: 'external', loading: 'bilateral', workouts: 2, lastPerformedAt: '2026-11-24T16:00:00.000Z', maxWeightKg: 62.5, bestE1rmKg: 78.13, maxReps: 8, maxVolumeKg: 1000, maxTotalReps: 16 },
  { recordKey: 'catalog:pullup|bodyweight|bilateral', exerciseKey: 'catalog:pullup', name: 'Pull-up', loadType: 'bodyweight', loading: 'bilateral', workouts: 1, lastPerformedAt: '2026-11-20T16:00:00.000Z', maxWeightKg: null, bestE1rmKg: null, maxReps: 12, maxVolumeKg: null, maxTotalReps: 30 },
]

const pullupWeekly: ExerciseWeekly = {
  exerciseKey: 'catalog:pullup',
  name: 'Pull-up',
  range: '4',
  currentWeek: '2026-11-23',
  firstWeek: '2026-11-02',
  series: [
    {
      recordKey: 'catalog:pullup|bodyweight|bilateral',
      loadType: 'bodyweight',
      loading: 'bilateral',
      records: { maxWeightKg: null, maxReps: 12, maxVolumeKg: null, bestE1rmKg: null, maxTotalReps: 30 },
      weeks: ['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23'].map((weekStart, index) => ({
        weekStart,
        partial: index === 3,
        workouts: index === 2 ? 1 : 0,
        maxWeightKg: null,
        totalReps: index === 2 ? 30 : null,
        volumeKg: null,
        bestE1rmKg: null,
        newRecords: flags,
      })),
    },
  ],
}

const pullupProgress: ExerciseProgress = {
  exerciseKey: 'catalog:pullup',
  name: 'Pull-up',
  previous: { sessionId: 's1', startedAt: '2026-11-20T16:00:00.000Z', loadType: 'bodyweight', loading: 'bilateral', sets: [{ type: 'normal', reps: 12 }, { type: 'normal', reps: 10 }] },
  series: [
    {
      recordKey: 'catalog:pullup|bodyweight|bilateral',
      loadType: 'bodyweight',
      loading: 'bilateral',
      records: pullupWeekly.series[0]!.records,
      totalPoints: 1,
      points: [{ sessionId: '66a000000000000000000001', startedAt: '2026-11-20T16:00:00.000Z', localStartDate: '2026-11-20', routineName: 'Back Day', completedSets: 3, reps: 30, totalReps: 30, maxWeightKg: null, maxReps: 12, volumeKg: null, bestE1rmKg: null, newRecords: flags }],
    },
  ],
}

let urls: string[]
function stubApi(handler: (url: URL) => unknown) {
  urls = []
  vi.stubEnv('VITE_API_BASE_URL', '/api')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      urls.push(String(input))
      const body = handler(new URL(String(input), 'http://localhost'))
      return body instanceof Response ? body : Response.json(body)
    }),
  )
}

function renderProgress(path = '/progress') {
  const router = createMemoryRouter([{ path: '/progress', element: <ProgressView /> }], { initialEntries: [path] })
  render(<RouterProvider router={router} />)
  return router
}

describe('Progress page, Overview tab (FIT-43, FIT-44)', () => {
  it('without completed workouts shows one empty state, never zero records', async () => {
    stubApi((url) => (url.pathname.endsWith('/personal-records') ? { records: [] } : weekly('12', [week('2026-11-23', { partial: true })])))
    renderProgress('/progress?tab=overview')
    expect(await screen.findByRole('heading', { name: 'No progress to show yet' })).toBeTruthy()
    expect(screen.queryByText(/0 kg/)).toBeNull()
  })

  it('compares this week so far with last week and keeps the range in the URL', async () => {
    stubApi((url) => {
      if (url.pathname.endsWith('/personal-records')) return { records }
      if (url.pathname.endsWith('/workout-analytics/weekly')) {
        return weekly(url.searchParams.get('range') as '4', [
          week('2026-11-16', { workouts: 2, completedSets: 10, volumeKg: 2000, durationMs: 7_200_000, averageDurationMs: 3_600_000 }),
          week('2026-11-23', { partial: true, workouts: 1, completedSets: 6, volumeKg: 1250, durationMs: 3_000_000, averageDurationMs: 3_000_000, untimedSets: 2, unattributedMs: 90_000 }),
        ])
      }
      if (url.pathname.endsWith('/weekly')) return { ...pullupWeekly, exerciseKey: 'catalog:bench', name: 'Bench Press' }
      return { ...pullupProgress, exerciseKey: 'catalog:bench' }
    })
    const router = renderProgress('/progress?tab=overview&range=4')
    expect(await screen.findByRole('heading', { name: 'This week (so far)' })).toBeTruthy()
    expect(screen.getByText('−1 vs last week')).toBeTruthy()
    expect(screen.getByText('−750 kg vs last week')).toBeTruthy()
    expect(screen.getByText(/2 sets were logged without the timer/)).toBeTruthy()
    expect(urls.find((url) => url.includes('workout-analytics'))).toMatch(/range=4&timeZone=/)
    expect(screen.getByRole('button', { name: '4 weeks' }).getAttribute('aria-pressed')).toBe('true')
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'All time' })))
    expect(router.state.location.search).toBe('?tab=overview&range=all')
    expect(await screen.findByRole('heading', { name: 'This week (so far)' })).toBeTruthy()
    expect(urls.filter((url) => url.includes('workout-analytics')).at(-1)).toMatch(/range=all/)
  })

  it('shows a bodyweight exercise by reps: no weight or 1RM record, gaps instead of zeros', async () => {
    stubApi((url) => {
      if (url.pathname.endsWith('/personal-records')) return { records }
      if (url.pathname.endsWith('/workout-analytics/weekly')) return weekly('4', [week('2026-11-16', { workouts: 1 }), week('2026-11-23', { partial: true })])
      if (url.pathname.endsWith('/weekly')) return pullupWeekly
      return pullupProgress
    })
    const router = renderProgress('/progress?tab=overview&exercise=catalog%3Apullup&range=4')
    expect(await screen.findByText('Recent workouts')).toBeTruthy()
    const section = screen.getByRole('region', { name: 'Records and trends' })
    expect(section.textContent).toContain('Most reps in a set12')
    expect(section.textContent).not.toContain('Estimated 1RM')
    expect(section.textContent).not.toContain('Most added weight')
    expect(section.textContent).toContain('Last time')
    expect(section.textContent).toContain('1 workout in total')
    expect(section.textContent).toContain('Bodyweight × 12, Bodyweight × 10')
    expect(within(section).getByRole('img').textContent).toContain('3 weeks without data')
    expect(within(section).getByRole('link', { name: 'Back Day' }).getAttribute('href')).toBe('/workouts/history/66a000000000000000000001')
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'View Bench Press' })))
    expect(new URLSearchParams(router.state.location.search).get('exercise')).toBe('catalog:bench')
  })

  it('shows an error with retry when the weekly summary fails', async () => {
    let fail = true
    stubApi((url) => {
      if (url.pathname.endsWith('/personal-records')) return { records: [] }
      if (fail) return Response.json({ error: { code: 'INTERNAL_ERROR', message: 'x' } }, { status: 500 })
      return weekly('12', [week('2026-11-23', { partial: true, workouts: 1, completedSets: 3 })])
    })
    renderProgress('/progress?tab=overview')
    expect(await screen.findByText('Couldn’t load the weekly summary')).toBeTruthy()
    fail = false
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry' })))
    expect(await screen.findByRole('heading', { name: 'This week (so far)' })).toBeTruthy()
  })
})
