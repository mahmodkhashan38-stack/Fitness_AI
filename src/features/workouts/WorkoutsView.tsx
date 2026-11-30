import { CalendarClock, Copy, Dumbbell, History, ListChecks, MoreVertical, Pencil, Play, Plus, Trash2 } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router'
import { Alert, Button, Card, Dialog, EmptyState, Menu, Skeleton, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui'
import { APP_LOCALE } from '@/constants/locale'
import { ROUTES, routineEditPath } from '@/constants/routes'
import { conventionChanges } from '@/features/workouts/routine-draft'
import { useActiveWorkout } from '@/features/workouts/session/active-workout-context'
import { useRoutines } from '@/features/workouts/useRoutines'
import { fetchRoutine, toRoutineFormError } from '@/services/api/workout-routines'
import type { RoutineSummary } from '@/types/workout-routine'

type Tab = 'routines' | 'history'

const formatDate = (iso: string) => {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat(APP_LOCALE, { day: 'numeric', month: 'short', year: 'numeric' }).format(date)
}

const errorMessage = (error: unknown, fallback: string) => toRoutineFormError(error)?.message ?? fallback

interface RoutineCardProps {
  routine: RoutineSummary
  busy: boolean
  starting: boolean
  onStart: () => void
  onEdit: () => void
  onDuplicate: () => void
  onDelete: () => void
}

function RoutineCard({ routine, busy, starting, onStart, onEdit, onDuplicate, onDelete }: RoutineCardProps) {
  const headingId = useId()
  const exercises = `${routine.exerciseCount} ${routine.exerciseCount === 1 ? 'exercise' : 'exercises'}`
  return (
    <Card as="article" padding="sm" aria-labelledby={headingId} aria-busy={busy || undefined} className="flex min-w-0 flex-col gap-4" data-routine={routine.id}>
      <div className="flex items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h3 id={headingId} className="text-h4 break-words text-foreground">
            {routine.name}
          </h3>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-body-sm text-foreground-muted">
            <span className="inline-flex items-center gap-1.5">
              <ListChecks className="size-4" aria-hidden="true" />
              {exercises}
            </span>
            <span aria-hidden="true">·</span>
            <span className="inline-flex items-center gap-1.5">
              <CalendarClock className="size-4" aria-hidden="true" />
              {routine.lastPerformedAt ? `Last performed ${formatDate(routine.lastPerformedAt)}` : 'Not performed yet'}
            </span>
          </p>
        </div>
        <Menu
          label={`Actions for ${routine.name}`}
          icon={<MoreVertical />}
          items={[
            { id: 'edit', label: 'Edit', icon: <Pencil />, onSelect: onEdit },
            { id: 'duplicate', label: 'Duplicate', icon: <Copy />, onSelect: onDuplicate, disabled: busy },
            { id: 'delete', label: 'Delete', icon: <Trash2 />, destructive: true, onSelect: onDelete, disabled: busy },
          ]}
          className="-mt-1 -mr-1"
        />
      </div>
      {/* The visible label starts the accessible name (WCAG 2.5.3), the routine tells the cards apart. */}
      <Button fullWidth leftIcon={<Play />} loading={starting} loadingText="Starting…" onClick={onStart} aria-label={`Start Workout: ${routine.name}`}>
        Start Workout
      </Button>
    </Card>
  )
}

function RoutinesSkeleton() {
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" aria-hidden="true">
      {[0, 1, 2].map((index) => (
        <Card key={index} padding="sm" className="flex flex-col gap-4">
          <Skeleton className="h-5 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
          <Skeleton shape="rect" className="h-11 w-full" />
        </Card>
      ))}
    </div>
  )
}

interface ConventionNotice {
  copyId: string
  name: string
  changes: ReturnType<typeof conventionChanges>
}

