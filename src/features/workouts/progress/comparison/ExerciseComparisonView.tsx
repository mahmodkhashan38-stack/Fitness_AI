import { Dumbbell, LineChart } from 'lucide-react'
import { useCallback, useMemo } from 'react'
import { Link, useSearchParams } from 'react-router'
import { Alert, Button, EmptyState, Select, Skeleton } from '@/components/ui'
import { ROUTES } from '@/constants/routes'
import ComparisonTable from '@/features/workouts/progress/comparison/ComparisonTable'
import { PERIODS, parsePeriod } from '@/features/workouts/progress/comparison/comparison-format'
import PerformanceAnalytics from '@/features/workouts/progress/comparison/PerformanceAnalytics'
import SummaryCards from '@/features/workouts/progress/comparison/SummaryCards'
import { useLoad } from '@/features/workouts/progress/use-load'
import { useOnlineStatus } from '@/hooks/useOnlineStatus'
import { fetchComparisonOptions, fetchExerciseComparison, NO_ROUTINE } from '@/services/api/exercise-comparison'
import { isUpstreamUnavailable } from '@/services/api/wake'
import type { ComparisonOptionRoutine, ComparisonWorkoutCount } from '@/types/exercise-comparison'
import { cn } from '@/utils/cn'

const routineValue = (routine: ComparisonOptionRoutine) => routine.routineId ?? NO_ROUTINE

function PeriodPicker({ value, onChange }: { value: ComparisonWorkoutCount; onChange: (value: ComparisonWorkoutCount) => void }) {
  return (
    <div role="group" aria-label="Workouts to compare" className="grid grid-cols-3 gap-1 rounded-control bg-surface-elevated p-1">
      {PERIODS.map((period) => (
        <button
          key={period.value}
          type="button"
          aria-pressed={period.value === value}
          title={period.description}
          onClick={() => onChange(period.value)}
          className={cn(
            'focus-ring min-h-11 rounded-control px-2 text-label transition-colors',
            period.value === value ? 'bg-primary text-primary-foreground shadow-sm' : 'text-foreground-muted hover:bg-surface hover:text-foreground',
          )}
        >
          {period.label}
        </button>
      ))}
    </div>
  )
}

/** Error, offline or waking server: says which, and offers a retry. */
function LoadProblem({ error, what, onRetry }: { error: unknown; what: string; onRetry: () => void }) {
  const online = useOnlineStatus()
  const waking = isUpstreamUnavailable(error)
  return (
    <Alert
      variant={online && !waking ? 'danger' : 'warning'}
      title={!online ? 'You’re offline' : waking ? 'The server is starting up' : `Couldn’t load ${what}`}
      action={
        <Button size="sm" variant="outline" onClick={onRetry}>
          Retry
        </Button>
      }
    >
      {!online ? 'Progress needs a connection. Your workouts are safe; reconnect and retry.' : waking ? 'It was asleep and usually needs about 20 seconds. Retry in a moment.' : 'Check your connection and try again.'}
    </Alert>
  )
}

/**
 * The Exercise progress tab (FIT-56): one exercise of one routine across its latest completed
 * workouts. Choices are kept in the URL (`workouts`, `routine`, `exerciseKey`), so a reload or a
 * shared link shows the same comparison. Every request asks the server again: completed, edited or
 * deleted workouts show at once.
 */
