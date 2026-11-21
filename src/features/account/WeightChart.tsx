import { useId } from 'react'
import type { WeightEntry } from '@/types/weight'
import { formatEntryDate, formatKg } from '@/utils/weight'

/** How many of the most recent entries the chart draws. */
export const CHART_ENTRY_LIMIT = 90

const DAY_MS = 86_400_000
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY_MS

/**
 * A small line of real entries only (FIT-16), drawn with SVG (no chart library). Time runs left to
 * right in proportion to the actual dates; the weight axis spans the drawn entries with a margin.
 * For screen readers the chart is one image with a text description; the list below has every
 * value.
 */
function WeightChart({ entries }: { entries: readonly WeightEntry[] }) {
  const titleId = useId()
  // entries are newest first; draw oldest → newest.
  const points = entries.slice(0, CHART_ENTRY_LIMIT).reverse()
  if (points.length < 2) return null

  const weights = points.map((point) => point.weightKg)
  const low = Math.min(...weights)
  const high = Math.max(...weights)
  const margin = Math.max((high - low) * 0.15, 0.5)
  const yMin = low - margin
  const yMax = high + margin
  const first = dayNumber(points[0]!.date)
  const span = Math.max(dayNumber(points[points.length - 1]!.date) - first, 1)

  // Coordinates in a 100 × 40 box, stretched to the element (strokes don't scale with it).
  const xy = points.map((point) => {
    const x = ((dayNumber(point.date) - first) / span) * 100
    const y = 40 - ((point.weightKg - yMin) / (yMax - yMin)) * 40
    return `${x.toFixed(2)},${y.toFixed(2)}`
  })
  const firstDate = formatEntryDate(points[0]!.date)
  const lastDate = formatEntryDate(points[points.length - 1]!.date)
  const description = `Weight from ${firstDate} to ${lastDate}: between ${formatKg(low)} and ${formatKg(high)}, latest ${formatKg(points[points.length - 1]!.weightKg)}.`

  return (
    <figure className="flex flex-col gap-1.5">
      <div className="flex gap-2">
        <div className="flex flex-col justify-between text-caption text-foreground-muted tabular-nums" aria-hidden="true">
          <span>{formatKg(high)}</span>
          <span>{formatKg(low)}</span>
        </div>
        <svg
          role="img"
          aria-labelledby={titleId}
          viewBox="0 0 100 40"
          preserveAspectRatio="none"
          className="h-32 w-full min-w-0 flex-1 overflow-visible rounded-control bg-surface-elevated sm:h-40"
        >
          <title id={titleId}>{description}</title>
          <polygon points={`0,40 ${xy.join(' ')} 100,40`} className="fill-primary-subtle" />
          <polyline
            points={xy.join(' ')}
            fill="none"
            className="stroke-primary"
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      </div>
      <figcaption className="flex justify-between gap-2 text-caption text-foreground-muted" aria-hidden="true">
        <span>{firstDate}</span>
        <span>{lastDate}</span>
      </figcaption>
    </figure>
  )
}

export default WeightChart