/** The Workouts page (FIT-35): the user's routines with their actions, and the History tab. */
function WorkoutsView() {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const tab: Tab = searchParams.get('tab') === 'history' ? 'history' : 'routines'
  const { state, reload, remove, duplicate } = useRoutines()
  const [busyId, setBusyId] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<RoutineSummary | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const location = useLocation()
  // "Saved …" from the routine editor, shown once.
  const [notice, setNotice] = useState<{ variant: 'success' | 'danger'; text: string } | null>(() => {
    const flash = (location.state as { flash?: unknown } | null)?.flash
    return typeof flash === 'string' ? { variant: 'success', text: flash } : null
  })
  const [convention, setConvention] = useState<ConventionNotice | null>(null)
  const { workout, start } = useActiveWorkout()
  const [startingId, setStartingId] = useState<string | null>(null)
  const [inProgress, setInProgress] = useState(false)

  // FIT-40: one workout at a time; the server starts it from the routine (the routine itself never changes).
  const onStart = async (routine: RoutineSummary) => {
    if (startingId) return
    if (workout && !workout.discarding) {
      setInProgress(true)
      return
    }
    setStartingId(routine.id)
    setNotice(null)
    const result = await start(routine.id)
    setStartingId(null)
    if (result.ok) navigate(ROUTES.workoutSession)
    else if (result.reason === 'active-exists') setInProgress(true)
    else setNotice({ variant: 'danger', text: result.message })
  }

  useEffect(() => {
    if ((location.state as { flash?: unknown } | null)?.flash !== undefined) navigate(`${location.pathname}${location.search}`, { replace: true, state: null })
  }, [location, navigate])

  const selectTab = (value: string) => {
    setSearchParams(value === 'history' ? { tab: 'history' } : {}, { replace: true })
  }

  const onDuplicate = async (routine: RoutineSummary) => {
    setBusyId(routine.id)
    setNotice(null)
    setConvention(null)
    try {
      const copy = await duplicate(routine.id)
      setNotice({ variant: 'success', text: `Created “${copy.name}”.` })
      // FIT-36: point out items whose custom exercise now uses another loading convention.
      if (copy.exercises.some((item) => item.source === 'custom')) {
        const original = await fetchRoutine(routine.id).catch(() => null)
        const changes = original ? conventionChanges(original, copy) : {}
        if (Object.keys(changes).length > 0) setConvention({ copyId: copy.id, name: copy.name, changes })
      }
    } catch (error) {
      setNotice({ variant: 'danger', text: errorMessage(error, 'Couldn’t duplicate the routine. Please try again.') })
    } finally {
      setBusyId(null)
    }
  }

  const onConfirmDelete = async () => {
    if (!confirmDelete) return
    setDeleting(true)
    setDeleteError(null)
    try {
      await remove(confirmDelete.id)
      setNotice({ variant: 'success', text: `Deleted “${confirmDelete.name}”.` })
      if (convention?.copyId === confirmDelete.id) setConvention(null)
      setConfirmDelete(null)
    } catch (error) {
      setDeleteError(errorMessage(error, 'Couldn’t delete the routine. Please try again.'))
    } finally {
      setDeleting(false)
    }
  }

  const createButton = (
    <Button leftIcon={<Plus />} onClick={() => navigate(ROUTES.workoutNew)}>
      Create Workout
    </Button>
  )

  return (
    <section className="flex flex-col gap-6 md:gap-8" aria-labelledby="page-title">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-start gap-4">
          <span className="flex size-12 shrink-0 items-center justify-center rounded-card bg-primary-subtle text-accent md:size-14" aria-hidden="true">
            <Dumbbell className="size-6 md:size-7" />
          </span>
          <div className="flex min-w-0 flex-col gap-1.5">
            <h1 id="page-title" className="text-h1 text-foreground">
              Workouts
            </h1>
            <p className="max-w-prose text-body text-foreground-muted">Plan your routines and review past workouts.</p>
          </div>
        </div>
        <div className="flex [&>*]:w-full sm:[&>*]:w-auto">{createButton}</div>
      </header>

      <Tabs value={tab} onValueChange={selectTab} variant="underline">
        <TabsList aria-label="Workouts">
          <TabsTrigger value="routines" icon={<ListChecks />}>
            Routines
          </TabsTrigger>
          <TabsTrigger value="history" icon={<History />}>
            History
          </TabsTrigger>
        </TabsList>

        <TabsContent value="routines" className="pt-5">
          <div className="flex flex-col gap-4">
            {notice && (
              <Alert variant={notice.variant} live onDismiss={() => setNotice(null)}>
                {notice.text}
              </Alert>
            )}
            {convention && (
              <Alert
                variant="warning"
                live
                title="Check the target weights"
                onDismiss={() => setConvention(null)}
                action={
                  <Button size="sm" variant="outline" onClick={() => navigate(routineEditPath(convention.copyId), { state: { conventionChanges: convention.changes } })}>
                    Review “{convention.name}”
                  </Button>
                }
              >
                {Object.keys(convention.changes).length === 1 ? 'One exercise' : `${Object.keys(convention.changes).length} exercises`} in the copy now log weight
                differently, because the custom exercise changed since the original was planned.
              </Alert>
            )}

            {state.status === 'loading' && (
              <>
                <p role="status" className="sr-only">
                  Loading routines…
                </p>
                <RoutinesSkeleton />
              </>
            )}
            {state.status === 'error' && (
              <Alert
                variant="danger"
                title="Couldn’t load your routines"
                action={
                  <Button size="sm" variant="outline" onClick={reload}>
                    Try again
                  </Button>
                }
              >
                {errorMessage(state.error, 'Something went wrong. Please try again.')}
              </Alert>
            )}
            {state.status === 'ready' && state.routines.length === 0 && (
              <div className="rounded-card border border-dashed border-border-strong bg-surface">
                <EmptyState
                  icon={<Dumbbell />}
                  title="No routines yet"
                  description="Create a routine to plan your exercises, sets and rest."
                  headingLevel="h2"
                  action={createButton}
                />
              </div>
            )}
            {state.status === 'ready' && state.routines.length > 0 && (
              <>
                <h2 className="sr-only">Your routines</h2>
                <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" aria-label="Your routines">
                  {state.routines.map((routine) => (
                    <li key={routine.id} className="flex min-w-0 [&>*]:w-full">
                      <RoutineCard
                        routine={routine}
                        busy={busyId === routine.id}
                        starting={startingId === routine.id}
                        onStart={() => void onStart(routine)}
                        onEdit={() => navigate(routineEditPath(routine.id))}
                        onDuplicate={() => void onDuplicate(routine)}
                        onDelete={() => {
                          setDeleteError(null)
                          setConfirmDelete(routine)
                        }}
                      />
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </TabsContent>

        <TabsContent value="history" className="pt-5">
          <div className="rounded-card border border-dashed border-border-strong bg-surface">
            <EmptyState
              icon={<History />}
              title="No completed workouts yet"
              description="Your finished workouts will appear here, newest first."
              headingLevel="h2"
              action={
                <Button variant="outline" onClick={() => selectTab('routines')}>
                  Go to routines
                </Button>
              }
            />
          </div>
        </TabsContent>
      </Tabs>

      <Dialog
        open={inProgress}
        onClose={() => setInProgress(false)}
        title="A workout is in progress"
        size="sm"
        description={workout ? `“${workout.session.routineName}” isn’t finished yet. Resume it, or finish or discard it before starting another.` : undefined}
        footer={
          <>
            <Button variant="outline" onClick={() => setInProgress(false)}>
              Not now
            </Button>
            <Button leftIcon={<Play />} onClick={() => navigate(ROUTES.workoutSession)} data-autofocus>
              Resume workout
            </Button>
          </>
        }
      />

      <Dialog
        open={confirmDelete !== null}
        onClose={() => !deleting && setConfirmDelete(null)}
        title="Delete this routine?"
        alert
        size="sm"
        description={confirmDelete ? `“${confirmDelete.name}” will be deleted. Workouts you already did with it stay in your history.` : undefined}
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirmDelete(null)} disabled={deleting} data-autofocus>
              Cancel
            </Button>
            <Button variant="destructive" leftIcon={<Trash2 />} loading={deleting} loadingText="Deleting…" onClick={() => void onConfirmDelete()}>
              Delete routine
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

export default WorkoutsView
