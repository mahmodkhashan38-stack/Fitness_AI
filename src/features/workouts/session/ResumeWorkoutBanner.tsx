import { Play, Timer } from 'lucide-react'
import { useLocation, useNavigate } from 'react-router'
import { Button } from '@/components/ui'
import { ROUTES } from '@/constants/routes'
import { useActiveWorkout } from '@/features/workouts/session/active-workout-context'
import { formatDuration, workoutElapsedMs } from '@/features/workouts/session/timers'
import { useServerNow } from '@/features/workouts/session/useServerNow'

/** "Workout in progress · Resume" in the app shell, on every screen but the workout itself (FIT-40). */
function ResumeWorkoutBanner() {
  const { workout } = useActiveWorkout()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const visible = workout !== null && !workout.discarding && pathname !== ROUTES.workoutSession
  const now = useServerNow(workout?.clockOffsetMs ?? 0, visible)
  if (!visible || !workout) return null
  const finishing = workout.finishing !== undefined
  return (
    <aside
      aria-label="Workout in progress"
      className="mb-5 flex flex-wrap items-center gap-3 rounded-card border border-accent bg-primary-subtle px-4 py-3 md:mb-6"
      data-testid="resume-workout"
    >
      <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-surface text-accent" aria-hidden="true">
        <Timer className="size-5" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <p className="text-label text-foreground">{finishing ? 'Workout finishing' : 'Workout in progress'}</p>
        <p className="truncate text-body-sm text-foreground-muted">
          {workout.session.routineName}
          {!finishing && (
            <>
              {' · '}
              <span className="tabular-nums">{formatDuration(workoutElapsedMs(workout.session, now))}</span>
            </>
          )}
        </p>
      </div>
      <Button size="sm" leftIcon={<Play />} onClick={() => navigate(ROUTES.workoutSession)}>
        {finishing ? 'View' : 'Resume'}
      </Button>
    </aside>
  )
}

export default ResumeWorkoutBanner
