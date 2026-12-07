import { ArrowLeft, Clock, LineChart, Pencil, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import { Alert, Badge, Button, Card, Dialog, EmptyState, Skeleton } from '@/components/ui'
import { exerciseProgressPath, ROUTES } from '@/constants/routes'
import { historyEditPath } from '@/features/workouts/history/history-paths'
import { loggingConvention } from '@/constants/muscles'
import { restBeforeSets } from '@/features/workouts/session/session-state'
import { formatDuration, setElapsedMs } from '@/features/workouts/session/timers'
import { formatCount, formatDateTimeIn, formatKg, formatSetResult, formatVolume, TOTAL_REPS_NOTE } from '@/features/workouts/session/workout-format'
import { apiErrorCode } from '@/services/api/auth'
import { deleteHistoryEntry } from '@/services/api/workout-history'
import { fetchSession } from '@/services/api/workout-sessions'
import type { WorkoutSession } from '@/types/workout-session'

type State = { status: 'loading' } | { status: 'missing' } | { status: 'error' } | { status: 'ready'; session: WorkoutSession }

function Totals({ session }: { session: WorkoutSession }) {
  const summary = session.summary
  if (!summary) return null
  const rows = [
    ['Duration', formatDuration(summary.durationMs)],
    ['Set time', formatDuration(summary.activeSetMs)],
    ['Rest', formatDuration(summary.restMs)],
    ['Between exercises', formatDuration(summary.transitionMs)],
    ['Working sets', formatCount(summary.completedSets)],
    ['Total reps', formatCount(summary.totalReps)],
    ['Volume', formatVolume(summary.volumeKg)],
  ] as const
  return (
    <Card padding="sm" className="flex flex-col gap-3">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
        {rows.map(([label, value]) => (
          <div key={label} className="flex flex-col">
            <dt className="text-caption text-foreground-muted">{label}</dt>
            <dd className="text-h4 text-foreground tabular-nums">{value}</dd>
          </div>
        ))}
        {summary.unattributedMs > 0 && (
          <div className="flex flex-col">
            <dt className="text-caption text-foreground-muted">Untimed sets</dt>
            {/* Time around sets logged without the timer is unknown: shown on its own, never as set time or rest. */}
            <dd className="text-h4 text-foreground tabular-nums">{formatDuration(summary.unattributedMs)}</dd>
          </div>
        )}
      </dl>
      <p className="text-caption text-foreground-muted">
        Total reps: {TOTAL_REPS_NOTE.charAt(0).toLowerCase() + TOTAL_REPS_NOTE.slice(1)} Durations are information only, not a measure of performance.
      </p>
    </Card>
  )
}

/** A completed workout (FIT-42): totals, every set with weight, reps, time and rest, notes; delete with confirmation. */
function WorkoutDetailView() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  // "Workout updated…" from the editor (FIT-52), shown once.
  const [notice, setNotice] = useState<string | null>(() => {
    const flash = (location.state as { flash?: unknown } | null)?.flash
    return typeof flash === 'string' ? flash : null
  })
  const [state, setState] = useState<State>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [confirming, setConfirming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    fetchSession(id, { signal: controller.signal }).then(
      ({ session }) => setState(session.status === 'completed' ? { status: 'ready', session } : { status: 'missing' }),
      (error: unknown) => {
        if (controller.signal.aborted) return
        setState({ status: apiErrorCode(error) === 'SESSION_NOT_FOUND' ? 'missing' : 'error' })
      },
    )
    return () => controller.abort()
  }, [id, attempt])

  useEffect(() => {
    if ((location.state as { flash?: unknown } | null)?.flash !== undefined) navigate(`${location.pathname}${location.search}`, { replace: true, state: null })
  }, [location, navigate])

  const remove = async () => {
    setDeleting(true)
    setDeleteError(null)
    try {
      await deleteHistoryEntry(id)
      navigate(`${ROUTES.workouts}?tab=history`, { replace: true, state: { flash: 'Workout deleted from your history.' } })
    } catch (error) {
      setDeleting(false)
      if (apiErrorCode(error) === 'SESSION_NOT_FOUND') navigate(`${ROUTES.workouts}?tab=history`, { replace: true })
      else setDeleteError('Couldn’t delete the workout. Check your connection and try again.')
    }
  }

  const back = (
    <Button variant="ghost" size="sm" leftIcon={<ArrowLeft />} className="-ml-2 self-start" onClick={() => navigate(`${ROUTES.workouts}?tab=history`)}>
      History
    </Button>
  )

  if (state.status === 'loading') {
    return (
      <section className="flex flex-col gap-4" aria-busy="true" aria-label="Loading workout">
        {back}
        <Skeleton className="h-10 w-2/3" />
        <Skeleton className="h-32 w-full rounded-card" />
        <Skeleton className="h-48 w-full rounded-card" />
      </section>
    )
  }
  if (state.status !== 'ready') {
    return (
      <section className="flex flex-col gap-4" aria-labelledby="page-title">
        {back}
        <h1 id="page-title" className="sr-only">
          Workout
        </h1>
        {state.status === 'missing' ? (
          <EmptyState icon={<Clock />} title="Workout not found" description="It may have been deleted." headingLevel="h2" />
        ) : (
          <Alert
            variant="danger"
            title="Couldn’t load the workout"
            action={
              <Button size="sm" variant="outline" onClick={() => (setState({ status: 'loading' }), setAttempt((value) => value + 1))}>
                Retry
              </Button>
            }
          >
            Check your connection and try again.
          </Alert>
        )}
      </section>
    )
  }

  const { session } = state
  const rests = restBeforeSets(session)
  return (
    <section className="flex flex-col gap-5" aria-labelledby="page-title">
      {back}
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 id="page-title" className="text-h2 break-words text-foreground">
            {session.routineName}
          </h1>
          <p className="text-body-sm text-foreground-muted">
            <time dateTime={session.startedAt}>{formatDateTimeIn(session.startedAt, session.timeZone)}</time>
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" leftIcon={<Pencil />} onClick={() => navigate(historyEditPath(id))}>
            Edit workout
          </Button>
          <Button variant="outline" leftIcon={<Trash2 />} onClick={() => setConfirming(true)}>
            Delete
          </Button>
        </div>
      </header>

      {notice && (
        <Alert variant="success" live onDismiss={() => setNotice(null)}>
          {notice}
        </Alert>
      )}

      <Totals session={session} />

      <section aria-labelledby="detail-exercises" className="flex flex-col gap-3">
        <h2 id="detail-exercises" className="text-h3 text-foreground">
          Exercises
        </h2>
        {session.exercises.length === 0 && <p className="text-body-sm text-foreground-muted">No exercises were recorded.</p>}
        <ol className="flex flex-col gap-3">
          {session.exercises.map((exercise) => {
            const done = exercise.sets.filter((set) => set.endedAt !== undefined)
            return (
              <li key={exercise.itemId}>
                <Card as="article" padding="sm" className="flex flex-col gap-3" aria-labelledby={`exercise-${exercise.itemId}`}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex min-w-0 flex-col">
                      <h3 id={`exercise-${exercise.itemId}`} className="text-h4 break-words text-foreground">
                        {exercise.name}
                      </h3>
                      <p className="text-caption text-foreground-muted">{loggingConvention(exercise.loading, exercise.loadType)}</p>
                    </div>
                    <Link to={exerciseProgressPath(exercise.exerciseKey)} className="focus-ring inline-flex min-h-11 items-center gap-1.5 rounded-control px-2 text-label text-accent hover:underline">
                      <LineChart className="size-4" aria-hidden="true" />
                      Progress <span className="sr-only">of {exercise.name}</span>
                    </Link>
                  </div>
                  {done.length === 0 ? (
                    <p className="text-body-sm text-foreground-muted">No sets were recorded.</p>
                  ) : (
                    <table className="w-full text-left text-body-sm">
                      <caption className="sr-only">Sets of {exercise.name}</caption>
                      <thead className="text-caption text-foreground-muted">
                        <tr>
                          <th scope="col" className="py-1 pr-2 font-medium">
                            Set
                          </th>
                          <th scope="col" className="py-1 pr-2 font-medium">
                            Result
                          </th>
                          <th scope="col" className="py-1 pr-2 text-right font-medium">
                            Time
                          </th>
                          <th scope="col" className="py-1 text-right font-medium">
                            Rest before
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {done.map((set, index) => {
                          const elapsed = setElapsedMs(set, Date.parse(set.endedAt!))
                          const rest = rests.get(set.setId)
                          return (
                            <tr key={set.setId} className="border-t border-border">
                              <td className="py-1.5 pr-2 text-foreground">
                                {index + 1}
                                {set.type === 'warmup' && <span className="text-foreground-muted"> · Warm-up</span>}
                              </td>
                              <td className="py-1.5 pr-2 text-foreground tabular-nums">
                                {formatSetResult(set.weightKg, set.reps ?? 0, exercise.loadType)}
                                {set.corrected && (
                                  <Badge variant="info" className="ml-1.5">
                                    Corrected
                                  </Badge>
                                )}
                              </td>
                              <td className="py-1.5 pr-2 text-right text-foreground tabular-nums">{elapsed === null ? <span className="text-foreground-muted">Untimed</span> : formatDuration(elapsed)}</td>
                              <td className="py-1.5 text-right text-foreground-muted tabular-nums">{rest === undefined ? '—' : formatDuration(rest)}</td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  )}
                  {exercise.summary && (
                    <p className="text-caption text-foreground-muted">
                      {formatCount(exercise.summary.completedSets)} working sets
                      {/* No load (bodyweight only) has no volume: not shown as 0 kg. */}
                      {exercise.summary.volumeKg > 0 && ` · ${formatKg(exercise.summary.volumeKg)}`} · rest {formatDuration(exercise.summary.restMs)}
                    </p>
                  )}
                  {exercise.notes && <p className="text-body-sm whitespace-pre-wrap text-foreground-muted">Notes: {exercise.notes}</p>}
                </Card>
              </li>
            )
          })}
        </ol>
      </section>

      <Dialog
        open={confirming}
        onClose={() => !deleting && setConfirming(false)}
        title="Delete this workout?"
        alert
        size="sm"
        description={`“${session.routineName}” will be removed from your history. Records and weekly analytics are recalculated without it. This can’t be undone.`}
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirming(false)} disabled={deleting} data-autofocus>
              Keep it
            </Button>
            <Button variant="destructive" leftIcon={<Trash2 />} onClick={() => void remove()} loading={deleting} loadingText="Deleting…">
              Delete workout
            </Button>
          </>
        }
      >
        {deleteError && (
          <Alert variant="danger" live>
            {deleteError}
          </Alert>
        )}
      </Dialog>
    </section>
  )
}

export default WorkoutDetailView
