import ActiveWorkoutView from '@/features/workouts/session/ActiveWorkoutView'
import { UserWorkoutProvider } from '@/features/workouts/session/ActiveWorkoutProvider'

/** The stored workout without the app shell, while the session can't be verified (loaded on demand). */
function OfflineWorkout({ userId }: { userId: string }) {
  return (
    <UserWorkoutProvider userId={userId}>
      <ActiveWorkoutView />
    </UserWorkoutProvider>
  )
}

export default OfflineWorkout
