import { Dumbbell, LineChart } from 'lucide-react'
import { useCallback, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { Alert, Button, Card, EmptyState, Select, Skeleton, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui'
import { ROUTES } from '@/constants/routes'
import ExerciseComparisonView from '@/features/workouts/progress/comparison/ExerciseComparisonView'
import ExerciseProgressPanel from '@/features/workouts/progress/ExerciseProgressPanel'
import { compareWithLastWeek, deviceTimeZone, parseRange, RANGE_OPTIONS, weekLabel } from '@/features/workouts/progress/progress-format'
import TrendChart from '@/features/workouts/progress/TrendChart'
import { useLoad } from '@/features/workouts/progress/use-load'
import { formatDuration } from '@/features/workouts/session/timers'
import { formatCount, formatKg, formatVolume, TOTAL_REPS_NOTE } from '@/features/workouts/session/workout-format'
import { fetchPersonalRecords, fetchWeeklyAnalytics } from '@/services/api/workout-history'
import type { RecordListEntry, WeekRange, WeeklyAnalytics, WeeklySummaryRow } from '@/types/workout-history'
import { cn } from '@/utils/cn'

type WeeklyMetric = 'volumeKg' | 'completedSets' | 'workouts' | 'totalReps' | 'durationMs'

const WEEKLY_METRICS: readonly { value: WeeklyMetric; label: string; format: (value: number) => string }[] = [
  { value: 'volumeKg', label: 'Volume', format: formatKg },
  { value: 'completedSets', label: 'Working sets', format: formatCount },
  { value: 'workouts', label: 'Workouts', format: formatCount },
  { value: 'totalReps', label: 'Total reps', format: formatCount },
  { value: 'durationMs', label: 'Workout time', format: formatDuration },
]

function RangePicker({ value, onChange }: { value: WeekRange; onChange: (range: WeekRange) => void }) {
  return (
    <div role="group" aria-label="Period" className="inline-flex w-full rounded-control bg-surface-muted p-1 sm:w-auto">
      {RANGE_OPTIONS.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={cn(
            'focus-ring min-h-11 flex-1 rounded-control px-3 text-label transition-colors sm:flex-none',
            option.value === value ? 'bg-surface text-foreground shadow-sm' : 'text-foreground-muted hover:text-foreground',
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

function Stat({ label, value, comparison }: { label: string; value: string; comparison?: string | null }) {
  return (
    <div className="flex flex-col">
      <dt className="text-caption text-foreground-muted">{label}</dt>
      <dd className="flex flex-col">
        <span className="text-h4 text-foreground tabular-nums">{value}</span>
        {comparison && <span className="text-caption text-foreground-muted tabular-nums">{comparison}</span>}
      </dd>
    </div>
  )
}

function ThisWeek({ current, previous }: { current: WeeklySummaryRow; previous: WeeklySummaryRow | null }) {
  const compare = (key: keyof WeeklySummaryRow, format: (value: number) => string) =>
    compareWithLastWeek(current[key] as number | null, previous ? (previous[key] as number | null) : null, format)
  return (
    <Card padding="sm" className="flex flex-col gap-3">
      <div className="flex flex-col">
        <h3 className="text-h4 text-foreground">
          This week <span className="text-foreground-muted">(so far)</span>
        </h3>
        <p className="text-caption text-foreground-muted">
          {weekLabel(current.weekStart)} – {weekLabel(current.weekEnd)} · the week isn’t over, so it’s compared with all of last week.
        </p>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
        <Stat label="Workouts" value={formatCount(current.workouts)} comparison={compare('workouts', formatCount)} />
        <Stat label="Workout time" value={formatDuration(current.durationMs)} comparison={compare('durationMs', formatDuration)} />
        <Stat label="Average workout" value={current.averageDurationMs === null ? '—' : formatDuration(current.averageDurationMs)} comparison={compare('averageDurationMs', formatDuration)} />
        <Stat label="Working sets" value={formatCount(current.completedSets)} comparison={compare('completedSets', formatCount)} />
        <Stat label="Total reps" value={formatCount(current.totalReps)} comparison={compare('totalReps', formatCount)} />
        <Stat
          label="Volume"
          value={formatVolume(current.volumeKg)}
          // No loaded sets in either week: nothing to compare (never "0 kg").
          comparison={current.volumeKg > 0 && previous && previous.volumeKg > 0 ? compare('volumeKg', formatKg) : null}
        />
        <Stat label="Set time" value={formatDuration(current.activeSetMs)} comparison={compare('activeSetMs', formatDuration)} />
        <Stat label="Rest" value={formatDuration(current.restMs)} comparison={compare('restMs', formatDuration)} />
      </dl>
      {current.untimedSets > 0 && (
        <p className="text-caption text-foreground-muted">
          {formatCount(current.untimedSets)} {current.untimedSets === 1 ? 'set was' : 'sets were'} logged without the timer: {formatDuration(current.unattributedMs)} around them isn’t counted as set time or rest.
        </p>
      )}
    </Card>
  )
}

function WeeklySection({ analytics }: { analytics: WeeklyAnalytics }) {
  const [metric, setMetric] = useState<WeeklyMetric>('volumeKg')
  const { weeks } = analytics
  const current = weeks[weeks.length - 1]
  const previous = weeks.length > 1 ? weeks[weeks.length - 2]! : null
  const chosen = WEEKLY_METRICS.find((option) => option.value === metric) ?? WEEKLY_METRICS[0]!
  const spansYears = weeks.length > 0 && weeks[0]!.weekStart.slice(0, 4) !== weeks[weeks.length - 1]!.weekStart.slice(0, 4)
  const totals = weeks.reduce((sum, week) => ({ workouts: sum.workouts + week.workouts, sets: sum.sets + week.completedSets, volume: sum.volume + week.volumeKg }), { workouts: 0, sets: 0, volume: 0 })
  const period = RANGE_OPTIONS.find((option) => option.value === analytics.range)?.label.toLowerCase() ?? ''

  return (
    <section aria-labelledby="progress-weekly" className="flex flex-col gap-3">
      <h2 id="progress-weekly" className="text-h3 text-foreground">
        Weekly summary
      </h2>
      {current && <ThisWeek current={current} previous={previous} />}
      <Card padding="sm" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <p className="text-body-sm text-foreground-muted">
            {analytics.range === 'all' ? 'All time' : `Last ${period}`}: {formatCount(totals.workouts)} {totals.workouts === 1 ? 'workout' : 'workouts'}, {formatCount(totals.sets)} working sets{totals.volume > 0 && `, ${formatKg(Math.round(totals.volume * 100) / 100)}`}
          </p>
          <Select
            label="Chart"
            options={WEEKLY_METRICS.map(({ value, label }) => ({ value, label }))}
            value={metric}
            onChange={(event) => setMetric(event.target.value as WeeklyMetric)}
            containerClassName="w-44"
          />
        </div>
        {totals.workouts === 0 ? (
          <p className="text-body-sm text-foreground-muted">No completed workouts in this period.</p>
        ) : (
          <TrendChart
            title={`${chosen.label} by week`}
            kind="bar"
            format={chosen.format}
            points={weeks.map((week) => ({
              key: week.weekStart,
              label: weekLabel(week.weekStart, spansYears),
              // Volume of a week without loaded sets is not 0 kg: drawn and listed as no data.
              value: metric === 'volumeKg' && week.volumeKg === 0 ? null : week[metric],
              partial: week.partial,
            }))}
          />
        )}
        <p className="text-caption text-foreground-muted">
          Weeks run Monday to Sunday in the time zone where each workout was done; the dashed bar is this week so far. Warm-ups are not counted. {TOTAL_REPS_NOTE} Times are information only.
        </p>
      </Card>
    </section>
  )
}

function ExerciseSection({ records, exercise, range, timeZone, onSelect }: { records: RecordListEntry[]; exercise: string | null; range: WeekRange; timeZone: string; onSelect: (key: string) => void }) {
  // One entry per exercise (a convention change gives one exercise several record series).
  const exercises = useMemo(() => {
    const seen = new Map<string, string>()
    for (const record of records) if (!seen.has(record.exerciseKey)) seen.set(record.exerciseKey, record.name)
    return [...seen].map(([value, label]) => ({ value, label }))
  }, [records])
  const selected = exercise ?? exercises[0]?.value ?? null
  const known = exercises.some((option) => option.value === selected)

  return (
    <section aria-labelledby="progress-exercises" className="flex flex-col gap-3">
      <h2 id="progress-exercises" className="text-h3 text-foreground">
        Records and trends
      </h2>
      <Select
        label="Exercise"
        options={known || !selected ? exercises : [{ value: selected, label: 'Selected exercise' }, ...exercises]}
        value={selected ?? ''}
        onChange={(event) => onSelect(event.target.value)}
        containerClassName="max-w-sm"
      />
      {selected && <ExerciseProgressPanel key={selected} exerciseKey={selected} range={range} timeZone={timeZone} />}
      <PersonalRecords records={records} selected={selected} onSelect={onSelect} />
    </section>
  )
}

function PersonalRecords({ records, selected, onSelect }: { records: RecordListEntry[]; selected: string | null; onSelect: (key: string) => void }) {
  const best = (record: RecordListEntry) => {
    if (record.maxWeightKg !== null) return `${formatKg(record.maxWeightKg)}${record.bestE1rmKg !== null ? ` · est. 1RM ${formatKg(record.bestE1rmKg)}` : ''}`
    return record.maxReps !== null ? `${formatCount(record.maxReps)} reps` : '—'
  }
  return (
    <details className="rounded-card border border-border bg-surface px-4 py-2">
      <summary className="focus-ring flex min-h-11 cursor-pointer items-center rounded-control text-label text-foreground">All personal records ({records.length})</summary>
      <ul className="flex flex-col divide-y divide-border pb-1">
        {records.map((record) => (
          <li key={record.recordKey} className="flex items-center justify-between gap-3 py-2">
            <div className="flex min-w-0 flex-col">
              <span className="text-body-sm break-words text-foreground">{record.name}</span>
              <span className="text-caption text-foreground-muted tabular-nums">
                {best(record)} · {formatCount(record.workouts)} {record.workouts === 1 ? 'workout' : 'workouts'}
              </span>
            </div>
            <Button size="sm" variant="ghost" aria-pressed={record.exerciseKey === selected} onClick={() => onSelect(record.exerciseKey)}>
              View <span className="sr-only">{record.name}</span>
            </Button>
          </li>
        ))}
      </ul>
    </details>
  )
}

const loadRecords = (signal: AbortSignal) => fetchPersonalRecords({ signal })

function LoadError({ title, onRetry }: { title: string; onRetry: () => void }) {
  return (
    <Alert
      variant="danger"
      title={title}
      action={
        <Button size="sm" variant="outline" onClick={onRetry}>
          Retry
        </Button>
      }
    >
      Check your connection and try again.
    </Alert>
  )
}

/** The Overview tab: weekly summary, exercise records and trends (FIT-43, FIT-44), unchanged. */
function OverviewTab() {
  const [params, setParams] = useSearchParams()
  const range = parseRange(params.get('range'))
  const exercise = params.get('exercise')
  const [timeZone] = useState(deviceTimeZone)
  const [weekly, retryWeekly] = useLoad(useCallback((signal: AbortSignal) => fetchWeeklyAnalytics(range, timeZone, { signal }), [range, timeZone]))
  const [records, retryRecords] = useLoad(loadRecords)

  const update = (key: 'range' | 'exercise', value: string) =>
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous)
        next.set(key, value)
        return next
      },
      { replace: true },
    )

  const empty = records.status === 'ready' && records.data.length === 0 && weekly.status === 'ready' && weekly.data.weeks.every((week) => week.workouts === 0)

  if (empty) {
    return (
      <EmptyState
        icon={<LineChart />}
        title="No progress to show yet"
        description="Finish a workout and your weekly summary, records and trends appear here."
        headingLevel="h2"
        action={
          <Link to={ROUTES.workouts} className="focus-ring inline-flex min-h-11 items-center gap-2 rounded-control bg-primary px-4 text-label text-primary-foreground hover:bg-primary-hover">
            <Dumbbell className="size-4" aria-hidden="true" /> Go to workouts
          </Link>
        }
      />
    )
  }

  return (
    <div className="flex flex-col gap-6">
      <RangePicker value={range} onChange={(next) => update('range', next)} />
      {weekly.status === 'loading' && (
        <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading weekly summary">
          <Skeleton className="h-36 w-full rounded-card" />
          <Skeleton className="h-48 w-full rounded-card" />
        </div>
      )}
      {weekly.status === 'error' && <LoadError title="Couldn’t load the weekly summary" onRetry={retryWeekly} />}
      {weekly.status === 'ready' && <WeeklySection analytics={weekly.data} />}

      {records.status === 'loading' && <Skeleton className="h-48 w-full rounded-card" />}
      {records.status === 'error' && <LoadError title="Couldn’t load your records" onRetry={retryRecords} />}
      {records.status === 'ready' && records.data.length > 0 && <ExerciseSection records={records.data} exercise={exercise} range={range} timeZone={timeZone} onSelect={(key) => update('exercise', key)} />}
    </div>
  )
}

type ProgressTab = 'exercise' | 'overview'

/**
 * The Progress page: Exercise progress (default, FIT-56) compares one exercise workout by workout;
 * Overview keeps the weekly summary, records and trends (FIT-43, FIT-44). The tab is kept in the
 * URL (`tab=overview`), from completed workouts only.
 */
function ProgressView() {
  const [params, setParams] = useSearchParams()
  const tab: ProgressTab = params.get('tab') === 'overview' ? 'overview' : 'exercise'
  const select = (value: string) =>
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous)
        if (value === 'overview') next.set('tab', 'overview')
        else next.delete('tab')
        return next
      },
      { replace: true },
    )

  return (
    <section className="flex flex-col gap-6" aria-labelledby="page-title">
      <header className="flex flex-col gap-1">
        <h1 id="page-title" className="text-h2 text-foreground">
          Progress
        </h1>
        <p className="text-body-sm text-foreground-muted">From your completed workouts.</p>
      </header>
      <Tabs value={tab} onValueChange={select} variant="underline" className="gap-6">
        <TabsList aria-label="Progress views">
          <TabsTrigger value="exercise">Exercise progress</TabsTrigger>
          <TabsTrigger value="overview">Overview</TabsTrigger>
        </TabsList>
        <TabsContent value="exercise">{tab === 'exercise' && <ExerciseComparisonView />}</TabsContent>
        <TabsContent value="overview">{tab === 'overview' && <OverviewTab />}</TabsContent>
      </Tabs>
    </section>
  )
}

export default ProgressView
