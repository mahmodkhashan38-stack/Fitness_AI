import { ArrowLeft, Dumbbell, Plus, Save } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useBlocker, useLocation, useNavigate } from 'react-router'
import { Alert, Button, Dialog, EmptyState, Input, Skeleton, Spinner } from '@/components/ui'
import { ROUTINE_LIMITS } from '@/constants/exercise-catalog'
import { ROUTES } from '@/constants/routes'
import AddExerciseDialog from '@/features/workouts/editor/AddExerciseDialog'
import ExerciseEditorCard from '@/features/workouts/editor/ExerciseEditorCard'
import {
  draftFromRoutine,
  draftKey,
  emptyDraft,
  moveItem,
  toRoutineInput,
  validateDraft,
  type ConventionChange,
  type DraftErrors,
  type ItemDraft,
  type RoutineDraft,
} from '@/features/workouts/routine-draft'
import { isApiError } from '@/services/api/errors'
import { createRoutine, fetchRoutine, replaceRoutine, routineConflict, toRoutineFormError } from '@/services/api/workout-routines'
import type { WorkoutRoutine } from '@/types/workout-routine'

export interface RoutineEditorProps {
  /** Absent: a new routine. */
  routineId?: string
}

type LoadState = { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'not-found' } | { status: 'ready' }

/** Navigation state set by the Workouts page after duplicating (FIT-36). */
function conventionChangesFrom(state: unknown): Record<string, ConventionChange> {
  if (typeof state !== 'object' || state === null) return {}
  const value = (state as { conventionChanges?: unknown }).conventionChanges
  return typeof value === 'object' && value !== null ? (value as Record<string, ConventionChange>) : {}
}

/**
 * The routine editor (FIT-36, with FIT-37's Add Exercise sheet and FIT-38's planned sets):
 * name, exercises (add, move, remove), sets, rest and notes, a sticky Save, a warning before
 * leaving with unsaved changes, and a choice to reload or overwrite when the routine changed
 * elsewhere (409).
 */
