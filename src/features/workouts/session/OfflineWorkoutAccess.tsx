import { Dumbbell } from 'lucide-react'
import { lazy, Suspense, useState, type ReactNode } from 'react'
import { Alert, Button, Spinner } from '@/components/ui'
import { storedWorkoutUserId } from '@/features/workouts/session/session-store'

const OfflineWorkout = lazy(() => import('@/features/workouts/session/OfflineWorkout'))

/**
 * FIT-40: a workout in progress stays usable when the app is reopened offline. The session can't
 * be verified then, so the app's pages stay hidden, but the workout kept on this device can be
 * continued; it syncs once the server is reachable again.
 */
function OfflineWorkoutAccess({ children }: { children: ReactNode }) {
  const [userId] = useState(storedWorkoutUserId)
  const [open, setOpen] = useState(false)
  if (!userId) return <>{children}</>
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
          <OfflineWorkout userId={userId} />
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
