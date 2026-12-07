import { ArrowLeft, ChevronLeft, ChevronRight, CircleCheck, CloudOff, Dumbbell, Flag, ListOrdered, Loader2, MoreVertical, NotebookPen, Play, Plus, Square, Trash2, TriangleAlert } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { Alert, Badge, Button, Card, Dialog, EmptyState, Input, Menu, Spinner, Textarea } from '@/components/ui'
import { ROUTES } from '@/constants/routes'
import { loggingConvention } from '@/constants/muscles'
import AddExerciseDialog from '@/features/workouts/editor/AddExerciseDialog'
import { useActiveWorkout } from '@/features/workouts/session/active-workout-context'
import { unlockAudio } from '@/features/workouts/session/alerts'
import ExerciseListDialog from '@/features/workouts/session/ExerciseListDialog'
import RestTimerPanel from '@/features/workouts/session/RestTimerPanel'
import { setTimesProblem } from '@/features/workouts/session/set-times'
import SetTimesDialog from '@/features/workouts/session/SetTimesDialog'
import {
  addExercises,
  addSet,
  canAddSet,
  cancelSet,
  changeRest,
  correctSetTimes,
  editSetValues,
  exerciseSummary,
  exercisesFromDrafts,
  finishSet,
  finishTime,
  logSet,
  moveExercise,
  nextSetIndex,
  prepareFinish,
  remainingExerciseSlots,
  removeExercise,
  removeSet,
  replaceExercise,
  runningSet,
  setNotes,
  setSetType,
  startSet,
  suggestedValues,
} from '@/features/workouts/session/session-state'
import type { StoredWorkout } from '@/features/workouts/session/session-store'
import SetRow from '@/features/workouts/session/SetRow'
import { describeDuration, formatDuration, restView, workoutElapsedMs } from '@/features/workouts/session/timers'
import { useServerNow } from '@/features/workouts/session/useServerNow'
import { formatDate, formatKg, formatSetResult, parseReps, parseWeight, REPS_ERROR, WEIGHT_ERROR } from '@/features/workouts/session/workout-format'
import WorkoutSummary, { ExerciseStats, RecordBadges } from '@/features/workouts/session/WorkoutSummary'
import type { SyncStatus } from '@/features/workouts/session/workout-sync'
import type { SessionExercise, WorkoutSession } from '@/types/workout-session'

const STATUS: Record<SyncStatus, { label: string; variant: 'success' | 'neutral' | 'warning' | 'danger' | 'info'; icon: ReactNode }> = {
  saved: { label: 'Saved', variant: 'success', icon: <CircleCheck /> },
  pending: { label: 'Saving…', variant: 'neutral', icon: <Loader2 className="animate-spin" /> },
  saving: { label: 'Saving…', variant: 'neutral', icon: <Loader2 className="animate-spin" /> },
  offline: { label: 'Offline · kept on this device', variant: 'warning', icon: <CloudOff /> },
  error: { label: 'Not saved', variant: 'danger', icon: <TriangleAlert /> },
  conflict: { label: 'Changed elsewhere', variant: 'danger', icon: <TriangleAlert /> },
}

function SyncBadge({ status, storageFailed }: { status: SyncStatus; storageFailed: boolean }) {
  const shown = STATUS[status]
  return (
    <span role="status" className="inline-flex" data-testid="sync-status" data-status={status}>
      <Badge variant={shown.variant} icon={shown.icon} size="md">
        {storageFailed && status !== 'saved' ? 'Not stored on this device' : shown.label}
      </Badge>
    </span>
  )
}

/** The exercise shown: the stored focus, else the first with sets to do, else the first. */
function focusIndex(workout: StoredWorkout): number {
  const exercises = workout.session.exercises
  const focused = exercises.findIndex((exercise) => exercise.itemId === workout.focus)
  if (focused >= 0) return focused
  const running = runningSet(workout.session)
  if (running) return running.exercise
  const pending = exercises.findIndex((exercise) => nextSetIndex(exercise) >= 0)
  return pending >= 0 ? pending : 0
}

