import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react'
import type { ReactNode } from 'react'
import { changeTone, formatDay, formatPercentChange, metricLabel } from '@/features/workouts/progress/comparison/comparison-format'
import { formatCount, formatKg, formatLocalDate } from '@/features/workouts/session/workout-format'
import type { ExerciseComparison } from '@/types/exercise-comparison'
import { cn } from '@/utils/cn'

/** A change shown with an arrow and words; it says up or down, not better or worse. */
export function Change({ percent, against, className }: { percent: number | null; against: string; className?: string }) {
  const text = formatPercentChange(percent)
  if (text === null) return null
  const tone = changeTone(percent)
  const Icon = tone === 'up' ? ArrowUpRight : tone === 'down' ? ArrowDownRight : Minus
  return (
    <span className={cn('inline-flex items-center gap-1 text-caption text-foreground-muted tabular-nums', className)}>
      <Icon className="size-3.5 shrink-0" aria-hidden="true" />
      <span>
        <span className="sr-only">{tone === 'up' ? 'Up ' : tone === 'down' ? 'Down ' : ''}</span>
        {text} {against}
      </span>
    </span>
  )
}

function Tile({ label, definition, value, children }: { label: string; definition: string; value: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-card border border-border bg-surface p-3 sm:p-4">
      <dt className="text-label text-foreground">{label}</dt>
      <dd className="flex flex-col gap-1">
        <span className="text-h4 break-words text-foreground sm:text-h3">{value}</span>
        {children}
        <span className="text-caption text-foreground-muted">{definition}</span>
      </dd>
    </div>
  )
}

const missing = <span className="text-foreground-muted">—</span>

/** The four headline figures (FIT-56): latest workout, all-time record and the change over the period. */
function SummaryCards({ comparison }: { comparison: ExerciseComparison }) {
  const { exercise, workouts, records, strength } = comparison
  const latest = workouts.at(-1)
  if (!exercise || !latest) return null
  const external = exercise.loadType === 'external'
  const weightLabel = metricLabel('maxWeightKg', exercise.loading, exercise.loadType)
  const previous = 'vs previous workout'

  const record = external && records.bestE1rmKg ? { label: 'Estimated 1RM', value: formatKg(records.bestE1rmKg.value), at: records.bestE1rmKg } : records.maxWeightKg ? { label: weightLabel, value: formatKg(records.maxWeightKg.value), at: records.maxWeightKg } : records.maxReps ? { label: 'Most reps in a set', value: `${formatCount(records.maxReps.value)} reps`, at: records.maxReps } : null

  const strengthNote =
    strength?.reason === 'bodyweight'
      ? 'Not estimated for bodyweight exercises.'
      : strength?.reason === 'single'
        ? 'Needs at least two workouts.'
        : strength?.reason === 'missing'
          ? 'Needs an estimated 1RM in the first and latest workout (sets of 1–12 reps).'
          : `Estimated 1RM, ${formatLocalDate(workouts[0]!.localStartDate)} to ${formatLocalDate(latest.localStartDate)}.`

  return (
    <dl className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4" aria-label="Summary">
      <Tile label={weightLabel} definition="Heaviest working set, latest workout. Warm-ups excluded." value={latest.metrics.maxWeightKg === null ? (exercise.loadType === 'bodyweight' ? 'Bodyweight' : missing) : formatKg(latest.metrics.maxWeightKg)}>
        <Change percent={latest.changes.maxWeightKg} against={previous} />
      </Tile>
      <Tile
        label="Estimated 1RM"
        definition={external ? 'Latest workout, from sets of 1–12 reps (Epley). An estimate, not a tested maximum.' : 'Not estimated for bodyweight exercises.'}
        value={latest.metrics.bestE1rmKg === null ? missing : formatKg(latest.metrics.bestE1rmKg)}
      >
        <Change percent={latest.changes.bestE1rmKg} against={previous} />
      </Tile>
      <Tile label="Personal record" definition={record ? `${record.label}, all your workouts with this exercise.` : 'No working sets recorded yet.'} value={record ? record.value : missing}>
        {record && <span className="text-caption text-foreground-muted">Set on {formatDay(record.at.startedAt)}</span>}
      </Tile>
      <Tile label="Strength change" definition={strengthNote} value={strength?.available && strength.percent !== null ? formatPercentChange(strength.percent) : missing}>
        {strength?.available && strength.from !== null && strength.to !== null && (
          <span className="text-caption text-foreground-muted tabular-nums">
            {formatKg(strength.from)} → {formatKg(strength.to)}
          </span>
        )}
      </Tile>
    </dl>
  )
}

export default SummaryCards
