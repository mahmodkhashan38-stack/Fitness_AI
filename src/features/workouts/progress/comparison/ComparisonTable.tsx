import { Trophy } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { historyDetailPath } from '@/features/workouts/history/history-paths'
import { formatPercentChange, formatSameWeightReps, metricLabel, splitSets } from '@/features/workouts/progress/comparison/comparison-format'
import { Change } from '@/features/workouts/progress/comparison/SummaryCards'
import { formatCount, formatKg, formatLocalDate, formatSetResult, formatVolume } from '@/features/workouts/session/workout-format'
import type { ComparisonWorkout, ExerciseComparison, RecordStatus } from '@/types/exercise-comparison'
import { cn } from '@/utils/cn'

const dash = (
  <>
    <span className="text-foreground-muted" aria-hidden="true">
      —
    </span>
    <span className="sr-only">none</span>
  </>
)

/** The cells of one row, one per workout; the latest column carries the lime accent. */
function Row({ label, hint, cells, workouts }: { label: ReactNode; hint?: string; cells: ReactNode[]; workouts: readonly ComparisonWorkout[] }) {
  return (
    <tr className="border-t border-border">
      <th scope="row" className="sticky left-0 z-10 w-28 min-w-28 bg-surface py-2 pr-2 pl-3 text-left align-top font-normal text-foreground sm:w-44 sm:min-w-44 sm:pl-4">
        <span className="text-body-sm">{label}</span>
        {hint && <span className="block text-caption text-foreground-muted">{hint}</span>}
      </th>
      {cells.map((cell, index) => (
        <td key={workouts[index]!.sessionId} className={cn('min-w-[6.5rem] px-3 py-2 text-right align-top text-body-sm whitespace-nowrap text-foreground tabular-nums', index === cells.length - 1 && 'bg-primary-subtle')}>
          {cell}
        </td>
      ))}
    </tr>
  )
}

function SectionRow({ title, span }: { title: string; span: number }) {
  return (
    <tr className="border-t border-border bg-surface-elevated">
      <th scope="colgroup" colSpan={span} className="py-1.5 pl-3 text-left text-label text-foreground sm:pl-4">
        {title}
      </th>
    </tr>
  )
}

function RecordCell({ workout }: { workout: ComparisonWorkout }) {
  const { records } = workout
  const items: string[] = []
  // The first workout with these figures is the baseline: one neutral "Initial record", never an improvement.
  if ([records.maxWeightKg, records.bestE1rmKg, records.volumeKg].includes('initial')) items.push('Initial record')
  const add = (status: RecordStatus, name: string) => (status === 'new' || status === 'tie') && items.push(`${status === 'new' ? 'New' : 'Tied'} ${name}`)
  add(records.maxWeightKg, 'weight')
  add(records.bestE1rmKg, '1RM')
  add(records.volumeKg, 'volume')
  for (const entry of records.repsAtWeight) items.push(`${entry.status === 'new' ? 'New' : 'Tied'} reps · ${entry.weightKg === null ? 'BW' : formatKg(entry.weightKg)}`)
  if (items.length === 0) return dash
  return (
    <ul className="flex flex-col items-end gap-0.5">
      {items.map((item) => (
        <li key={item} className={cn('inline-flex items-center gap-1 text-caption whitespace-nowrap', item.startsWith('New') ? 'text-accent' : 'text-foreground-muted')}>
          {item.startsWith('New') && <Trophy className="size-3" aria-hidden="true" />}
          {item}
        </li>
      ))}
    </ul>
  )
}

