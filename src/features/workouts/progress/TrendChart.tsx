import { useId } from 'react'
import { cn } from '@/utils/cn'

export interface TrendPoint {
  key: string
  /** Shown in the data table and at the ends of the axis ("24 Nov"). */
  label: string
  /** Null: no data for this point — drawn as a gap, never as zero. */
  value: number | null
  /** A new personal record (drawn as a ring). */
  record?: boolean
  /** The current, unfinished week. */
  partial?: boolean
}

interface TrendChartProps {
  /** What is drawn ("Weekly volume"): the chart's accessible name and the table caption. */
  title: string
  points: readonly TrendPoint[]
  format: (value: number) => string
  /** Bars start at zero (counts and totals); lines span the drawn values (weights). */
  kind: 'bar' | 'line'
  className?: string
}

const H = 40

/**
 * A small SVG chart of real values only (FIT-43, FIT-44), drawn like WeightChart (no chart library).
 * Points are evenly spaced (one per week). Missing values are gaps. Screen readers get a one-line
 * description; the "Show data" table lists every value for everyone.
 */
function TrendChart({ title, points, format, kind, className }: TrendChartProps) {
  const titleId = useId()
  const values = points.flatMap((point) => (point.value === null ? [] : [point.value]))
  if (points.length === 0) return null

  const high = values.length ? Math.max(...values) : 0
  const low = values.length ? Math.min(...values) : 0
  const margin = kind === 'line' ? Math.max((high - low) * 0.15, high * 0.05, 0.5) : 0
  const yMin = kind === 'bar' ? 0 : Math.max(low - margin, 0)
  const yMax = kind === 'bar' ? Math.max(high, 1) : high + margin
  const step = 100 / points.length
  const x = (index: number) => step * index + step / 2
  const y = (value: number) => H - ((value - yMin) / Math.max(yMax - yMin, 1e-9)) * H

  // Consecutive points with values form one line; a gap starts a new one.
  const segments: { x: number; y: number }[][] = []
  points.forEach((point, index) => {
    if (point.value === null) return segments.push([])
    if (segments.length === 0) segments.push([])
    segments[segments.length - 1]!.push({ x: x(index), y: y(point.value) })
  })
  const lines = segments.filter((segment) => segment.length > 0)

  const missing = points.length - values.length
  const first = points[0]!.label
  const last = points[points.length - 1]!.label
  const description = values.length
    ? `${title}, ${first} to ${last}: ${values.length === 1 ? format(high) : `from ${format(low)} to ${format(high)}`}${missing ? `; ${missing} ${missing === 1 ? 'week' : 'weeks'} without data` : ''}.`
    : `${title}, ${first} to ${last}: no data.`

  return (
    <figure className={cn('flex flex-col gap-1.5', className)}>
      <div className="flex gap-2">
        <div className="flex flex-col justify-between text-caption text-foreground-muted tabular-nums" aria-hidden="true">
          <span>{values.length ? format(high) : ''}</span>
          <span>{kind === 'bar' ? format(0) : values.length ? format(low) : ''}</span>
        </div>
        <svg
          role="img"
          aria-labelledby={titleId}
          viewBox={`0 0 100 ${H}`}
          preserveAspectRatio="none"
          className="h-32 w-full min-w-0 flex-1 overflow-visible rounded-control bg-surface-elevated sm:h-40"
        >
          <title id={titleId}>{description}</title>
          {kind === 'bar'
            ? points.map((point, index) =>
                point.value === null || point.value === 0 ? null : (
                  <rect
                    key={point.key}
                    x={x(index) - step * 0.32}
                    width={step * 0.64}
                    y={y(point.value)}
                    height={H - y(point.value)}
                    className={point.partial ? 'fill-primary-subtle stroke-primary' : 'fill-primary'}
                    strokeWidth={point.partial ? 1 : 0}
                    strokeDasharray={point.partial ? '3 2' : undefined}
                    vectorEffect="non-scaling-stroke"
                  />
                ),
              )
            : lines.map((segment, index) => (
                <polyline
                  key={index}
                  points={segment.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ')}
                  fill="none"
                  className="stroke-primary"
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
          {/* Dots and record rings: zero-length round-capped lines stay circular in the stretched box. */}
          {kind === 'line' &&
            points.map((point, index) =>
              point.value === null ? null : (
                <line
                  key={point.key}
                  x1={x(index)}
                  x2={x(index)}
                  y1={y(point.value)}
                  y2={y(point.value)}
                  className="stroke-primary"
                  strokeWidth={point.record ? 9 : 5}
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                />
              ),
            )}
          {points.map((point, index) =>
            point.record && point.value !== null ? (
              <line
                key={`r-${point.key}`}
                x1={x(index)}
                x2={x(index)}
                y1={kind === 'bar' ? Math.max(y(point.value) - 3, 0) : y(point.value)}
                y2={kind === 'bar' ? Math.max(y(point.value) - 3, 0) : y(point.value)}
                className={kind === 'bar' ? 'stroke-accent' : 'stroke-surface-elevated'}
                strokeWidth={kind === 'bar' ? 6 : 4}
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            ) : null,
          )}
        </svg>
      </div>
      <figcaption className="flex justify-between gap-2 text-caption text-foreground-muted" aria-hidden="true">
        <span>{first}</span>
        <span>{last}</span>
      </figcaption>
      <details className="text-body-sm">
        <summary className="focus-ring inline-flex min-h-11 cursor-pointer items-center rounded-control text-label text-foreground-muted">Show data</summary>
        <table className="mt-1 w-full text-left">
          <caption className="sr-only">{title}</caption>
          <thead className="text-caption text-foreground-muted">
            <tr>
              <th scope="col" className="py-1 pr-2 font-medium">
                Week of
              </th>
              <th scope="col" className="py-1 text-right font-medium">
                Value
              </th>
            </tr>
          </thead>
          <tbody>
            {points.map((point) => (
              <tr key={point.key} className="border-t border-border">
                <th scope="row" className="py-1 pr-2 font-normal text-foreground">
                  {point.label}
                  {point.partial && <span className="text-foreground-muted"> (so far)</span>}
                </th>
                <td className="py-1 text-right text-foreground tabular-nums">
                  {point.value === null ? <span className="text-foreground-muted">No data</span> : format(point.value)}
                  {point.record && <span className="text-accent"> · New record</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  )
}

export default TrendChart
