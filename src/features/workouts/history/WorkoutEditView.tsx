import { ArrowDown, ArrowLeft, ArrowUp, Clock, MoreVertical, Plus, Save, Trash2, Undo2 } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useBlocker, useNavigate, useParams } from 'react-router'
import { Alert, Badge, Button, Card, Dialog, EmptyState, IconButton, Menu, Select, Skeleton, Textarea } from '@/components/ui'
import { ROUTINE_LIMITS } from '@/constants/exercise-catalog'
import { loggingConvention } from '@/constants/muscles'
import AddExerciseDialog from '@/features/workouts/editor/AddExerciseDialog'
import { addRecordedExercises, addRecordedSet, finishedEditErrors, recordSet, setErrors, type FinishedEditErrors } from '@/features/workouts/history/finished-edit'
import { historyDetailPath } from '@/features/workouts/history/history-paths'
import { canAddSet, correctSetTimes, editSetValues, exercisesFromDrafts, moveExercise, remainingExerciseSlots, removeExercise, removeSet, sameContent, setNotes, setSetType, toAutosave } from '@/features/workouts/session/session-state'
import { setTimesProblem, timeOfDayIn } from '@/features/workouts/session/set-times'
import SetTimesDialog from '@/features/workouts/session/SetTimesDialog'
import { StepperField } from '@/features/workouts/session/SetRow'
import { formatDuration, setElapsedMs } from '@/features/workouts/session/timers'
import { formatDateTimeIn, formatTarget, parseReps, parseWeight, repsFieldLabel, REPS_ERROR, weightFieldLabel, WEIGHT_ERROR } from '@/features/workouts/session/workout-format'
import { useOnlineStatus } from '@/hooks/useOnlineStatus'
import { apiErrorCode } from '@/services/api/auth'
import { isApiError } from '@/services/api/errors'
import { editFinishedSession, fetchSession, sessionConflict } from '@/services/api/workout-sessions'
import type { SessionExercise, SessionSet, WorkoutSession } from '@/types/workout-session'
import { cn } from '@/utils/cn'

type LoadState = { status: 'loading' } | { status: 'missing' } | { status: 'error' } | { status: 'ready' }
type Confirm = { kind: 'set'; e: number; s: number } | { kind: 'exercise'; e: number } | null

const SET_TYPE_OPTIONS = [
  { value: 'normal', label: 'Working set' },
  { value: 'warmup', label: 'Warm-up' },
] as const
const toText = (value: number | undefined) => (value === undefined ? '' : String(value))
const isDone = (set: SessionSet) => set.endedAt !== undefined