/** One exercise, workout by workout (FIT-56): sets, metrics and changes; scrolls sideways with the metric names fixed. */
function ComparisonTable({ comparison }: { comparison: ExerciseComparison }) {
  const { exercise, workouts } = comparison
  if (!exercise || workouts.length === 0) return null
  const { loadType, loading } = exercise
  const span = workouts.length + 1
  const { working, warmups, workingRows } = splitSets(workouts)
  const spansYears = workouts[0]!.localStartDate.slice(0, 4) !== workouts.at(-1)!.localStartDate.slice(0, 4)
  const setText = (set: ComparisonWorkout['sets'][number]) => formatSetResult(set.weightKg ?? undefined, set.reps, loadType)
  const changeCell = (workout: ComparisonWorkout, percent: number | null) => (workout.changes.baselineSessionId === null ? dash : formatPercentChange(percent) === null ? dash : <Change percent={percent} against="" className="justify-end text-body-sm text-foreground" />)

  return (
    <section aria-labelledby="comparison-table-title" className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5">
        <h3 id="comparison-table-title" className="text-h4 text-foreground">
          Workout by workout
        </h3>
        <p className="text-caption text-foreground-muted">Oldest on the left, latest highlighted on the right. Working sets are numbered in the order they were done; set numbers aren’t matched across workouts.</p>
      </div>
      {/*
        Scrolls sideways inside its own box (relative: visually hidden text stays inside it). Browsers
        leave a partly visible link where it is when it takes focus, so a focused date is scrolled fully
        into view, clear of the sticky first column (scroll-padding-left = its width).
      */}
      <div
        role="region"
        aria-label="Comparison table (scrolls sideways)"
        tabIndex={0}
        onFocus={(event) => {
          if (event.target !== event.currentTarget) event.target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        }}
        className="focus-ring relative scroll-pl-28 overflow-x-auto rounded-card border border-border bg-surface sm:scroll-pl-44"
      >
        <table className="w-full border-separate border-spacing-0 text-left">
          <caption className="sr-only">
            {exercise.name}: the last {workouts.length} {workouts.length === 1 ? 'workout' : 'workouts'}, oldest first. Changes compare each workout with the previous one of this routine.
          </caption>
          <thead>
            <tr>
              <th scope="col" className="sticky left-0 z-20 bg-surface py-3 pr-2 pl-3 text-left text-caption font-medium text-foreground-muted sm:pl-4">
                Workout
              </th>
              {workouts.map((workout, index) => {
                const latest = index === workouts.length - 1
                return (
                  <th key={workout.sessionId} scope="col" className={cn('px-3 py-3 text-right align-bottom', latest ? 'border-t-4 border-primary bg-primary-subtle' : 'border-t-4 border-transparent')}>
                    <Link to={historyDetailPath(workout.sessionId)} className="focus-ring rounded-control text-label text-foreground hover:underline">
                      <time dateTime={workout.localStartDate}>{formatLocalDate(workout.localStartDate, spansYears)}</time>
                    </Link>
                    <span className="block text-caption font-normal text-foreground-muted">{latest ? 'Latest' : workout.routineName}</span>
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            <SectionRow title="Working sets" span={span} />
            {Array.from({ length: workingRows }, (_, row) => (
              <Row key={`set-${row}`} label={`Set ${row + 1}`} workouts={workouts} cells={working.map((sets) => (sets[row] ? setText(sets[row]!) : dash))} />
            ))}
            {warmups.some((sets) => sets.length > 0) && (
              <Row
                label="Warm-ups"
                hint="Not counted"
                workouts={workouts}
                cells={warmups.map((sets) =>
                  sets.length === 0 ? (
                    dash
                  ) : (
                    <ul className="flex flex-col items-end text-foreground-muted">
                      {sets.map((set, index) => (
                        <li key={index}>{setText(set)}</li>
                      ))}
                    </ul>
                  ),
                )}
              />
            )}
            <SectionRow title="Performance" span={span} />
            <Row label={metricLabel('maxWeightKg', loading, loadType)} hint="Heaviest working set" workouts={workouts} cells={workouts.map((w) => (w.metrics.maxWeightKg === null ? dash : formatKg(w.metrics.maxWeightKg)))} />
            <Row label={metricLabel('totalReps', loading, loadType)} workouts={workouts} cells={workouts.map((w) => (w.metrics.totalReps === null ? dash : formatCount(w.metrics.totalReps)))} />
            <Row label="Working sets" workouts={workouts} cells={workouts.map((w) => formatCount(w.metrics.completedSets))} />
            <Row label="Volume" hint="Weight × reps" workouts={workouts} cells={workouts.map((w) => formatVolume(w.metrics.volumeKg))} />
            <Row label="Estimated 1RM" hint={loadType === 'external' ? 'Best set, 1–12 reps' : 'Not for bodyweight'} workouts={workouts} cells={workouts.map((w) => (w.metrics.bestE1rmKg === null ? dash : formatKg(w.metrics.bestE1rmKg)))} />
            <Row label="Records" hint="Against all earlier workouts" workouts={workouts} cells={workouts.map((w) => <RecordCell key={w.sessionId} workout={w} />)} />
            <SectionRow title="Change vs previous workout" span={span} />
            <Row label={metricLabel('maxWeightKg', loading, loadType)} workouts={workouts} cells={workouts.map((w) => changeCell(w, w.changes.maxWeightKg))} />
            <Row
              label="Reps at same weight"
              hint="Heaviest weight only"
              workouts={workouts}
              cells={workouts.map((w) => {
                const text = formatSameWeightReps(w.changes.sameWeightReps, loadType)
                if (!text) return dash
                const [change, rest] = text.split(/ at (.*)/s)
                return (
                  <span className="flex flex-col items-end">
                    <span>{change}</span>
                    <span className="text-caption text-foreground-muted">at {rest}</span>
                  </span>
                )
              })}
            />
            <Row label="Volume" workouts={workouts} cells={workouts.map((w) => changeCell(w, w.changes.volumeKg))} />
            <Row label="Estimated 1RM" workouts={workouts} cells={workouts.map((w) => changeCell(w, w.changes.bestE1rmKg))} />
          </tbody>
        </table>
      </div>
      <p className="text-caption text-foreground-muted">
        Changes compare each workout with the previous one of this routine, also when that one isn’t shown. Reps at the same weight count only sets at exactly the heaviest weight of the workout. Initial record: the first workout with these figures, the baseline later workouts are measured against. — means no data or nothing to compare.
      </p>
    </section>
  )
}

export default ComparisonTable
