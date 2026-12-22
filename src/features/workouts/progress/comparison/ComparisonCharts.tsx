import { useId, useState } from 'react'
import { labelLines, METRIC_STYLE, type ChartMetric, type RadarAxis } from '@/features/workouts/progress/comparison/comparison-format'
import { cn } from '@/utils/cn'

/**
 * The comparison charts (FIT-57): small SVG charts of real values only, drawn like TrendChart (no
 * chart library). One column per completed workout, evenly spaced, oldest left and latest right.
 * Missing values are gaps, never zero and never interpolated across. Every chart has a hover/focus
 * readout (one focusable column per workout) and a "Show data" table with every value.
 */

export interface ChartColumn {
  key: string
  /** The workout's date, e.g. "24 Nov". */
  label: string
  latest: boolean
}

export interface ChartSeries {
  metric: ChartMetric
  label: string
  /** Plotted values (for the multi-line chart: indexed, first workout = 100). */
  values: readonly (number | null)[]
  /** What the readout and table show for each column (the real value, formatted); null: no data. */
  display: readonly (string | null)[]
}

const H = 40

function scale(values: readonly number[], fromZero: boolean, reference?: number) {
  const all = reference !== undefined ? [...values, reference] : [...values]
  const high = all.length ? Math.max(...all) : 1
  const low = all.length ? Math.min(...all) : 0
  if (fromZero) return { min: 0, max: Math.max(high, 1e-9) * 1.08 }
  // Data range with a margin; identical values still get a visible band.
  const margin = Math.max((high - low) * 0.15, Math.abs(high) * 0.04, 1)
  return { min: low - margin, max: high + margin }
}

/** Consecutive non-null points form one run; a null starts a new one (a gap, never a bridge). */
function runs(values: readonly (number | null)[]): { index: number; value: number }[][] {
  const result: { index: number; value: number }[][] = [[]]
  values.forEach((value, index) => (value === null ? result.push([]) : result[result.length - 1]!.push({ index, value })))
  return result.filter((run) => run.length > 0)
}

export interface ColumnChartProps {
  title: string
  kind: 'area' | 'bar' | 'line'
  columns: readonly ChartColumn[]
  series: readonly ChartSeries[]
  /** Axis labels: the plotted value formatted (kg, reps or an index). */
  formatAxis: (value: number) => string
  /** A horizontal reference (the multi-line chart's 100 = first workout). */
  reference?: { value: number; label: string }
  /** Column header of the data table's first column. */
  tableNote?: string
}