function RoutineEditor({ routineId }: RoutineEditorProps) {
  const navigate = useNavigate()
  const location = useLocation()
  const [load, setLoad] = useState<LoadState>(routineId ? { status: 'loading' } : { status: 'ready' })
  const [attempt, setAttempt] = useState(0)
  const [draft, setDraft] = useState<RoutineDraft>(emptyDraft)
  const [saved, setSaved] = useState<{ key: string; revision: number }>(() => ({ key: draftKey(emptyDraft()), revision: 0 }))
  const [errors, setErrors] = useState<DraftErrors>({})
  const [submitted, setSubmitted] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [conflict, setConflict] = useState<WorkoutRoutine | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [addKey, setAddKey] = useState(0)
  const [status, setStatus] = useState('')
  const [conventions] = useState(() => conventionChangesFrom(location.state))
  const leaving = useRef(false)

  useEffect(() => {
    if (!routineId) return
    const controller = new AbortController()
    fetchRoutine(routineId, { signal: controller.signal }).then(
      (routine) => {
        const loaded = draftFromRoutine(routine)
        setDraft(loaded)
        setSaved({ key: draftKey(loaded), revision: routine.revision })
        setLoad({ status: 'ready' })
      },
      (error: unknown) => {
        if (controller.signal.aborted) return
        setLoad(isApiError(error) && error.kind === 'http' && error.status === 404 ? { status: 'not-found' } : { status: 'error', error })
      },
    )
    return () => controller.abort()
  }, [routineId, attempt])

  const dirty = load.status === 'ready' && draftKey(draft) !== saved.key

  // Warn before leaving with unsaved changes: in-app navigation (useBlocker) and closing the tab.
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && !leaving.current && currentLocation.pathname !== nextLocation.pathname)
  useEffect(() => {
    if (!dirty) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirty])

  const update = useCallback(
    (next: RoutineDraft) => {
      setDraft(next)
      if (submitted) setErrors(validateDraft(next))
    },
    [submitted],
  )

  const focusFirstError = (found: DraftErrors) => {
    requestAnimationFrame(() => {
      const first = Object.keys(found)
        .map((key) => document.querySelector<HTMLElement>(`[data-field="${CSS.escape(key)}"]`))
        .find(Boolean)
      ;(first ?? document.getElementById('routine-errors'))?.focus()
    })
  }

  const finish = (routine: WorkoutRoutine) => {
    leaving.current = true
    navigate(ROUTES.workouts, { state: { flash: `Saved “${routine.name}”.` } })
  }

  const save = async (revision: number) => {
    setSaving(true)
    setMessage(null)
    try {
      const input = toRoutineInput(draft)
      const routine = routineId ? await replaceRoutine(routineId, revision, input) : await createRoutine(input)
      finish(routine)
    } catch (error) {
      const current = routineConflict(error)
      if (current) {
        setConflict(current)
        return
      }
      const mapped = toRoutineFormError(error)
      if (mapped) {
        setErrors(mapped.fields)
        setMessage(mapped.message ?? (Object.keys(mapped.fields).length ? 'Check the highlighted fields and try again.' : null))
        focusFirstError(mapped.fields)
      }
    } finally {
      setSaving(false)
    }
  }

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (saving) return
    setSubmitted(true)
    const found = validateDraft(draft)
    setErrors(found)
    if (Object.keys(found).length > 0) {
      setMessage('Check the highlighted fields and try again.')
      focusFirstError(found)
      return
    }
    void save(saved.revision)
  }

  const onAdd = (items: ItemDraft[]) => {
    update({ ...draft, exercises: [...draft.exercises, ...items] })
    setAddOpen(false)
    setStatus(`Added ${items.length} ${items.length === 1 ? 'exercise' : 'exercises'}.`)
  }

  const reloadLatest = () => {
    if (!conflict) return
    const latest = draftFromRoutine(conflict)
    setDraft(latest)
    setSaved({ key: draftKey(latest), revision: conflict.revision })
    setErrors({})
    setSubmitted(false)
    setMessage(null)
    setConflict(null)
    setStatus('Loaded the latest version.')
  }

  const overwrite = () => {
    if (!conflict) return
    const revision = conflict.revision
    setConflict(null)
    setSaved((current) => ({ ...current, revision }))
    void save(revision)
  }

  const title = routineId ? 'Edit routine' : 'New routine'
  const remaining = ROUTINE_LIMITS.exercisesPerWorkout - draft.exercises.length
  const exerciseErrors = (index: number) => Object.fromEntries(Object.entries(errors).filter(([key]) => key.startsWith(`exercises.${index}.`)))

  const header = (
    <header className="flex flex-col gap-3">
      <Button variant="ghost" size="sm" leftIcon={<ArrowLeft />} className="-ml-2 self-start" onClick={() => navigate(ROUTES.workouts)}>
        Workouts
      </Button>
      <h1 id="page-title" className="text-h1 text-foreground">
        {title}
      </h1>
    </header>
  )

  if (load.status !== 'ready') {
    return (
      <section className="flex flex-col gap-6" aria-labelledby="page-title">
        {header}
        {load.status === 'loading' && (
          <div className="flex flex-col gap-4">
            <p role="status" className="flex items-center gap-2 text-body-sm text-foreground-muted">
              <Spinner size="sm" label={null} /> Loading routine…
            </p>
            <Skeleton shape="rect" className="h-11 w-full" />
            <Skeleton shape="rect" className="h-48 w-full" />
          </div>
        )}
        {load.status === 'not-found' && (
          <EmptyState icon={<Dumbbell />} title="Routine not found" description="It may have been deleted on another device." headingLevel="h2" action={<Button onClick={() => navigate(ROUTES.workouts)}>Back to workouts</Button>} />
        )}
        {load.status === 'error' && (
          <Alert
            variant="danger"
            title="Couldn’t load the routine"
            action={
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setLoad({ status: 'loading' })
                  setAttempt((value) => value + 1)
                }}
              >
                Try again
              </Button>
            }
          >
            {toRoutineFormError(load.error)?.message ?? 'Something went wrong. Please try again.'}
          </Alert>
        )}
      </section>
    )
  }

  return (
    <section className="flex flex-col gap-6" aria-labelledby="page-title">
      {header}
      <p role="status" className="sr-only">
        {status}
      </p>
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-6" aria-labelledby="page-title">
        {message && (
          <div id="routine-errors" tabIndex={-1} className="outline-none">
            <Alert variant="danger" live>
              {message}
            </Alert>
          </div>
        )}
        <Input
          label="Routine name"
          required
          maxLength={ROUTINE_LIMITS.nameMaxLength}
          value={draft.name}
          onChange={(event) => update({ ...draft, name: event.target.value })}
          error={errors.name}
          placeholder="e.g. Push Day"
          autoComplete="off"
          data-field="name"
          containerClassName="max-w-xl"
        />

        <section aria-labelledby="exercises-heading" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="exercises-heading" tabIndex={-1} className="text-h3 text-foreground outline-none">
              Exercises <span className="text-body-sm font-normal text-foreground-muted">({draft.exercises.length})</span>
            </h2>
            {draft.exercises.length > 0 && (
              <Button
                variant="outline"
                leftIcon={<Plus />}
                disabled={remaining <= 0}
                onClick={() => {
                  setAddKey((value) => value + 1)
                  setAddOpen(true)
                }}
              >
                Add exercises
              </Button>
            )}
          </div>
          {errors.exercises && (
            <p className="text-body-sm text-danger" data-field="exercises" tabIndex={-1}>
              {errors.exercises}
            </p>
          )}
          {draft.exercises.length === 0 ? (
            <div className="rounded-card border border-dashed border-border-strong bg-surface">
              <EmptyState
                icon={<Dumbbell />}
                title="No exercises yet"
                description="Add exercises from the library or create your own."
                headingLevel="h3"
                action={
                  <Button
                    leftIcon={<Plus />}
                    onClick={() => {
                      setAddKey((value) => value + 1)
                      setAddOpen(true)
                    }}
                  >
                    Add exercises
                  </Button>
                }
              />
            </div>
          ) : (
            <ol className="flex flex-col gap-4">
              {draft.exercises.map((item, index) => (
                <li key={item.itemId}>
                  <ExerciseEditorCard
                    item={item}
                    index={index}
                    count={draft.exercises.length}
                    errors={exerciseErrors(index)}
                    convention={conventions[item.itemId]}
                    onChange={(next) => update({ ...draft, exercises: draft.exercises.map((entry, other) => (other === index ? next : entry)) })}
                    onMove={(step) => {
                      update({ ...draft, exercises: moveItem(draft.exercises, index, step) })
                      setStatus(`Moved ${item.name} to position ${index + step + 1}.`)
                      // Keep focus on the moved exercise's button (or its other move button at the ends).
                      requestAnimationFrame(() => {
                        const card = document.querySelector(`[data-item="${CSS.escape(item.itemId)}"]`)
                        const button = card?.querySelector<HTMLButtonElement>(`[data-move="${step < 0 ? 'up' : 'down'}"]:not(:disabled)`) ?? card?.querySelector<HTMLButtonElement>('[data-move]:not(:disabled)')
                        button?.focus()
                      })
                    }}
                    onRemove={() => {
                      update({ ...draft, exercises: draft.exercises.filter((_, other) => other !== index) })
                      setStatus(`Removed ${item.name}.`)
                      requestAnimationFrame(() => document.getElementById('exercises-heading')?.focus())
                    }}
                  />
                </li>
              ))}
            </ol>
          )}
        </section>

        <div className="sticky bottom-[calc(var(--spacing-bottom-nav)+env(safe-area-inset-bottom))] z-20 -mx-4 flex flex-col-reverse gap-2 border-t border-border bg-surface/95 px-4 py-3 backdrop-blur-sm sm:mx-0 sm:flex-row sm:justify-end sm:rounded-card sm:border md:bottom-4">
          <Button variant="outline" onClick={() => navigate(ROUTES.workouts)} className="w-full sm:w-auto">
            Cancel
          </Button>
          <Button type="submit" leftIcon={<Save />} loading={saving} loadingText="Saving…" className="w-full sm:w-auto">
            {routineId ? 'Save changes' : 'Save routine'}
          </Button>
        </div>
      </form>

      <AddExerciseDialog key={addKey} open={addOpen} onClose={() => setAddOpen(false)} onAdd={onAdd} remaining={remaining} />

      <Dialog
        open={blocker.state === 'blocked'}
        onClose={() => blocker.reset?.()}
        title="Leave without saving?"
        description="Your changes to this routine will be lost."
        alert
        size="sm"
        footer={
          <>
            <Button variant="outline" onClick={() => blocker.reset?.()} data-autofocus>
              Keep editing
            </Button>
            <Button variant="destructive" onClick={() => blocker.proceed?.()}>
              Discard changes
            </Button>
          </>
        }
      />

      <Dialog
        open={conflict !== null}
        onClose={() => setConflict(null)}
        title="This routine changed elsewhere"
        description="It was saved on another device or tab after you opened it. Load the latest version (your changes here are discarded), or save your version over it."
        alert
        size="sm"
        footer={
          <>
            <Button variant="outline" onClick={reloadLatest} data-autofocus>
              Load latest version
            </Button>
            <Button variant="destructive" onClick={overwrite}>
              Overwrite with mine
            </Button>
          </>
        }
      />
    </section>
  )
}

export default RoutineEditor
