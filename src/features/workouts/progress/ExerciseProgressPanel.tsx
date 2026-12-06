import { Trophy } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { Link } from 'react-router'
import { Alert, Badge, Button, Card, Select, Skeleton } from '@/components/ui'
import { loggingConvention } from '@/constants/muscles'
import { historyDetailPath } from '@/features/workouts/history/history-paths'
import { deviceTimeZone, repsRecordLabel, totalRepsLabel, weekLabel, weightRecordLabel } from '@/features/workouts/progress/progress-format'
import TrendChart from '@/features/workouts/progress/TrendChart'
import { formatCount, formatDateTimeIn, formatKg, formatSetResult } from '@/features/workouts/session/workout-format'
import { fetchExerciseProgress, fetchExerciseWeekly } from '@/services/api/workout-history'
import type { ExerciseProgress, ExerciseSeries, ExerciseWeekly, RecordFlags, WeekRange } from '@/types/workout-history'

type Metric = 'maxWeightKg' | 'bestE1rmKg' | 'volumeKg' | 'totalReps'
type WeeklySeries = ExerciseWeekly['series'][number]

const RECENT_LIMIT = 8

function metricOptions(series: WeeklySeries): { value: Metric; label: string }[] {
  const has = (metric: Metric) => series.weeks.some((week) => week[metric] !== null)
  const options: { value: Metric; label: string; flag?: keyof RecordFlags }[] = [
    { value: 'maxWeightKg', label: weightRecordLabel(series.loading, series.loadType) },
    { value: 'bestE1rmKg', label: 'Estimated 1RM' },
    { value: 'volumeKg', label: 'Volume' },
    { value: 'totalReps', label: totalRepsLabel(series.loading) },
  ]
  return options.filter((option) => has(option.value))
}

const RECORD_FLAG: Record<Metric, keyof RecordFlags | null> = { maxWeightKg: 'maxWeightKg', bestE1rmKg: 'bestE1rmKg', volumeKg: 'volumeKg', totalReps: null }

function RecordList({ series }: { series: WeeklySeries }) {
  const { records, loading, loadType } = series
  const rows: [string, string, string?][] = []
  if (records.maxWeightKg !== null) rows.push([weightRecordLabel(loading, loadType), formatKg(records.maxWeightKg)])
  if (records.bestE1rmKg !== null) rows.push(['Estimated 1RM', formatKg(records.bestE1rmKg), 'Estimate from your best set (1–12 reps)'])
  if (records.maxReps !== null) rows.push([repsRecordLabel(loading), formatCount(records.maxReps)])
  if (records.maxVolumeKg !== null) rows.push(['Best workout volume', formatKg(records.maxVolumeKg)])
  if (records.maxTotalReps !== null) rows.push([`Best workout · ${totalRepsLabel(loading).toLowerCase()}`, formatCount(records.maxTotalReps)])
  if (rows.length === 0) return <p className="text-body-sm text-foreground-muted">No working sets recorded yet.</p>
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
      {rows.map(([label, value, note]) => (
        <div key={label} className="flex flex-col">
          <dt className="text-caption text-foreground-muted">{label}</dt>
          <dd className="text-h4 text-foreground tabular-nums">
            {value}
            {note && <span className="block text-caption font-normal text-foreground-muted">{note}</span>}
          </dd>
        </div>
      ))}
    </dl>
  )
}

function RecordBadges({ flags }: { flags: RecordFlags }) {
  const names = [flags.maxWeightKg && 'weight', flags.maxReps && 'reps', flags.volumeKg && 'volume', flags.bestE1rmKg && 'est. 1RM'].filter(Boolean)
  if (names.length === 0) return null
  return (
    <Badge variant="success" icon={<Trophy />}>
      Record: {names.join(', ')}
    </Badge>
  )
}