function PreviousPerformance({ exercise, workout }: { exercise: SessionExercise; workout: StoredWorkout }) {
  const context = workout.context.find((entry) => entry.exerciseKey === exercise.exerciseKey)
  const previous = context?.previous
  const record = context?.records.find((entry) => entry.loadType === exercise.loadType && entry.loading === exercise.loading)
  if (!previous && !record) return <p className="text-body-sm text-foreground-muted">First time with this exercise.</p>
  return (
    <div className="flex flex-col gap-0.5 text-body-sm text-foreground-muted" data-testid="previous-performance">
      {previous && (
        <p>
          <span className="font-semibold text-foreground">Last time ({formatDate(previous.startedAt)}):</span>{' '}
          {previous.sets.length ? previous.sets.map((set) => formatSetResult(set.weightKg, set.reps, exercise.loadType)).join(', ') : 'no sets recorded'}
        </p>
      )}
      {record && (record.maxWeightKg !== null || record.maxReps !== null) && (
        <p>
          <span className="font-semibold text-foreground">Best:</span> {[record.maxWeightKg !== null && formatKg(record.maxWeightKg), record.bestE1rmKg !== null && `est. 1RM ${formatKg(record.bestE1rmKg)}`, record.maxReps !== null && `${record.maxReps} reps`].filter(Boolean).join(' · ')}
        </p>
      )}
    </div>
  )
}

/** Correcting a done set (the server marks it as corrected; its times never change). */
function CorrectSetDialog({ exercise, index, onClose, onSave }: { exercise: SessionExercise; index: number | null; onClose: () => void; onSave: (values: { weightKg: number | null; reps: number }) => void }) {
  const set = index === null ? undefined : exercise.sets[index]
  const [weight, setWeight] = useState('')
  const [reps, setReps] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [opened, setOpened] = useState<string | null>(null)
  if (set && opened !== set.setId) {
    setOpened(set.setId)
    setWeight(set.weightKg === undefined ? '' : String(set.weightKg))
    setReps(set.reps === undefined ? '' : String(set.reps))
    setSubmitted(false)
  }
  const weightValue = parseWeight(weight)
  const repsValue = parseReps(reps)
  const save = () => {
    setSubmitted(true)
    if (weightValue === null || repsValue === null || repsValue === undefined) return
    onSave({ weightKg: weightValue ?? null, reps: repsValue })
  }
  return (
    <Dialog
      open={set !== undefined}
      onClose={onClose}
      title={`Correct set ${(index ?? 0) + 1}`}
      description="Change what you recorded. The set is marked as corrected."
      size="sm"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save}>Save</Button>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-3">
        <Input label="Weight (kg)" inputMode="decimal" value={weight} onChange={(event) => setWeight(event.target.value)} error={submitted && weightValue === null ? WEIGHT_ERROR : undefined} data-autofocus />
        <Input label={exercise.loading === 'paired' ? 'Reps per arm' : exercise.loading === 'unilateral' ? 'Reps per side' : 'Reps'} inputMode="numeric" value={reps} onChange={(event) => setReps(event.target.value)} error={submitted && (repsValue === null || repsValue === undefined) ? REPS_ERROR : undefined} />
      </div>
    </Dialog>
  )
}

