import WorkoutsView from '@/features/workouts/WorkoutsView'

/** /workouts (FIT-35). Loaded on demand (see app/router.tsx), so it doesn't grow the main bundle. */
function WorkoutsPage() {
  return <WorkoutsView />
}

export default WorkoutsPage