/** One set of a finished workout being edited: planned target, actual values, type and times. */
function EditSetRow({
  exercise,
  set,
  index,
  timeZone,
  errors,
  onValues,
  onTextError,
  onType,
  onTime,
  onRecord,
  onRemove,
}: {
  exercise: SessionExercise
  set: SessionSet
  index: number
  timeZone: string
  errors: [string, string][]
  onValues: (values: { weightKg?: number | null; reps?: number | null }) => void
  onTextError: (field: 'weight' | 'reps', invalid: boolean) => void
  onType: (type: 'normal' | 'warmup') => void
  onTime: () => void
  onRecord: () => void
  onRemove: () => void
}) {
  const labelId = useId()
  const [weightText, setWeightText] = useState(() => toText(set.weightKg))
  const [repsText, setRepsText] = useState(() => toText(set.reps))
  const [seen, setSeen] = useState({ weightKg: set.weightKg, reps: set.reps })
  if (seen.weightKg !== set.weightKg || seen.reps !== set.reps) {
    setSeen({ weightKg: set.weightKg, reps: set.reps })
    if (parseWeight(weightText) !== set.weightKg) setWeightText(toText(set.weightKg))
    if (parseReps(repsText) !== set.reps) setRepsText(toText(set.reps))
  }
  const weightInvalid = parseWeight(weightText) === null
  const repsValue = parseReps(repsText)
  const done = isDone(set)
  const target = formatTarget(set.planned)
  const elapsed = done ? setElapsedMs(set, Date.parse(set.endedAt!)) : null
  const serverMessage = errors.map(([, message]) => message)
  // A recorded set always has reps: an empty field is an error (the copy keeps the last valid value).
  const repsError = repsValue === null ? REPS_ERROR : done && repsValue === undefined ? 'Enter the reps you did.' : (errors.find(([path]) => path.endsWith('.reps'))?.[1] ?? undefined)

  const commitWeight = (text: string) => {
    setWeightText(text)
    const value = parseWeight(text)
    onTextError('weight', value === null)
    if (value !== null) onValues({ weightKg: value ?? null })
  }
  const commitReps = (text: string) => {
    setRepsText(text)
    const value = parseReps(text)
    onTextError('reps', value === null || (isDone(set) && value === undefined))
    if (value !== null) onValues({ reps: value ?? null })
  }

  return (
    <li aria-labelledby={labelId} className={cn('flex flex-col gap-3 rounded-control border p-3', errors.length ? 'border-danger' : 'border-border', done ? 'bg-surface' : 'bg-surface-elevated')} data-set={set.setId}>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex min-w-0 flex-1 flex-col">
          <span id={labelId} className="text-label text-foreground">
            Set {index + 1}
            {set.type === 'warmup' && <span className="text-foreground-muted"> · Warm-up</span>}
            {!done && <span className="text-foreground-muted"> · not done</span>}
          </span>
          {/* The routine's plan, kept apart from what was done. */}
          {target && <span className="text-body-sm text-foreground-muted">{target}</span>}
        </div>
        {set.corrected && <Badge variant="info">Corrected</Badge>}
        <IconButton label={`Remove set ${index + 1}`} icon={<Trash2 />} variant="ghost" onClick={onRemove} />
      </div>

      {done ? (
        <>
          <div className="grid gap-3 sm:grid-cols-[minmax(9rem,12rem)_1fr_1fr]">
            <Select label="Type" options={SET_TYPE_OPTIONS} value={set.type} onChange={(event) => onType(event.target.value as 'normal' | 'warmup')} data-field={`set.${set.setId}.type`} />
            <StepperField
              label={weightFieldLabel(exercise.loading, exercise.loadType)}
              value={weightText}
              inputMode="decimal"
              step={2.5}
              min={0}
              max={1000}
              error={weightInvalid ? WEIGHT_ERROR : undefined}
              onText={commitWeight}
              onStep={(next) => commitWeight(String(next))}
              field={`set.${set.setId}.weightKg`}
            />
            <StepperField
              label={repsFieldLabel(exercise.loading)}
              value={repsText}
              inputMode="numeric"
              step={1}
              min={0}
              max={100}
              error={repsError}
              onText={commitReps}
              onStep={(next) => commitReps(String(next))}
              field={`set.${set.setId}.reps`}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-body-sm text-foreground-muted tabular-nums">
              <Clock className="mr-1 inline size-4 align-[-3px]" aria-hidden="true" />
              {set.startedAt ? (
                <>
                  {timeOfDayIn(set.startedAt, timeZone)}–{timeOfDayIn(set.endedAt!, timeZone)} · {formatDuration(elapsed ?? 0)}
                </>
              ) : (
                <>Untimed · logged {timeOfDayIn(set.endedAt!, timeZone)}</>
              )}
            </p>
            <Button variant="outline" size="sm" leftIcon={<Clock />} onClick={onTime}>
              Correct time <span className="sr-only">of set {index + 1}</span>
            </Button>
          </div>
        </>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-body-sm text-foreground-muted">This set wasn’t done. Record it if you did it, or remove it.</p>
          <Button variant="outline" size="sm" leftIcon={<Plus />} onClick={onRecord}>
            Record set <span className="sr-only">{index + 1}</span>
          </Button>
        </div>
      )}
      {serverMessage.length > 0 && !repsError && (
        <p className="text-body-sm text-danger" role="alert">
          {serverMessage.join(' ')}
        </p>
      )}
    </li>
  )
}

/**
 * Editing a finished workout (FIT-52): weight, reps, set type and times of recorded sets; sets and
 * exercises added or removed; exercise notes. The server keeps the workout's start, finish and
 * routine, and recalculates its totals, records and statistics. Online only, with a warning before
 * leaving with unsaved changes and a choice when the workout changed elsewhere (409).
 */