function WorkoutScreen({ workout }: { workout: StoredWorkout }) {
  const navigate = useNavigate()
  const { change, finish, discard, status, storageFailed, message, retry } = useActiveWorkout()
  const session = workout.session
  const now = useServerNow(workout.clockOffsetMs)
  const current = Math.min(focusIndex(workout), Math.max(0, session.exercises.length - 1))
  const exercise = session.exercises[current]
  const running = runningSet(session)
  const [listOpen, setListOpen] = useState(false)
  const [addOpen, setAddOpen] = useState<{ replace: number | null } | null>(null)
  const [addKey, setAddKey] = useState(0)
  const [confirm, setConfirm] = useState<'finish' | 'discard' | { removeExercise: number } | null>(null)
  const [correcting, setCorrecting] = useState<number | null>(null)
  const [timing, setTiming] = useState<number | null>(null)
  const [notesOpen, setNotesOpen] = useState(false)
  const [repsMissing, setRepsMissing] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  const prefilled = useRef(new Set<string>())

  const next = exercise ? nextSetIndex(exercise) : -1
  const currentSetIndex = running && running.exercise === current ? running.set : next
  const currentSet = exercise?.sets[currentSetIndex]

  // Keep the exercise on screen until the user moves on, so its summary and "Next Exercise" show after its last set.
  useEffect(() => {
    if (exercise && workout.focus !== exercise.itemId && !session.exercises.some((entry) => entry.itemId === workout.focus)) change((s) => s, { focus: exercise.itemId })
  }, [exercise, workout.focus, session.exercises, change])

  // The next set starts with the planned values, else last time's (FIT-40). Once per set: a cleared field stays cleared.
  useEffect(() => {
    if (!exercise || !currentSet || currentSet.endedAt !== undefined || prefilled.current.has(currentSet.setId)) return
    prefilled.current.add(currentSet.setId)
    if (currentSet.weightKg !== undefined || currentSet.reps !== undefined) return
    const suggestion = suggestedValues(exercise, currentSetIndex, workout.context.find((entry) => entry.exerciseKey === exercise.exerciseKey))
    if (suggestion.weightKg !== undefined || suggestion.reps !== undefined) change((s) => editSetValues(s, current, currentSetIndex, suggestion))
  }, [exercise, currentSet, currentSetIndex, current, workout.context, change])

  const focus = (index: number) => {
    const target = session.exercises[index]
    if (target) change((s) => s, { focus: target.itemId })
    setRepsMissing(false)
  }

  const act = (update: (s: WorkoutSession) => WorkoutSession, immediate = false) => change(update, { immediate })

  const onPrimary = () => {
    unlockAudio()
    if (!exercise) return
    if (running && running.exercise !== current) {
      focus(running.exercise)
      return
    }
    if (running && currentSet) {
      if (currentSet.reps === undefined) {
        setRepsMissing(true)
        requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-field="set.${CSS.escape(currentSet.setId)}.reps"]`)?.focus())
        return
      }
      const result = finishSet(session, current, currentSetIndex, { weightKg: currentSet.weightKg, reps: currentSet.reps }, Date.now() + workout.clockOffsetMs)
      if (result.ok) {
        act(() => result.session, true)
        setRepsMissing(false)
        setAnnouncement(`Set ${currentSetIndex + 1} done. Rest started.`)
      }
      return
    }
    if (currentSet) {
      const result = startSet(session, current, currentSetIndex, Date.now() + workout.clockOffsetMs)
      if (result.ok) {
        act(() => result.session, true)
        setAnnouncement(`Set ${currentSetIndex + 1} started.`)
      }
      return
    }
    if (current < session.exercises.length - 1) focus(current + 1)
    else setConfirm('finish')
  }

  const onLogWithoutTimer = () => {
    if (!exercise || !currentSet) return
    if (currentSet.reps === undefined) {
      setRepsMissing(true)
      return
    }
    const result = logSet(session, current, currentSetIndex, { weightKg: currentSet.weightKg, reps: currentSet.reps }, Date.now() + workout.clockOffsetMs)
    if (result.ok) {
      act(() => result.session, true)
      setAnnouncement(`Set ${currentSetIndex + 1} logged.`)
    }
  }

  const onFinish = () => {
    const at = Date.now() + workout.clockOffsetMs
    const prepared = prepareFinish(session, at)
    finish(prepared, finishTime(prepared, at))
    setConfirm(null)
  }

  const onDiscard = () => {
    discard()
    setConfirm(null)
    navigate(ROUTES.workouts, { replace: true, state: { flash: 'Workout discarded.' } })
  }

  const rest = session.restTimer
  const restState = restView(rest, now).state
  const showRest = rest && (restState === 'counting' || restState === 'paused' || restState === 'expired')
  const exerciseDone = exercise !== undefined && next === -1 && exercise.sets.some((set) => set.endedAt !== undefined)
  const summary = exercise && exerciseDone ? exerciseSummary(session, current) : null
  const isLast = current >= session.exercises.length - 1
  const doneSets = session.exercises.flatMap((entry) => entry.sets).filter((set) => set.endedAt !== undefined).length
  const openSets = session.exercises.flatMap((entry) => entry.sets).filter((set) => set.endedAt === undefined).length

  const primary = (() => {
    if (!exercise) return null
    if (running && running.exercise !== current) return { label: 'Go to running set', icon: <ChevronRight /> }
    if (running) return { label: 'Finish Set', icon: <Square /> }
    if (currentSet) return { label: 'Start Set', icon: <Play /> }
    if (!isLast) return { label: 'Next Exercise', icon: <ChevronRight /> }
    return { label: 'Finish Workout', icon: <Flag /> }
  })()

  const exerciseIndexToRemove = typeof confirm === 'object' && confirm !== null ? confirm.removeExercise : null

  return (
    <section className="flex flex-col gap-5 pb-4" aria-labelledby="page-title" onPointerDown={unlockAudio}>
      <header className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <Button variant="ghost" size="sm" leftIcon={<ArrowLeft />} className="-ml-2" onClick={() => navigate(ROUTES.workouts)}>
            Workouts
          </Button>
          <Menu
            label="Workout actions"
            icon={<MoreVertical />}
            items={[
              { id: 'exercises', label: 'Exercises', icon: <ListOrdered />, onSelect: () => setListOpen(true) },
              { id: 'finish', label: 'Finish workout', icon: <Flag />, onSelect: () => setConfirm('finish') },
              { id: 'discard', label: 'Discard workout', icon: <Trash2 />, destructive: true, onSelect: () => setConfirm('discard') },
            ]}
          />
        </div>
        <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
          <div className="flex min-w-0 flex-col gap-1">
            <h1 id="page-title" className="text-h2 break-words text-foreground">
              {session.routineName}
            </h1>
            <p className="text-body-sm text-foreground-muted">
              <span className="sr-only">Workout time </span>
              <span role="timer" aria-label={`Workout time ${describeDuration(workoutElapsedMs(session, now))}`} className="text-h4 font-semibold text-foreground tabular-nums" data-testid="workout-timer">
                {formatDuration(workoutElapsedMs(session, now))}
              </span>
            </p>
          </div>
          <SyncBadge status={status} storageFailed={storageFailed} />
        </div>
        {status === 'error' && (
          <Alert
            variant="danger"
            title="Some changes weren’t saved"
            action={
              <Button size="sm" variant="outline" onClick={retry}>
                Try again
              </Button>
            }
          >
            {message ?? 'The server didn’t accept the latest changes.'} They’re kept on this device.
          </Alert>
        )}
        {storageFailed && (
          <Alert variant="warning">This browser isn’t storing the workout (storage is blocked or full). Keep this page open until it’s saved.</Alert>
        )}
      </header>
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>

      {!exercise ? (
        <div className="rounded-card border border-dashed border-border-strong bg-surface">
          <EmptyState
            icon={<Dumbbell />}
            title="No exercises yet"
            description="Add exercises to start logging sets."
            headingLevel="h2"
            action={
              <Button
                leftIcon={<Plus />}
                onClick={() => {
                  setAddKey((value) => value + 1)
                  setAddOpen({ replace: null })
                }}
              >
                Add exercises
              </Button>
            }
          />
        </div>
      ) : (
        <Card as="article" padding="sm" className="flex flex-col gap-4" aria-labelledby="exercise-heading" data-exercise={exercise.itemId}>
          <div className="flex items-start gap-2">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <p className="text-caption font-semibold tracking-wide text-foreground-muted uppercase">
                Exercise {current + 1} of {session.exercises.length}
              </p>
              <h2 id="exercise-heading" className="text-h3 break-words text-foreground">
                {exercise.name}
              </h2>
              <p className="text-caption text-foreground-muted">{loggingConvention(exercise.loading, exercise.loadType)}</p>
            </div>
            <IconNav label="Previous exercise" disabled={current === 0} onClick={() => focus(current - 1)} icon={<ChevronLeft />} />
            <IconNav label="Next exercise" disabled={isLast} onClick={() => focus(current + 1)} icon={<ChevronRight />} />
          </div>
          <PreviousPerformance exercise={exercise} workout={workout} />

          <ol className="flex flex-col gap-2" aria-label={`Sets of ${exercise.name}`}>
            {exercise.sets.map((set, s) => (
              <SetRow
                key={set.setId}
                exercise={exercise}
                set={set}
                index={s}
                current={s === currentSetIndex}
                now={now}
                repsMissing={repsMissing && s === currentSetIndex}
                onValues={(values) => act((value) => editSetValues(value, current, s, values))}
                onEdit={() => setCorrecting(s)}
                onCorrectTime={() => setTiming(s)}
                onToggleType={() => act((value) => setSetType(value, current, s, set.type === 'warmup' ? 'normal' : 'warmup'))}
                onRemove={() => {
                  act((value) => removeSet(value, current, s), true)
                  setAnnouncement(`Removed set ${s + 1}.`)
                }}
              />
            ))}
          </ol>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" leftIcon={<Plus />} disabled={!canAddSet(session, current)} onClick={() => act((value) => addSet(value, current))}>
              Add set
            </Button>
            <Button variant="ghost" leftIcon={<NotebookPen />} aria-expanded={notesOpen} onClick={() => setNotesOpen((open) => !open)}>
              {exercise.notes ? 'Notes' : 'Add notes'}
            </Button>
          </div>
          {notesOpen && <Textarea label="Notes" value={exercise.notes ?? ''} maxLength={300} onChange={(event) => act((value) => setNotes(value, current, event.target.value))} rows={3} />}
          {!notesOpen && exercise.notes && <p className="text-body-sm whitespace-pre-wrap text-foreground-muted">{exercise.notes}</p>}

          {summary && (
            <section aria-labelledby="exercise-summary" className="flex flex-col gap-3 rounded-control border border-success bg-success-subtle p-3" data-testid="exercise-summary">
              <h3 id="exercise-summary" className="text-label text-foreground">
                {exercise.name} done
              </h3>
              <ExerciseStats summary={summary} />
              <RecordBadges exercise={exercise} summary={summary} context={workout.context.find((entry) => entry.exerciseKey === exercise.exerciseKey)} provisional={status !== 'saved'} />
            </section>
          )}
        </Card>
      )}

      <div className="sticky bottom-[calc(var(--spacing-bottom-nav)+env(safe-area-inset-bottom))] z-20 -mx-4 flex flex-col gap-2 border-t border-border bg-surface/95 px-4 py-3 backdrop-blur-sm sm:mx-0 sm:rounded-card sm:border md:bottom-4">
        {showRest && rest && <RestTimerPanel timer={rest} now={now} onAction={(action) => act((value) => changeRest(value, action, Date.now() + workout.clockOffsetMs))} />}
        {primary && (
          <div className="flex flex-col gap-2 sm:flex-row-reverse">
            <Button size="lg" fullWidth leftIcon={primary.icon} onClick={onPrimary} data-testid="primary-action">
              {primary.label}
            </Button>
            {currentSet && !running && (
              <Button variant="outline" size="lg" onClick={onLogWithoutTimer} className="sm:w-auto">
                Log without timer
              </Button>
            )}
            {running && running.exercise === current && currentSet && (
              <Button variant="ghost" size="lg" onClick={() => act((value) => cancelSet(value, current, currentSetIndex), true)} className="sm:w-auto">
                Cancel set
              </Button>
            )}
          </div>
        )}
        {exercise && isLast && currentSet && doneSets > 0 && (
          <Button variant="ghost" leftIcon={<Flag />} onClick={() => setConfirm('finish')}>
            Finish workout
          </Button>
        )}
      </div>

      <ExerciseListDialog
        open={listOpen}
        onClose={() => setListOpen(false)}
        exercises={session.exercises}
        current={current}
        canAdd={remainingExerciseSlots(session) > 0}
        onSelect={(index) => {
          focus(index)
          setListOpen(false)
        }}
        onMove={(index, step) => act((value) => moveExercise(value, index, step))}
        onReplace={(index) => {
          setListOpen(false)
          setAddKey((value) => value + 1)
          setAddOpen({ replace: index })
        }}
        onRemove={(index) => {
          const target = session.exercises[index]
          if (target?.sets.some((set) => set.endedAt !== undefined || set.startedAt !== undefined)) setConfirm({ removeExercise: index })
          else act((value) => removeExercise(value, index), true)
        }}
        onAdd={() => {
          setListOpen(false)
          setAddKey((value) => value + 1)
          setAddOpen({ replace: null })
        }}
      />

      <AddExerciseDialog
        key={addKey}
        open={addOpen !== null}
        onClose={() => setAddOpen(null)}
        remaining={addOpen?.replace !== null && addOpen?.replace !== undefined ? 1 : remainingExerciseSlots(session)}
        onAdd={(items) => {
          const added = exercisesFromDrafts(items)
          if (addOpen?.replace !== null && addOpen?.replace !== undefined && added[0]) {
            const index = addOpen.replace
            act((value) => replaceExercise(value, index, added[0]!), true)
            setAnnouncement(`Replaced with ${added[0].name}.`)
          } else {
            const before = session.exercises.length
            act((value) => addExercises(value, added), true)
            if (before === 0 && added[0]) change((s) => s, { focus: added[0].itemId })
            setAnnouncement(`Added ${added.length} ${added.length === 1 ? 'exercise' : 'exercises'}.`)
          }
          setAddOpen(null)
        }}
      />

      {exercise && (
        <SetTimesDialog
          set={timing === null ? null : (exercise.sets[timing] ?? null)}
          setLabel={`set ${(timing ?? 0) + 1}`}
          timeZone={session.timeZone}
          window={{ from: Date.parse(session.startedAt), to: now }}
          check={(start, end) => (timing === null ? null : setTimesProblem(session, current, timing, start, end, { from: Date.parse(session.startedAt), to: now }))}
          onClose={() => setTiming(null)}
          onSave={(times) => {
            if (timing !== null) act((value) => correctSetTimes(value, current, timing, times), true)
            setAnnouncement(`Corrected the time of set ${(timing ?? 0) + 1}.`)
            setTiming(null)
          }}
        />
      )}

      {exercise && correcting !== null && (
        <CorrectSetDialog
          exercise={exercise}
          index={correcting}
          onClose={() => setCorrecting(null)}
          onSave={(values) => {
            act((value) => editSetValues(value, current, correcting, values), true)
            setCorrecting(null)
          }}
        />
      )}

      <Dialog
        open={confirm === 'finish'}
        onClose={() => setConfirm(null)}
        title="Finish this workout?"
        alert
        size="sm"
        description={
          doneSets === 0
            ? 'No sets are recorded yet. The workout will be saved without any sets.'
            : `${doneSets} ${doneSets === 1 ? 'set is' : 'sets are'} recorded.${openSets > 0 ? ` ${openSets} ${openSets === 1 ? 'set wasn’t' : 'sets weren’t'} done and won’t be recorded.` : ''}${running ? ' The running set isn’t finished and won’t be recorded.' : ''}`
        }
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirm(null)} data-autofocus>
              Keep going
            </Button>
            <Button leftIcon={<Flag />} onClick={onFinish}>
              Finish workout
            </Button>
          </>
        }
      />
      <Dialog
        open={confirm === 'discard'}
        onClose={() => setConfirm(null)}
        title="Discard this workout?"
        alert
        size="sm"
        description="Nothing from this workout will be saved. Your routine stays as it is."
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirm(null)} data-autofocus>
              Keep workout
            </Button>
            <Button variant="destructive" leftIcon={<Trash2 />} onClick={onDiscard}>
              Discard workout
            </Button>
          </>
        }
      />
      <Dialog
        open={exerciseIndexToRemove !== null}
        onClose={() => setConfirm(null)}
        title="Remove this exercise?"
        alert
        size="sm"
        description={`${session.exercises[exerciseIndexToRemove ?? 0]?.name ?? 'This exercise'} has recorded sets. They’ll be removed from this workout.`}
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirm(null)} data-autofocus>
              Keep it
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (exerciseIndexToRemove !== null) act((value) => removeExercise(value, exerciseIndexToRemove), true)
                setConfirm(null)
              }}
            >
              Remove exercise
            </Button>
          </>
        }
      />
    </section>
  )
}

function IconNav({ label, icon, disabled, onClick }: { label: string; icon: ReactNode; disabled: boolean; onClick: () => void }) {
  return (
    <Button variant="outline" size="md" aria-label={label} disabled={disabled} onClick={onClick} className="w-11 px-0">
      {icon}
    </Button>
  )
}

/** "Changed on another device": shown wherever the workout is (also while it is finishing). */
function ConflictDialog() {
  const { conflict, resolveConflict } = useActiveWorkout()
  return (
    <Dialog
      open={conflict !== null}
      onClose={() => {}}
      closeOnBackdropClick={false}
      title="This workout changed on another device"
      alert
      size="sm"
      description="It was saved somewhere else since this device last synced. Choose which version to keep; the other one is replaced."
      footer={
        <>
          <Button variant="outline" onClick={() => resolveConflict('theirs')}>
            Use the other version
          </Button>
          <Button onClick={() => resolveConflict('mine')} data-autofocus>
            Keep this device’s version
          </Button>
        </>
      }
    />
  )
}

/** The active workout page (FIT-40, FIT-41): the workout, its finishing state, or how it ended. */
function ActiveWorkoutView() {
  return (
    <>
      <ActiveWorkoutContent />
      <ConflictDialog />
    </>
  )
}

function ActiveWorkoutContent() {
  const navigate = useNavigate()
  const { workout, ending, checking, clearEnding, status } = useActiveWorkout()

  const done = (
    <Button
      onClick={() => {
        clearEnding()
        navigate(ROUTES.workouts)
      }}
    >
      Back to workouts
    </Button>
  )

  if (ending?.kind === 'completed') {
    return (
      <section className="flex flex-col gap-6" aria-labelledby="page-title">
        <WorkoutSummary session={ending.response.session} context={ending.response.context} pending={false} />
        <div className="flex [&>*]:w-full sm:[&>*]:w-auto">{done}</div>
      </section>
    )
  }
  if (ending?.kind === 'completed-elsewhere') {
    return (
      <section className="flex flex-col gap-6" aria-labelledby="page-title">
        <Alert variant="info">This workout was finished on another device.</Alert>
        <WorkoutSummary session={ending.session} context={[]} pending={false} />
        <div className="flex [&>*]:w-full sm:[&>*]:w-auto">{done}</div>
      </section>
    )
  }
  if (ending?.kind === 'discarded-elsewhere') {
    return (
      <section className="flex flex-col gap-6" aria-labelledby="page-title">
        <h1 id="page-title" className="sr-only">
          Workout
        </h1>
        <EmptyState icon={<Trash2 />} title="Workout discarded" description="It was discarded on another device." headingLevel="h2" action={done} />
      </section>
    )
  }
  if (workout?.finishing) {
    return (
      <section className="flex flex-col gap-6" aria-labelledby="page-title">
        <WorkoutSummary session={workout.session} context={workout.context} pending finishedAt={workout.finishing.finishedAt} />
        <p role="status" className="flex items-center gap-2 text-body-sm text-foreground-muted">
          {status === 'offline' ? (
            <>
              <CloudOff className="size-4" aria-hidden="true" /> Waiting for a connection…
            </>
          ) : (
            <>
              <Spinner size="sm" label={null} /> Sending to your history…
            </>
          )}
        </p>
        <div className="flex [&>*]:w-full sm:[&>*]:w-auto">
          <Button variant="outline" onClick={() => navigate(ROUTES.workouts)}>
            Back to workouts
          </Button>
        </div>
      </section>
    )
  }
  if (!workout || workout.discarding) {
    if (checking && !workout) {
      return (
        <p role="status" className="flex items-center gap-2 text-body-sm text-foreground-muted">
          <Spinner size="sm" label={null} /> Loading workout…
        </p>
      )
    }
    return (
      <section aria-labelledby="page-title">
        <h1 id="page-title" className="sr-only">
          Workout
        </h1>
        <EmptyState
          icon={<Dumbbell />}
          title="No workout in progress"
          description="Start a workout from one of your routines."
          headingLevel="h2"
          action={<Button onClick={() => navigate(ROUTES.workouts)}>Go to routines</Button>}
        />
      </section>
    )
  }
  return <WorkoutScreen workout={workout} />
}

export default ActiveWorkoutView
