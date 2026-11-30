import { ChevronRight, History, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { Alert, Button, Card, EmptyState, Skeleton } from '@/components/ui'
import { historyDetailPath } from '@/features/workouts/history/history-paths'
import { formatDuration } from '@/features/workouts/session/timers'
import { formatCount, formatDateTimeIn, formatVolume } from '@/features/workouts/session/workout-format'
import { fetchHistory } from '@/services/api/workout-history'
import type { HistoryItem } from '@/types/workout-history'

type State = { status: 'loading' } | { status: 'error' } | { status: 'ready'; sessions: HistoryItem[]; nextCursor: string | null; loadingMore: boolean; moreFailed: boolean }


/** The History tab (FIT-42): completed workouts, newest first, 20 at a time. */
function HistoryList() {
  const [state, setState] = useState<State>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    fetchHistory({ signal: controller.signal }).then(
      (page) => setState({ status: 'ready', sessions: page.sessions, nextCursor: page.nextCursor, loadingMore: false, moreFailed: false }),
      () => {
        if (!controller.signal.aborted) setState({ status: 'error' })
      },
    )
    return () => controller.abort()
  }, [attempt])

  const loadMore = useCallback(async () => {
    if (state.status !== 'ready' || !state.nextCursor || state.loadingMore) return
    setState({ ...state, loadingMore: true, moreFailed: false })
    try {
      const page = await fetchHistory({ before: state.nextCursor })
      setState((current) => (current.status === 'ready' ? { ...current, sessions: [...current.sessions, ...page.sessions], nextCursor: page.nextCursor, loadingMore: false } : current))
    } catch {
      setState((current) => (current.status === 'ready' ? { ...current, loadingMore: false, moreFailed: true } : current))
    }
  }, [state])

  if (state.status === 'loading') {
    return (
      <div className="flex flex-col gap-3" role="status" aria-label="Loading history">
        {[0, 1, 2].map((key) => (
          <Skeleton key={key} className="h-24 w-full rounded-card" />
        ))}
      </div>
    )
  }
  if (state.status === 'error') {
    return (
      <Alert
        variant="danger"
        title="Couldn’t load your history"
        action={
          <Button size="sm" variant="outline" leftIcon={<RefreshCw />} onClick={() => (setState({ status: 'loading' }), setAttempt((value) => value + 1))}>
            Retry
          </Button>
        }
      >
        Check your connection and try again.
      </Alert>
    )
  }
  if (state.sessions.length === 0) {
    return (
      <div className="rounded-card border border-dashed border-border-strong bg-surface">
        <EmptyState icon={<History />} title="No completed workouts yet" description="Finished workouts appear here with their sets, times and volume." headingLevel="h2" />
      </div>
    )
  }
  return (
    <section aria-labelledby="history-heading" className="flex flex-col gap-3">
      <h2 id="history-heading" className="sr-only">
        Completed workouts
      </h2>
      <ol className="flex flex-col gap-3" aria-label="Completed workouts">
        {state.sessions.map((session) => (
          <li key={session.id}>
            <Card as="article" padding="sm" className="relative transition-colors hover:border-border-strong" aria-labelledby={`history-${session.id}`}>
              <div className="flex items-start gap-3">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <h3 id={`history-${session.id}`} className="text-h4 break-words text-foreground">
                    <Link to={historyDetailPath(session.id)} className="focus-ring rounded-control after:absolute after:inset-0 after:content-['']">
                      {session.routineName}
                    </Link>
                  </h3>
                  <p className="text-body-sm text-foreground-muted">
                    <time dateTime={session.startedAt}>{formatDateTimeIn(session.startedAt, session.timeZone)}</time>
                  </p>
                  <dl className="mt-1 grid grid-cols-3 gap-x-3 gap-y-1 text-body-sm sm:grid-cols-6">
                    {(
                      [
                        ['Duration', formatDuration(session.summary.durationMs)],
                        ['Exercises', formatCount(session.exerciseCount)],
                        ['Sets', formatCount(session.summary.completedSets)],
                        ['Total reps', formatCount(session.summary.totalReps)],
                        ['Volume', formatVolume(session.summary.volumeKg)],
                      ] as const
                    ).map(([label, value]) => (
                      <div key={label} className="flex min-w-0 flex-col">
                        <dt className="text-caption text-foreground-muted">{label}</dt>
                        <dd className="text-label text-foreground tabular-nums">{value}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
                <ChevronRight className="mt-1 size-5 shrink-0 text-foreground-muted" aria-hidden="true" />
              </div>
            </Card>
          </li>
        ))}
      </ol>
      {state.moreFailed && <Alert variant="danger">Couldn’t load more workouts. Try again.</Alert>}
      {state.nextCursor && (
        <Button variant="outline" onClick={() => void loadMore()} loading={state.loadingMore} loadingText="Loading…" className="self-center">
          Show older workouts
        </Button>
      )}
    </section>
  )
}

export default HistoryList
