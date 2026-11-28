import { useParams } from 'react-router'
import RoutineEditor from '@/features/workouts/editor/RoutineEditor'

/** /workouts/new and /workouts/:id/edit (FIT-36). Loaded on demand (see app/router.tsx). */
function RoutineEditorPage() {
  const { id } = useParams()
  // A new key per routine: switching between routines starts a fresh editor.
  return <RoutineEditor key={id ?? 'new'} routineId={id} />
}

export default RoutineEditorPage
