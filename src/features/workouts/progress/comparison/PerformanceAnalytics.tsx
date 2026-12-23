import { useState } from 'react'
import { Select, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui'
import { ColumnChart, RadarChart, type ChartColumn, type ChartSeries } from '@/features/workouts/progress/comparison/ComparisonCharts'
import {
  availableMetrics,
  formatPercentChange,
  CHART_METRIC_ORDER,
  formatMetric,
  indexedSeries,
  METRIC_STYLE,
  metricLabel,
  radarAxes,
  type ChartMetric,
} from '@/features/workouts/progress/comparison/comparison-format'
import { formatLocalDate } from '@/features/workouts/session/workout-format'
import type { ExerciseComparison } from '@/types/exercise-comparison'
import { cn } from '@/utils/cn'

type ChartType = 'area' | 'bar' | 'radar' | 'lines'

const CHART_TYPES: readonly { value: ChartType; label: string; purpose: string }[] = [
  { value: 'area', label: 'Area', purpose: 'Strength over your workouts.' },
  { value: 'bar', label: 'Bar', purpose: 'One bar per workout, to compare them.' },
  { value: 'radar', label: 'Radar', purpose: 'Your first and latest workout side by side.' },
  { value: 'lines', label: 'Lines', purpose: 'Several trends at once, each against your first workout.' },
]

/** The four charts behind one selector (FIT-57), so the phone shows one chart at a time. */
function PerformanceAnalytics({ comparison }: { comparison: ExerciseComparison }) {
  const { exercise, workouts } = comparison
  const [type, setType] = useState<ChartType>('area')
  const metrics = availableMetrics(workouts)
  const preferred: ChartMetric = metrics.includes('bestE1rmKg') ? 'bestE1rmKg' : metrics.includes('maxWeightKg') ? 'maxWeightKg' : (metrics[0] ?? 'totalReps')
  const [chosen, setChosen] = useState<ChartMetric | null>(null)
  const metric = chosen && metrics.includes(chosen) ? chosen : preferred
  const [hidden, setHidden] = useState<ChartMetric[]>([])

  if (!exercise || workouts.length === 0 || metrics.length === 0) return null
  const { loadType, loading } = exercise
  const label = (m: ChartMetric) => metricLabel(m, loading, loadType)
  const spansYears = workouts[0]!.localStartDate.slice(0, 4) !== workouts.at(-1)!.localStartDate.slice(0, 4)
  const columns: ChartColumn[] = workouts.map((workout, index) => ({ key: workout.sessionId, label: formatLocalDate(workout.localStartDate, spansYears), latest: index === workouts.length - 1 }))
  const raw = (m: ChartMetric) => workouts.map((workout) => workout.metrics[m])
  const seriesOf = (m: ChartMetric): ChartSeries => ({ metric: m, label: label(m), values: raw(m), display: raw(m).map((value) => (value === null ? null : formatMetric(m, value))) })
  const metricOptions = metrics.map((m) => ({ value: m, label: label(m) }))
  const first = workouts[0]!
  const latest = workouts.at(-1)!
  const firstLabel = `First shown · ${formatLocalDate(first.localStartDate, spansYears)}`
  const latestLabel = `Latest · ${formatLocalDate(latest.localStartDate, spansYears)}`

  const lineSeries: ChartSeries[] = metrics.map((m) => {
    const values = indexedSeries(raw(m))
    return { metric: m, label: label(m), values, display: raw(m).map((value, index) => (value === null ? null : `${formatMetric(m, value)}${values[index] === null ? '' : ` (${values[index]})`}`)) }
  })
  const noIndex = lineSeries.filter((series) => series.values.every((value) => value === null)).map((series) => series.metric)
  const shownLines = lineSeries.filter((series) => !hidden.includes(series.metric) && !noIndex.includes(series.metric))
  const axes = radarAxes(first.metrics, latest.metrics, loadType, loading)
  // The one direct label: where the chosen metric started and where it is now.
  const span = (() => {
    const from = first.metrics[metric]
    const to = latest.metrics[metric]
    if (workouts.length < 2 || from === null || to === null) return null
    const change = from > 0 ? formatPercentChange(Math.round(((to - from) / from) * 1000) / 10) : null
    return `${formatMetric(metric, from)} on ${formatLocalDate(first.localStartDate, spansYears)} → ${formatMetric(metric, to)} on ${formatLocalDate(latest.localStartDate, spansYears)}${change ? ` (${change})` : ''}`
  })()

  return (
    <section aria-labelledby="analytics-title" className="flex flex-col gap-3">
      <h3 id="analytics-title" className="text-h4 text-foreground">
        Performance analytics
      </h3>
      <Tabs value={type} onValueChange={(value) => setType(value as ChartType)}>
        <TabsList aria-label="Chart type" fullWidth className="sm:w-fit">
          {CHART_TYPES.map((option) => (
            <TabsTrigger key={option.value} value={option.value} className="flex-1 sm:flex-none">
              {option.label}
            </TabsTrigger>
          ))}
        </TabsList>
        {CHART_TYPES.map((option) => (
          <TabsContent key={option.value} value={option.value} className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
            <p className="text-body-sm text-foreground-muted">{option.purpose}</p>
            {(option.value === 'area' || option.value === 'bar') && metricOptions.length > 1 && (
              <Select label="Metric" options={metricOptions} value={metric} onChange={(event) => setChosen(event.target.value as ChartMetric)} containerClassName="max-w-xs" />
            )}
            {(option.value === 'area' || option.value === 'bar') && span && <p className="text-label text-foreground tabular-nums">{span}</p>}
            {option.value === 'area' && <ColumnChart title={`${label(metric)} by workout`} kind="area" columns={columns} series={[seriesOf(metric)]} formatAxis={(value) => formatMetric(metric, Math.round(value))} />}
            {option.value === 'bar' && <ColumnChart title={`${label(metric)} by workout`} kind="bar" columns={columns} series={[seriesOf(metric)]} formatAxis={(value) => formatMetric(metric, Math.round(value))} />}
            {option.value === 'radar' &&
              (workouts.length < 2 ? (
                <p className="text-body-sm text-foreground-muted">The radar compares two workouts: it appears after your second workout in this routine.</p>
              ) : axes.length < 3 ? (
                <p className="text-body-sm text-foreground-muted">A radar needs at least three metrics with data. This exercise has {axes.length === 1 ? 'one' : 'two'}: see the table or the other charts.</p>
              ) : (
                <>
                  <RadarChart title={`${exercise.name}: first and latest workout`} axes={axes} earliestLabel={firstLabel} latestLabel={latestLabel} format={(axis, value) => formatMetric(axis.metric, value)} />
                  <p className="text-caption text-foreground-muted">
                    Each axis is scaled to the larger of the two workouts (= the edge, 100), so the shape shows where the latest workout is above or below the first. It compares two workouts; it isn’t a fitness score.
                  </p>
                </>
              ))}
            {option.value === 'lines' &&
              (workouts.length < 2 ? (
                <p className="text-body-sm text-foreground-muted">Trends appear after your second workout in this routine.</p>
              ) : (
                <>
                  <fieldset className="flex flex-wrap gap-2">
                    <legend className="sr-only">Show or hide metrics</legend>
                    {CHART_METRIC_ORDER.filter((m) => metrics.includes(m)).map((m) => {
                      const on = !hidden.includes(m) && !noIndex.includes(m)
                      return (
                        <button
                          key={m}
                          type="button"
                          aria-pressed={on}
                          disabled={noIndex.includes(m)}
                          onClick={() => setHidden((current) => (current.includes(m) ? current.filter((entry) => entry !== m) : [...current, m]))}
                          className={cn(
                            'focus-ring inline-flex min-h-11 items-center gap-2 rounded-control border px-3 text-label disabled:cursor-not-allowed disabled:opacity-50',
                            on ? 'border-border-strong bg-surface text-foreground' : 'border-border bg-surface-muted text-foreground-muted',
                          )}
                        >
                          <svg aria-hidden="true" className="h-2 w-6" viewBox="0 0 24 4">
                            <line x1={0} x2={24} y1={2} y2={2} className={METRIC_STYLE[m].stroke} strokeWidth={3} strokeDasharray={METRIC_STYLE[m].dash} />
                          </svg>
                          {label(m)}
                        </button>
                      )
                    })}
                  </fieldset>
                  {shownLines.length === 0 ? (
                    <p className="text-body-sm text-foreground-muted">All metrics are hidden. Choose one above.</p>
                  ) : (
                    <ColumnChart
                      title="Trends, first workout = 100"
                      kind="line"
                      columns={columns}
                      series={shownLines}
                      formatAxis={(value) => String(Math.round(value))}
                      reference={{ value: 100, label: 'your first workout shown (= 100)' }}
                      tableNote="Workout (value, index)"
                    />
                  )}
                  <p className="text-caption text-foreground-muted">
                    Each metric is divided by its value in the first workout shown and × 100, so kilograms, reps and volume share one scale: 110 means 10% above the first workout.
                    {noIndex.length > 0 && ` ${noIndex.map(label).join(', ')}: no value in the first workout, so no trend.`}
                  </p>
                </>
              ))}
          </TabsContent>
        ))}
      </Tabs>
    </section>
  )
}

export default PerformanceAnalytics