function SeriesPanel({ series, points, totalPoints, firstWeek, separate }: { series: WeeklySeries; points: ExerciseSeries['points']; totalPoints: number; firstWeek: string; separate: boolean }) {
  const headingId = useId()
  const options = metricOptions(series)
  const [chosen, setChosen] = useState<Metric | null>(null)
  const metric = options.find((option) => option.value === chosen)?.value ?? options[0]?.value
  const spansYears = series.weeks.length > 0 && series.weeks[0]!.weekStart.slice(0, 4) !== series.weeks[series.weeks.length - 1]!.weekStart.slice(0, 4)
  const recent = points.filter((point) => point.localStartDate >= firstWeek).reverse().slice(0, RECENT_LIMIT)
  const label = options.find((option) => option.value === metric)?.label ?? ''
  const flag = metric ? RECORD_FLAG[metric] : null

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <div className="flex flex-col">
        <h3 id={headingId} className={separate ? 'text-h4 text-foreground' : 'sr-only'}>
          {loggingConvention(series.loading, series.loadType)}
        </h3>
        {separate && <p className="text-caption text-foreground-muted">Logged this way in some workouts; its records are kept separate.</p>}
      </div>
      <RecordList series={series} />
      {metric && (
        <div className="flex flex-col gap-2">
          {options.length > 1 && (
            <Select label="Chart" options={options} value={metric} onChange={(event) => setChosen(event.target.value as Metric)} containerClassName="max-w-xs" />
          )}
          <TrendChart
            title={`${label} by week`}
            kind={metric === 'volumeKg' || metric === 'totalReps' ? 'bar' : 'line'}
            format={metric === 'totalReps' ? formatCount : formatKg}
            points={series.weeks.map((week) => ({
              key: week.weekStart,
              label: weekLabel(week.weekStart, spansYears),
              value: week[metric],
              partial: week.partial,
              record: flag ? week.newRecords[flag] : false,
            }))}
          />
        </div>
      )}
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-2">
          <h4 className="text-label text-foreground">Recent workouts</h4>
          {/* The list is the latest few; records and the chart above cover the whole history. */}
          <span className="text-caption text-foreground-muted">
            {formatCount(totalPoints)} {totalPoints === 1 ? 'workout' : 'workouts'} in total
          </span>
        </div>
        {recent.length === 0 ? (
          <p className="text-body-sm text-foreground-muted">Not done in this period.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            {recent.map((point) => (
              <li key={point.sessionId} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
                <div className="flex min-w-0 flex-col">
                  <Link to={historyDetailPath(point.sessionId)} className="focus-ring rounded-control text-body-sm break-words text-foreground hover:underline">
                    {point.routineName}
                  </Link>
                  <span className="text-caption text-foreground-muted">
                    <time dateTime={point.startedAt}>{weekLabel(point.localStartDate, true)}</time> · {formatCount(point.completedSets)} {point.completedSets === 1 ? 'set' : 'sets'}
                    {point.maxWeightKg !== null && ` · top ${formatKg(point.maxWeightKg)}`}
                    {point.totalReps !== null && ` · ${formatCount(point.totalReps)} reps`}
                    {point.volumeKg !== null && point.volumeKg > 0 && ` · ${formatKg(point.volumeKg)}`}
                  </span>
                </div>
                <RecordBadges flags={point.newRecords} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}

function LastTime({ previous }: { previous: NonNullable<ExerciseProgress['previous']> }) {
  return (
    <p className="text-body-sm text-foreground-muted">
      <span className="text-label text-foreground">Last time</span> ({formatDateTimeIn(previous.startedAt, deviceTimeZone())}):{' '}
      {previous.sets.length === 0
        ? 'no sets'
        : previous.sets.map((set) => `${formatSetResult(set.weightKg, set.reps, previous.loadType)}${set.type === 'warmup' ? ' (warm-up)' : ''}`).join(', ')}
    </p>
  )
}

type State = { status: 'loading' } | { status: 'error' } | { status: 'ready'; weekly: ExerciseWeekly; progress: ExerciseProgress }
type Tagged = { tag: string; state: State }

/** One exercise's records, weekly trend and recent workouts (FIT-43). Warm-ups are never counted. */
function ExerciseProgressPanel({ exerciseKey, range, timeZone }: { exerciseKey: string; range: WeekRange; timeZone: string }) {
  const [attempt, setAttempt] = useState(0)
  const tag = `${range}|${timeZone}|${attempt}`
  const [tagged, setTagged] = useState<Tagged>({ tag: '', state: { status: 'loading' } })
  // A new range or a retry shows loading until its own answer arrives.
  const state: State = tagged.tag === tag ? tagged.state : { status: 'loading' }

  useEffect(() => {
    const controller = new AbortController()
    const tag = `${range}|${timeZone}|${attempt}`
    Promise.all([fetchExerciseWeekly(exerciseKey, range, timeZone, { signal: controller.signal }), fetchExerciseProgress(exerciseKey, { signal: controller.signal })]).then(
      ([weekly, progress]) => setTagged({ tag, state: { status: 'ready', weekly, progress } }),
      () => {
        if (!controller.signal.aborted) setTagged({ tag, state: { status: 'error' } })
      },
    )
    return () => controller.abort()
  }, [exerciseKey, range, timeZone, attempt])

  if (state.status === 'loading') {
    return (
      <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading exercise progress">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-40 w-full rounded-card" />
      </div>
    )
  }
  if (state.status === 'error') {
    return (
      <Alert
        variant="danger"
        title="Couldn’t load this exercise"
        action={
          <Button size="sm" variant="outline" onClick={() => setAttempt((value) => value + 1)}>
            Retry
          </Button>
        }
      >
        Check your connection and try again.
      </Alert>
    )
  }

  const { weekly, progress } = state
  const withData = weekly.series.filter((series) => series.records.maxReps !== null || series.records.maxWeightKg !== null)
  if (withData.length === 0) return <p className="text-body-sm text-foreground-muted">No working sets recorded for this exercise yet. Warm-ups don’t count towards progress.</p>
  return (
    <div className="flex flex-col gap-5">
      {progress.previous && <LastTime previous={progress.previous} />}
      {withData.map((series) => (
        <Card key={series.recordKey} padding="sm" className="flex flex-col gap-4">
          <SeriesPanel
            series={series}
            points={progress.series.find((entry) => entry.recordKey === series.recordKey)?.points ?? []}
            totalPoints={progress.series.find((entry) => entry.recordKey === series.recordKey)?.totalPoints ?? 0}
            firstWeek={weekly.firstWeek}
            separate={withData.length > 1}
          />
        </Card>
      ))}
    </div>
  )
}

export default ExerciseProgressPanel