function ExerciseComparisonView() {
  const [params, setParams] = useSearchParams()
  const period = parsePeriod(params.get('workouts'))
  const [options, retryOptions] = useLoad(useCallback((signal: AbortSignal) => fetchComparisonOptions({ signal }), []))

  const routines = useMemo(() => (options.status === 'ready' ? options.data : []), [options])
  const requestedRoutine = params.get('routine')
  // Default: the most recently trained routine (the server lists those first).
  const routine = routines.find((entry) => routineValue(entry) === requestedRoutine) ?? routines.find((entry) => entry.exercises.some((exercise) => exercise.workouts > 0)) ?? routines[0] ?? null
  const requestedExercise = params.get('exerciseKey')
  const exercise = routine ? (routine.exercises.find((entry) => entry.exerciseKey === requestedExercise) ?? routine.exercises.find((entry) => entry.workouts > 0) ?? routine.exercises[0] ?? null) : null

  const update = (changes: Record<string, string | null>) =>
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous)
        for (const [key, value] of Object.entries(changes)) if (value === null) next.delete(key)
        else next.set(key, value)
        return next
      },
      { replace: true },
    )

  const routineId = routine?.routineId ?? null
  const exerciseKey = exercise?.exerciseKey ?? null
  const loadComparison = useMemo(
    () => (routine && exerciseKey ? (signal: AbortSignal) => fetchExerciseComparison({ routineId, exerciseKey, workouts: period }, { signal }) : null),
    [routine, routineId, exerciseKey, period],
  )
  const [comparison, retryComparison] = useLoad(loadComparison)

  if (options.status === 'loading') {
    return (
      <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading exercise progress">
        <Skeleton className="h-12 w-full rounded-control" />
        <Skeleton className="h-20 w-full rounded-card" />
        <Skeleton className="h-64 w-full rounded-card" />
      </div>
    )
  }
  if (options.status === 'error') return <LoadProblem error={options.error} what="your routines" onRetry={retryOptions} />
  if (routines.length === 0 || !routine) {
    return (
      <EmptyState
        icon={<LineChart />}
        title="Nothing to compare yet"
        description="Create a routine and finish a workout: each exercise is then compared workout by workout here."
        headingLevel="h2"
        action={
          <Link to={ROUTES.workouts} className="focus-ring inline-flex min-h-11 items-center gap-2 rounded-control bg-primary px-4 text-label text-primary-foreground hover:bg-primary-hover">
            <Dumbbell className="size-4" aria-hidden="true" /> Go to workouts
          </Link>
        }
      />
    )
  }

  const routineOptions = routines.map((entry) => ({ value: routineValue(entry), label: entry.deleted ? `${entry.name} (deleted)` : entry.name }))
  const exerciseOptions = routine.exercises.map((entry) => ({
    value: entry.exerciseKey,
    label: `${entry.name}${!entry.inRoutine ? ' (no longer in this routine)' : entry.workouts === 0 ? ' (not done yet)' : ''}`,
  }))

  return (
    <div className="flex flex-col gap-5">
      <PeriodPicker value={period} onChange={(value) => update({ workouts: String(value) })} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Select label="Routine" options={routineOptions} value={routineValue(routine)} onChange={(event) => update({ routine: event.target.value, exerciseKey: null })} />
        <Select
          label="Exercise"
          options={exerciseOptions}
          value={exerciseKey ?? ''}
          placeholder={exerciseOptions.length === 0 ? 'No exercises in this routine' : undefined}
          disabled={exerciseOptions.length === 0}
          onChange={(event) => update({ exerciseKey: event.target.value })}
        />
      </div>

      {routine.deleted && <p className="text-caption text-foreground-muted">This routine was deleted; its completed workouts are kept and compared here.</p>}

      {exerciseKey &&
        (comparison.status === 'loading' ? (
          <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading the comparison">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {[0, 1, 2, 3].map((n) => (
                <Skeleton key={n} className="h-28 w-full rounded-card" />
              ))}
            </div>
            <Skeleton className="h-72 w-full rounded-card" />
          </div>
        ) : comparison.status === 'error' ? (
          <LoadProblem error={comparison.error} what="this comparison" onRetry={retryComparison} />
        ) : comparison.data.workouts.length === 0 ? (
          <p className="rounded-card border border-border bg-surface p-4 text-body-sm break-words text-foreground-muted">
            No completed workouts of {exercise?.name} in {routine.name} yet. Finish a workout with it and the comparison appears here.
          </p>
        ) : (
          <div className="flex flex-col gap-6" aria-live="polite" aria-busy="false">
            {comparison.data.workouts.length < period && (
              <p className="text-caption text-foreground-muted">
                {comparison.data.workouts.length === 1
                  ? 'Only one completed workout so far: nothing to compare with yet.'
                  : `Only ${comparison.data.workouts.length} completed workouts so far; all are shown.`}
              </p>
            )}
            {comparison.data.otherConventionWorkouts > 0 && (
              <p className="text-caption text-foreground-muted">
                {comparison.data.otherConventionWorkouts} earlier {comparison.data.otherConventionWorkouts === 1 ? 'workout was' : 'workouts were'} logged another way (a different load type or per-side/per-dumbbell setting) and {comparison.data.otherConventionWorkouts === 1 ? 'isn’t' : 'aren’t'} compared.
              </p>
            )}
            <SummaryCards comparison={comparison.data} />
            <ComparisonTable comparison={comparison.data} />
            <PerformanceAnalytics key={`${routineValue(routine)}|${exerciseKey}`} comparison={comparison.data} />
          </div>
        ))}
    </div>
  )
}

export default ExerciseComparisonView
