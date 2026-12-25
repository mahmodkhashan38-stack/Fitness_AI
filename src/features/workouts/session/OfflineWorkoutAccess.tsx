import { Dumbbell } from 'lucide-react'
import { lazy, Suspense, useState, type ReactNode } from 'react'
import { Alert, Button, Spinner } from '@/components/ui'
import { offlineWorkoutAccess } from '@/features/workouts/session/session-lease'

const OfflineWorkout = lazy(() => import('@/features/workouts/session/OfflineWorkout'))

/**
 * FIT-40: a workout in progress stays usable when the app is reopened offline. The session can't
 * be verified then, so the app's pages stay hidden, but the workout kept on this device can be
 * continued; it syncs once the server is reachable again.
 *
 * FIT-51: only for the user the server last confirmed on this device, while that can still be true
 * (session-lease). Otherwise the stored workout is locked: nothing about it is shown (not even its
 * name), and nothing is removed; it continues once its user signs in again.
 */
function OfflineWorkoutAccess({ children }: { children: ReactNode }) {
  const [access] = useState(() => offlineWorkoutAccess())
  const [open, setOpen] = useState(false)
  if (access.kind === 'none') return <>{children}</>
  if (access.kind === 'locked') {
    return (
      <>
        {children}
        <Alert variant="info" title="A workout is saved on this device">
          Sign in again once you’re back online to continue it. It stays saved until then.
        </Alert>
      </>
    )
  }
  if (open) {
    return (
      <Suspense
        fallback={
          <p role="status" className="flex items-center gap-2 text-body-sm text-foreground-muted">
            <Spinner size="sm" label={null} /> Loading workout…
          </p>
        }
      >
        <div className="flex flex-col gap-4 py-6">
          <Alert variant="warning">You’re working offline. Your workout is saved on this device and syncs when you’re back online.</Alert>
          <OfflineWorkout userId={access.userId} />
        </div>
      </Suspense>
    )
  }
  return (
    <>
      {children}
      <Alert
        variant="info"
        title="Your workout is saved on this device"
        action={
          <Button size="sm" leftIcon={<Dumbbell />} onClick={() => setOpen(true)}>
            Continue workout
          </Button>
        }
      >
        You can keep logging sets offline.
      </Alert>
    </>
  )
}

export default OfflineWorkoutAccess