function WorkoutEditView() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const online = useOnlineStatus()
  const [load, setLoad] = useState<LoadState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [original, setOriginal] = useState<WorkoutSession | null>(null)
  const [draft, setDraft] = useState<WorkoutSession | null>(null)
  const [errors, setErrorsState] = useState<FinishedEditErrors>({})
  const [textErrors, setTextErrors] = useState<Set<string>>(() => new Set())
  const [message, setMessage] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [conflict, setConflict] = useState<WorkoutSession | null>(null)
  const [confirm, setConfirm] = useState<Confirm>(null)
  const [timing, setTiming] = useState<{ e: number; s: number } | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [addKey, setAddKey] = useState(0)
  const [status, setStatus] = useState('')
  const leaving = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    fetchSession(id, { signal: controller.signal }).then(
      ({ session }) => {
        if (session.status !== 'completed') {
          setLoad({ status: 'missing' })
          return
        }
        setOriginal(session)
        setDraft(session)
        setLoad({ status: 'ready' })
      },
      (error: unknown) => {
        if (controller.signal.aborted) return
        setLoad({ status: apiErrorCode(error) === 'SESSION_NOT_FOUND' ? 'missing' : 'error' })
      },
    )
    return () => controller.abort()
  }, [id, attempt])

  const dirty = original !== null && draft !== null && !sameContent(original, draft)

  // Warn before leaving with unsaved changes: in-app navigation and closing the tab.
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && !leaving.current && currentLocation.pathname !== nextLocation.pathname)
  useEffect(() => {
    if (!dirty) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirty])

  const change = useCallback((update: (session: WorkoutSession) => WorkoutSession) => {
    setDraft((current) => (current ? update(current) : current))
    setErrorsState({})
    setMessage(null)
  }, [])

  const backToDetails = () => navigate(historyDetailPath(id))

  const save = async (revision: number) => {
    if (!draft) return
    setSaving(true)
    setMessage(null)
    try {
      // Only the exercises and sets: a finished workout has no rest countdown, and its start and finish never change.
      await editFinishedSession(id, { revision, exercises: toAutosave(draft).exercises })
      leaving.current = true
      navigate(historyDetailPath(id), { replace: true, state: { flash: 'Workout updated. Totals, records and statistics were recalculated.' } })
    } catch (error) {
      const current = sessionConflict(error)
      if (current && current.code === 'SESSION_REVISION_CONFLICT') {
        setConflict(current.current)
        return
      }
      const code = apiErrorCode(error)
      if (code === 'SESSION_NOT_FOUND') {
        setLoad({ status: 'missing' })
        return
      }
      const body = isApiError(error) ? (error.body as { error?: { fields?: Record<string, string> } } | undefined) : undefined
      const fields = body?.error?.fields
      if (code === 'VALIDATION_FAILED' && fields && Object.keys(fields).length > 0) {
        setErrorsState(fields)
        setMessage('Some changes can’t be saved. Check the highlighted sets.')
      } else {
        setMessage(isApiError(error) && error.kind === 'network' ? 'Couldn’t reach the server. Your changes are still here: try again when you’re online.' : 'Couldn’t save your changes. They are still here: try again.')
      }
      requestAnimationFrame(() => document.getElementById('edit-errors')?.focus())
    } finally {
      setSaving(false)
    }
  }

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (!draft || !original || saving) return
    if (!online) {
      setMessage('You’re offline. A finished workout can be changed only online.')
      return
    }
    const found = finishedEditErrors(draft)
    setErrorsState(found)
    if (Object.keys(found).length > 0 || textErrors.size > 0) {
      setMessage('Check the highlighted sets and try again.')
      requestAnimationFrame(() => document.getElementById('edit-errors')?.focus())
      return
    }
    if (!dirty) {
      leaving.current = true
      backToDetails()
      return
    }
    void save(original.revision)
  }

  const reloadLatest = () => {
    if (!conflict) return
    setOriginal(conflict)
    setDraft(conflict)
    setErrorsState({})
    setMessage(null)
    setConflict(null)
    setStatus('Loaded the latest version.')
  }
  const overwrite = () => {
    if (!conflict) return
    const revision = conflict.revision
    setOriginal(conflict)
    setConflict(null)
    void save(revision)
  }

  const header = (
    <header className="flex flex-col gap-2">
      <Button variant="ghost" size="sm" leftIcon={<ArrowLeft />} className="-ml-2 self-start" onClick={backToDetails}>
        Workout
      </Button>
      <h1 id="page-title" className="text-h2 text-foreground">
        Edit workout
      </h1>
      {draft && (
        <p className="text-body-sm text-foreground-muted">
          {draft.routineName} · <time dateTime={draft.startedAt}>{formatDateTimeIn(draft.startedAt, draft.timeZone)}</time>
        </p>
      )}
    </header>
  )

  if (load.status !== 'ready' || !draft || !original) {
    return (
      <section className="flex flex-col gap-4" aria-labelledby="page-title" aria-busy={load.status === 'loading'}>
        {header}
        {load.status === 'loading' && (
          <>
            <Skeleton className="h-32 w-full rounded-card" />
            <Skeleton className="h-48 w-full rounded-card" />
          </>
        )}
        {load.status === 'missing' && <EmptyState icon={<Clock />} title="Workout not found" description="It may have been deleted, or it isn’t finished yet." headingLevel="h2" />}
        {load.status === 'error' && (
          <Alert
            variant="danger"
            title="Couldn’t load the workout"
            action={
              <Button size="sm" variant="outline" onClick={() => (setLoad({ status: 'loading' }), setAttempt((value) => value + 1))}>
                Retry
              </Button>
            }
          >
            {online ? 'Check your connection and try again.' : 'You’re offline. A finished workout can be changed only online.'}
          </Alert>
        )}
      </section>
    )
  }

  const finishedAt = Date.parse(draft.finishedAt!)
  const bounds = { from: Date.parse(draft.startedAt), to: finishedAt }
  const timingSet = timing ? (draft.exercises[timing.e]?.sets[timing.s] ?? null) : null
  const remaining = remainingExerciseSlots(draft)
  const setTextError = (setId: string, field: 'weight' | 'reps', invalid: boolean) =>
    setTextErrors((current) => {
      const key = `${setId}.${field}`
      if (invalid === current.has(key)) return current
      const next = new Set(current)
      if (invalid) next.add(key)
      else next.delete(key)
      return next
    })

  const confirmRemove = () => {
    if (!confirm) return
    if (confirm.kind === 'set') {
      const removedId = draft.exercises[confirm.e]?.sets[confirm.s]?.setId
      change((session) => removeSet(session, confirm.e, confirm.s))
      if (removedId) setTextErrors((current) => new Set([...current].filter((key) => !key.startsWith(`${removedId}.`))))
      setStatus(`Removed set ${confirm.s + 1}.`)
    } else {
      const name = draft.exercises[confirm.e]?.name ?? 'the exercise'
      change((session) => removeExercise(session, confirm.e))
      setStatus(`Removed ${name}.`)
      requestAnimationFrame(() => document.getElementById('edit-exercises')?.focus())
    }
    setConfirm(null)
  }

  return (
    <section className="flex flex-col gap-5" aria-labelledby="page-title">
      {header}
      <p role="status" className="sr-only">
        {status}
      </p>
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5" aria-labelledby="page-title">
        {!online && (
          <Alert variant="warning" title="You’re offline">
            A finished workout can be changed only online. Your edits stay here until you save.
          </Alert>
        )}
        {message && (
          <div id="edit-errors" tabIndex={-1} className="outline-none">
            <Alert variant="danger" live>
              {message}
            </Alert>
          </div>
        )}
        <p className="text-body-sm text-foreground-muted">Changed sets are marked as corrected. The workout’s start and finish stay as they were.</p>

        <section aria-labelledby="edit-exercises" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="edit-exercises" tabIndex={-1} className="text-h3 text-foreground outline-none">
              Exercises <span className="text-body-sm font-normal text-foreground-muted">({draft.exercises.length})</span>
            </h2>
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
          </div>
          {draft.exercises.length === 0 && <p className="text-body-sm text-foreground-muted">No exercises. Add the ones you did, or cancel.</p>}
          <ol className="flex flex-col gap-4">
            {draft.exercises.map((exercise, e) => (
              <li key={exercise.itemId}>
                <Card as="article" padding="sm" className="flex flex-col gap-3" aria-labelledby={`edit-exercise-${exercise.itemId}`} data-item={exercise.itemId}>
                  <div className="flex items-start gap-2">
                    <div className="flex min-w-0 flex-1 flex-col">
                      <h3 id={`edit-exercise-${exercise.itemId}`} className="text-h4 break-words text-foreground">
                        {exercise.name}
                      </h3>
                      <p className="text-caption text-foreground-muted">{loggingConvention(exercise.loading, exercise.loadType)}</p>
                    </div>
                    <Menu
                      label={`Actions for ${exercise.name}`}
                      icon={<MoreVertical />}
                      items={[
                        { id: 'up', label: 'Move up', icon: <ArrowUp />, disabled: e === 0, onSelect: () => change((session) => moveExercise(session, e, -1)) },
                        { id: 'down', label: 'Move down', icon: <ArrowDown />, disabled: e === draft.exercises.length - 1, onSelect: () => change((session) => moveExercise(session, e, 1)) },
                        {
                          id: 'remove',
                          label: 'Remove exercise',
                          icon: <Trash2 />,
                          destructive: true,
                          onSelect: () => (exercise.sets.some(isDone) ? setConfirm({ kind: 'exercise', e }) : change((session) => removeExercise(session, e))),
                        },
                      ]}
                    />
                  </div>
                  {exercise.sets.length === 0 ? (
                    <p className="text-body-sm text-foreground-muted">No sets.</p>
                  ) : (
                    <ol className="flex flex-col gap-2" aria-label={`Sets of ${exercise.name}`}>
                      {exercise.sets.map((set, s) => (
                        <EditSetRow
                          key={set.setId}
                          exercise={exercise}
                          set={set}
                          index={s}
                          timeZone={draft.timeZone}
                          errors={setErrors(errors, e, s)}
                          onValues={(values) => change((session) => editSetValues(session, e, s, values))}
                          onTextError={(field, invalid) => setTextError(set.setId, field, invalid)}
                          onType={(type) => change((session) => setSetType(session, e, s, type))}
                          onTime={() => setTiming({ e, s })}
                          onRecord={() => change((session) => recordSet(session, e, s))}
                          onRemove={() => (isDone(set) ? setConfirm({ kind: 'set', e, s }) : change((session) => removeSet(session, e, s)))}
                        />
                      ))}
                    </ol>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" size="sm" leftIcon={<Plus />} disabled={!canAddSet(draft, e)} onClick={() => change((session) => addRecordedSet(session, e))}>
                      Add set <span className="sr-only">to {exercise.name}</span>
                    </Button>
                  </div>
                  <Textarea label="Notes" value={exercise.notes ?? ''} maxLength={ROUTINE_LIMITS.notesMaxLength} rows={2} onChange={(event) => change((session) => setNotes(session, e, event.target.value))} />
                </Card>
              </li>
            ))}
          </ol>
        </section>

        <div className="sticky bottom-[calc(var(--spacing-bottom-nav)+env(safe-area-inset-bottom))] z-20 -mx-4 flex flex-col-reverse gap-2 border-t border-border bg-surface/95 px-4 py-3 backdrop-blur-sm sm:mx-0 sm:flex-row sm:items-center sm:justify-end sm:rounded-card sm:border md:bottom-4">
          {dirty && (
            <Button
              variant="ghost"
              leftIcon={<Undo2 />}
              onClick={() => {
                setDraft(original)
                setErrorsState({})
                setTextErrors(new Set())
                setMessage(null)
                setStatus('Changes undone.')
              }}
              className="w-full sm:mr-auto sm:w-auto"
            >
              Undo changes
            </Button>
          )}
          <Button variant="outline" onClick={backToDetails} className="w-full sm:w-auto">
            Cancel
          </Button>
          <Button type="submit" leftIcon={<Save />} loading={saving} loadingText="Saving…" disabled={!online} className="w-full sm:w-auto">
            Save changes
          </Button>
        </div>
      </form>

      <AddExerciseDialog
        key={addKey}
        open={addOpen}
        onClose={() => setAddOpen(false)}
        remaining={remaining}
        onAdd={(items) => {
          change((session) => addRecordedExercises(session, exercisesFromDrafts(items)))
          setAddOpen(false)
          setStatus(`Added ${items.length} ${items.length === 1 ? 'exercise' : 'exercises'}. Enter the reps you did.`)
        }}
      />

      <SetTimesDialog
        set={timingSet}
        setLabel={timing ? `set ${timing.s + 1} of ${draft.exercises[timing.e]?.name ?? ''}` : ''}
        timeZone={draft.timeZone}
        window={bounds}
        check={(start, end) => (timing ? setTimesProblem(draft, timing.e, timing.s, start, end, bounds) : null)}
        onClose={() => setTiming(null)}
        onSave={(times) => {
          if (timing) change((session) => correctSetTimes(session, timing.e, timing.s, times))
          setStatus('Corrected the set’s time.')
          setTiming(null)
        }}
      />

      <Dialog
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        title={confirm?.kind === 'exercise' ? `Remove ${draft.exercises[confirm.e]?.name ?? 'this exercise'}?` : `Remove set ${(confirm?.kind === 'set' ? confirm.s : 0) + 1}?`}
        description={
          confirm?.kind === 'exercise'
            ? 'Its recorded sets are removed from this workout when you save. Records and statistics are recalculated.'
            : 'The recorded set is removed from this workout when you save. Records and statistics are recalculated.'
        }
        alert
        size="sm"
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirm(null)} data-autofocus>
              Keep it
            </Button>
            <Button variant="destructive" leftIcon={<Trash2 />} onClick={confirmRemove}>
              Remove
            </Button>
          </>
        }
      />

      <Dialog
        open={blocker.state === 'blocked'}
        onClose={() => blocker.reset?.()}
        title="Leave without saving?"
        description="Your changes to this workout will be lost."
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
        title="This workout changed elsewhere"
        description="It was changed on another device or tab after you opened it. Load the latest version (your changes here are discarded), or save your version over it."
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

export default WorkoutEditView
