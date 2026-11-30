import { CircleCheck, CloudOff, Trophy } from 'lucide-react'
import { Badge, Card } from '@/components/ui'
import { exerciseSummary, newRecords } from '@/features/workouts/session/session-state'
import { formatDuration } from '@/features/workouts/session/timers'
import { formatCount, formatVolume } from '@/features/workouts/session/workout-format'
import type { ExerciseContext, ExerciseSummary, SessionExercise, SessionSummary, WorkoutSession } from '@/types/workout-session'

/** Totals of the workout: the server's summary once completed, else the same numbers worked out here. */
function totals(session: WorkoutSession, finishedAt: string | undefined): SessionSummary {
  if (session.summary) return session.summary
  const exercises = session.exercises.map((_, e) => exerciseSummary(session, e))
  const sum = (key: keyof ExerciseSummary) => exercises.reduce((total, entry) => total + ((entry[key] as number | null) ?? 0), 0)
  const durationMs = Math.max(0, Date.parse(finishedAt ?? session.finishedAt ?? session.startedAt) - Date.parse(session.startedAt))
  return {
    durationMs,
    activeSetMs: sum('activeSetMs'),
    restMs: sum('restMs'),
    transitionMs: 0,
    unattributedMs: 0,
    completedSets: sum('completedSets'),
    warmupSets: sum('warmupSets'),
    totalReps: sum('totalReps'),
    volumeKg: Math.round(sum('volumeKg') * 100) / 100,
    untimedSets: sum('untimedSets'),
  }
}

export function RecordBadges({ exercise, summary, context, provisional }: { exercise: SessionExercise; summary: ExerciseSummary; context: ExerciseContext | undefined; provisional: boolean }) {
  const beaten = newRecords(exercise, summary, context)
  const labels = [beaten.maxWeightKg && 'Heaviest weight', beaten.bestE1rmKg && 'Best estimated 1RM', beaten.maxReps && 'Most reps'].filter((label): label is string => Boolean(label))
  if (labels.length === 0) return null
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label={provisional ? 'New personal records (provisional until synced)' : 'New personal records'}>
      {labels.map((label) => (
        <li key={label}>
          <Badge variant="success" icon={<Trophy />}>
            {label}
            {provisional ? ' (provisional)' : ''}
          </Badge>
        </li>
      ))}
    </ul>
  )
}

export function ExerciseStats({ summary }: { summary: ExerciseSummary }) {
  const stats = [
    ['Working sets', formatCount(summary.completedSets)],
    ['Total reps', formatCount(summary.totalReps)],
    ['Volume', formatVolume(summary.volumeKg)],
    ['Set time', formatDuration(summary.activeSetMs)],
    ['Rest', formatDuration(summary.restMs)],
  ] as const
  return (
    <dl className="grid grid-cols-3 gap-x-3 gap-y-2 sm:grid-cols-5">
      {stats.map(([label, value]) => (
        <div key={label} className="flex min-w-0 flex-col">
          <dt className="text-caption text-foreground-muted">{label}</dt>
          <dd className="text-label text-foreground tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

export interface WorkoutSummaryProps {
  session: WorkoutSession
  context: ExerciseContext[]
  /** Not confirmed by the server yet (finished offline). */
  pending: boolean
  finishedAt?: string
}

/** The finished workout (FIT-40): totals and each exercise's summary. */
function WorkoutSummary({ session, context, pending, finishedAt }: WorkoutSummaryProps) {
  const total = totals(session, finishedAt)
  const headline = [
    ['Duration', formatDuration(total.durationMs)],
    ['Working sets', formatCount(total.completedSets)],
    ['Total reps', formatCount(total.totalReps)],
    ['Volume', formatVolume(total.volumeKg)],
  ] as const
  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-start gap-3">
        <span className="flex size-12 shrink-0 items-center justify-center rounded-card bg-success-subtle text-success" aria-hidden="true">
          {pending ? <CloudOff className="size-6" /> : <CircleCheck className="size-6" />}
        </span>
        <div className="flex min-w-0 flex-col gap-1">
          <h1 id="page-title" className="text-h1 text-foreground">
            {pending ? 'Workout finished' : 'Workout complete'}
          </h1>
          <p className="text-body text-foreground-muted">
            {pending ? 'Saved on this device. It will be added to your history as soon as you’re online.' : `${session.routineName} is in your history.`}
          </p>
        </div>
      </div>
      <Card padding="sm">
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {headline.map(([label, value]) => (
            <div key={label} className="flex flex-col">
              <dt className="text-caption text-foreground-muted">{label}</dt>
              <dd className="text-h3 text-foreground tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      </Card>
      <section aria-labelledby="summary-exercises" className="flex flex-col gap-3">
        <h2 id="summary-exercises" className="text-h3 text-foreground">
          Exercises
        </h2>
        <ul className="flex flex-col gap-3">
          {session.exercises.map((exercise, e) => {
            const summary = exercise.summary ?? exerciseSummary(session, e)
            return (
              <li key={exercise.itemId}>
                <Card as="article" padding="sm" className="flex flex-col gap-3" aria-label={exercise.name}>
                  <h3 className="text-h4 text-foreground">{exercise.name}</h3>
                  <ExerciseStats summary={summary} />
                  <RecordBadges exercise={exercise} summary={summary} context={context.find((entry) => entry.exerciseKey === exercise.exerciseKey)} provisional={pending} />
                </Card>
              </li>
            )
          })}
        </ul>
      </section>
    </div>
  )
}

export default WorkoutSummary