export function ColumnChart({ title, kind, columns, series, formatAxis, reference, tableNote }: ColumnChartProps) {
  const titleId = useId()
  const [active, setActive] = useState<number | null>(null)
  const n = columns.length
  const plotted = series.flatMap((entry) => entry.values.filter((value): value is number => value !== null))
  const { min, max } = scale(plotted, kind !== 'line', reference?.value)
  const step = 100 / Math.max(n, 1)
  const x = (index: number) => step * index + step / 2
  const y = (value: number) => H - ((value - min) / Math.max(max - min, 1e-9)) * H
  const latestIndex = columns.findIndex((column) => column.latest)

  const description = plotted.length
    ? `${title}: ${series.map((entry) => `${entry.label} ${entry.display.map((value, index) => `${columns[index]!.label} ${value ?? 'no data'}`).join(', ')}`).join('; ')}.`
    : `${title}: no data.`

  return (
    <figure className="flex flex-col gap-2">
      <div className="flex gap-2">
        <div className="flex w-14 shrink-0 flex-col justify-between text-right text-caption text-foreground-muted tabular-nums" aria-hidden="true">
          <span>{plotted.length ? formatAxis(max) : ''}</span>
          <span>{plotted.length ? formatAxis(Math.max(min, kind === 'line' ? min : 0)) : ''}</span>
        </div>
        <div className="relative min-w-0 flex-1">
          <svg role="img" aria-labelledby={titleId} viewBox={`0 0 100 ${H}`} preserveAspectRatio="none" className="h-44 w-full overflow-visible rounded-control bg-surface-elevated sm:h-52">
            <title id={titleId}>{description}</title>
            {reference && <line x1={0} x2={100} y1={y(reference.value)} y2={y(reference.value)} className="stroke-border-strong" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
            {active !== null && <line x1={x(active)} x2={x(active)} y1={0} y2={H} className="stroke-border-strong" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
            {series.map((entry) => {
              const style = METRIC_STYLE[entry.metric]
              if (kind === 'bar') {
                const width = Math.min(step * 0.56, 14)
                return entry.values.map((value, index) =>
                  value === null || value <= 0 ? null : (
                    <rect
                      key={`${entry.metric}-${index}`}
                      x={x(index) - width / 2}
                      width={width}
                      y={y(value)}
                      height={H - y(value)}
                      className={style.fill}
                      // The latest workout stands out; the others are lighter.
                      fillOpacity={columns[index]!.latest ? 1 : 0.45}
                    />
                  ),
                )
              }
              return runs(entry.values).map((run, index) => (
                <g key={`${entry.metric}-${index}`}>
                  {kind === 'area' && run.length > 1 && (
                    <polygon
                      points={[`${x(run[0]!.index)},${H}`, ...run.map((p) => `${x(p.index).toFixed(2)},${y(p.value).toFixed(2)}`), `${x(run[run.length - 1]!.index)},${H}`].join(' ')}
                      className={style.fill}
                      fillOpacity={0.16}
                    />
                  )}
                  {run.length > 1 && (
                    <polyline
                      points={run.map((p) => `${x(p.index).toFixed(2)},${y(p.value).toFixed(2)}`).join(' ')}
                      fill="none"
                      className={style.stroke}
                      strokeWidth={2}
                      strokeDasharray={kind === 'line' ? style.dash : undefined}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      vectorEffect="non-scaling-stroke"
                    />
                  )}
                  {/* Points: zero-length round-capped lines stay round in the stretched box; the latest is larger. */}
                  {run.map((p) => (
                    <line
                      key={p.index}
                      x1={x(p.index)}
                      x2={x(p.index)}
                      y1={y(p.value)}
                      y2={y(p.value)}
                      className={style.stroke}
                      strokeWidth={p.index === latestIndex ? 11 : 8}
                      strokeLinecap="round"
                      vectorEffect="non-scaling-stroke"
                    />
                  ))}
                </g>
              ))
            })}
          </svg>
          {/* One focusable column per workout: hover or focus shows its values. */}
          <div className="absolute inset-0 grid" style={{ gridTemplateColumns: `repeat(${Math.max(n, 1)}, minmax(0, 1fr))` }}>
            {columns.map((column, index) => (
              <button
                key={column.key}
                type="button"
                className="focus-ring h-full rounded-control"
                aria-label={`${column.label}${column.latest ? ' (latest)' : ''}: ${series.map((entry) => `${entry.label} ${entry.display[index] ?? 'no data'}`).join(', ')}`}
                onMouseEnter={() => setActive(index)}
                onMouseLeave={() => setActive(null)}
                onFocus={() => setActive(index)}
                onBlur={() => setActive(null)}
              />
            ))}
          </div>
          {active !== null && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-1 z-10 w-max max-w-[14rem] rounded-control border border-border bg-surface px-3 py-2 text-caption shadow-md"
              style={{ left: `${Math.min(Math.max(x(active), 18), 82)}%`, transform: 'translateX(-50%)' }}
            >
              <p className="font-semibold text-foreground">
                {columns[active]!.label}
                {columns[active]!.latest && <span className="font-normal text-foreground-muted"> · latest</span>}
              </p>
              {series.map((entry) => (
                <p key={entry.metric} className="flex items-center gap-1.5 text-foreground tabular-nums">
                  <span className={cn('size-2 shrink-0 rounded-full', METRIC_STYLE[entry.metric].swatch)} />
                  <span className="text-foreground-muted">{entry.label}</span> {entry.display[active] ?? 'No data'}
                </p>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="ml-16 grid text-center text-caption text-foreground-muted" aria-hidden="true" style={{ gridTemplateColumns: `repeat(${Math.max(n, 1)}, minmax(0, 1fr))` }}>
        {columns.map((column) => (
          <span key={column.key} className={cn('truncate', column.latest && 'font-semibold text-foreground')}>
            {column.label}
          </span>
        ))}
      </div>
      {reference && <p className="ml-16 text-caption text-foreground-muted">The grey line is {reference.label}.</p>}
      <ChartDataTable title={title} columns={columns} series={series} note={tableNote} />
    </figure>
  )
}

function ChartDataTable({ title, columns, series, note }: { title: string; columns: readonly ChartColumn[]; series: readonly ChartSeries[]; note?: string }) {
  return (
    <details className="text-body-sm">
      <summary className="focus-ring inline-flex min-h-11 cursor-pointer items-center rounded-control text-label text-foreground-muted">Show data</summary>
      {/* relative: visually hidden text inside stays inside the scroll box (an absolute element would widen the page). */}
      <div className="relative overflow-x-auto">
        <table className="mt-1 w-full text-left">
          <caption className="sr-only">{title}</caption>
          <thead className="text-caption text-foreground-muted">
            <tr>
              <th scope="col" className="py-1 pr-2 font-medium">
                {note ?? 'Workout'}
              </th>
              {series.map((entry) => (
                <th key={entry.metric} scope="col" className="py-1 pl-2 text-right font-medium">
                  {entry.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {columns.map((column, index) => (
              <tr key={column.key} className="border-t border-border">
                <th scope="row" className="py-1 pr-2 font-normal text-foreground">
                  {column.label}
                  {column.latest && <span className="text-foreground-muted"> (latest)</span>}
                </th>
                {series.map((entry) => (
                  <td key={entry.metric} className="py-1 pl-2 text-right text-foreground tabular-nums">
                    {entry.display[index] ?? <span className="text-foreground-muted">No data</span>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}

export interface RadarChartProps {
  title: string
  axes: readonly RadarAxis[]
  earliestLabel: string
  latestLabel: string
  format: (axis: RadarAxis, value: number) => string
}

/** Earliest (dashed, neutral) against latest (lime) on each axis; each axis is scaled to the larger value = edge. */
const LINE = 12
const PAD_X = 44
const PAD_Y = 18

export function RadarChart({ title, axes, earliestLabel, latestLabel, format }: RadarChartProps) {
  const titleId = useId()
  const size = 240
  const center = size / 2
  const radius = 78
  const angle = (index: number) => -Math.PI / 2 + (index * 2 * Math.PI) / axes.length
  const point = (index: number, value: number) => [center + Math.cos(angle(index)) * (radius * value) / 100, center + Math.sin(angle(index)) * (radius * value) / 100] as const
  const polygon = (values: readonly (number | null)[]) => values.map((value, index) => point(index, value ?? 0).map((n) => n.toFixed(1)).join(',')).join(' ')
  const complete = (side: 'earliest' | 'latest') => axes.every((axis) => axis[side] !== null)
  const describe = (side: 'earliest' | 'latest', raw: 'rawEarliest' | 'rawLatest') =>
    axes.map((axis) => `${axis.label} ${axis[raw] === null ? 'no data' : format(axis, axis[raw]!)}${axis[side] === null ? '' : ` (${axis[side]})`}`).join(', ')

  return (
    <figure className="flex flex-col items-center gap-3">
      {/* The view box leaves room for the axis labels on every side, so nothing is clipped on a narrow phone. */}
      <svg role="img" aria-labelledby={titleId} viewBox={`${-PAD_X} ${-PAD_Y} ${size + 2 * PAD_X} ${size + 2 * PAD_Y}`} className="h-auto w-full max-w-sm">
        <title id={titleId}>{`${title}. ${earliestLabel}: ${describe('earliest', 'rawEarliest')}. ${latestLabel}: ${describe('latest', 'rawLatest')}.`}</title>
        {[25, 50, 75, 100].map((ring) => (
          <polygon key={ring} points={axes.map((_, index) => point(index, ring).join(',')).join(' ')} fill="none" className="stroke-border" strokeWidth={1} />
        ))}
        {axes.map((axis, index) => {
          const [ax, ay] = point(index, 100)
          const [lx, ly] = point(index, 118)
          const lines = labelLines(axis.label)
          // Above the chart the block ends at the axis, below it starts there, beside it is centred on it.
          const firstY = ly < center - 4 ? ly - (lines.length - 1) * LINE : ly > center + 4 ? ly : ly - ((lines.length - 1) * LINE) / 2
          return (
            <g key={axis.metric}>
              <line x1={center} y1={center} x2={ax} y2={ay} className="stroke-border" strokeWidth={1} />
              <text textAnchor={Math.abs(lx - center) < 4 ? 'middle' : lx > center ? 'start' : 'end'} dominantBaseline="middle" className="fill-foreground-muted text-[11px]">
                {lines.map((line, n) => (
                  <tspan key={line} x={lx} y={firstY + n * LINE}>
                    {line}
                  </tspan>
                ))}
              </text>
            </g>
          )
        })}
        {complete('earliest') && <polygon points={polygon(axes.map((axis) => axis.earliest))} className="fill-none stroke-foreground-muted" strokeWidth={2} strokeDasharray="5 4" />}
        {complete('latest') && <polygon points={polygon(axes.map((axis) => axis.latest))} className="fill-primary stroke-primary" fillOpacity={0.22} strokeWidth={2} />}
        {/* Points also mark values when an axis is missing for one workout (no polygon drawn through a gap). */}
        {axes.map((axis, index) => (
          <g key={`p-${axis.metric}`}>
            {axis.earliest !== null && <circle cx={point(index, axis.earliest)[0]} cy={point(index, axis.earliest)[1]} r={3.5} className="fill-surface stroke-foreground-muted" strokeWidth={2} />}
            {axis.latest !== null && <circle cx={point(index, axis.latest)[0]} cy={point(index, axis.latest)[1]} r={4} className="fill-primary stroke-surface" strokeWidth={1.5} />}
          </g>
        ))}
      </svg>
      <ul className="flex flex-wrap justify-center gap-x-4 gap-y-1 text-caption text-foreground">
        <li className="flex items-center gap-2">
          <svg aria-hidden="true" className="h-2 w-6" viewBox="0 0 24 4">
            <line x1={0} x2={24} y1={2} y2={2} className="stroke-foreground-muted" strokeWidth={2} strokeDasharray="5 4" />
          </svg>
          {earliestLabel}
        </li>
        <li className="flex items-center gap-2">
          <span aria-hidden="true" className="h-1 w-6 rounded-full bg-primary" />
          {latestLabel}
        </li>
      </ul>
      <details className="w-full text-body-sm">
        <summary className="focus-ring inline-flex min-h-11 cursor-pointer items-center rounded-control text-label text-foreground-muted">Show data</summary>
        <table className="mt-1 w-full text-left">
          <caption className="sr-only">{title}</caption>
          <thead className="text-caption text-foreground-muted">
            <tr>
              <th scope="col" className="py-1 pr-2 font-medium">
                Metric
              </th>
              <th scope="col" className="py-1 pl-2 text-right font-medium">
                {earliestLabel}
              </th>
              <th scope="col" className="py-1 pl-2 text-right font-medium">
                {latestLabel}
              </th>
            </tr>
          </thead>
          <tbody>
            {axes.map((axis) => (
              <tr key={axis.metric} className="border-t border-border">
                <th scope="row" className="py-1 pr-2 font-normal text-foreground">
                  {axis.label}
                </th>
                {(['rawEarliest', 'rawLatest'] as const).map((side) => (
                  <td key={side} className="py-1 pl-2 text-right text-foreground tabular-nums">
                    {axis[side] === null ? <span className="text-foreground-muted">No data</span> : format(axis, axis[side]!)}
                    {axis[side === 'rawEarliest' ? 'earliest' : 'latest'] !== null && <span className="text-foreground-muted"> · {axis[side === 'rawEarliest' ? 'earliest' : 'latest']}</span>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  )
}
