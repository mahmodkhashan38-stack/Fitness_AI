import { Check, Clock, Minus, MoreVertical, Pencil, Plus, Repeat, Timer, Trash2 } from 'lucide-react'
import { useId, useState } from 'react'
import { Badge, IconButton, Input, Menu } from '@/components/ui'
import { formatDuration, setElapsedMs, setState } from '@/features/workouts/session/timers'
import { formatSetResult, formatTarget, parseReps, parseWeight, repsFieldLabel, REPS_ERROR, weightFieldLabel, WEIGHT_ERROR } from '@/features/workouts/session/workout-format'
import type { SessionExercise, SessionSet } from '@/types/workout-session'
import { cn } from '@/utils/cn'

export interface SetRowProps {
  exercise: SessionExercise
  set: SessionSet
  index: number
  /** The set the big button acts on: shown with its weight and reps fields. */
  current: boolean
  now: number
  /** Show "Enter reps" on the current set (Finish was pressed without reps). */
  repsMissing: boolean
  onValues: (values: { weightKg?: number | null; reps?: number | null }) => void
  onEdit: () => void
  /** Correct a done set's start and finish (FIT-52). */
  onCorrectTime: () => void
  onToggleType: () => void
  onRemove: () => void
}

const toText = (value: number | undefined) => (value === undefined ? '' : String(value))

/** A number field with − and + for one-handed use (44 px targets). */
export function StepperField({ label, value, inputMode, step, min, max, error, onText, onStep, field }: {
  label: string
  value: string
  inputMode: 'decimal' | 'numeric'
  step: number
  min: number
  max: number
  error?: string
  onText: (text: string) => void
  onStep: (next: number) => void
  field: string
}) {
  const current = Number(value.replace(',', '.'))
  const valid = value.trim() !== '' && Number.isFinite(current)
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex items-end gap-1">
        <IconButton label={`${label}: minus ${step}`} icon={<Minus />} variant="outline" disabled={valid && current - step < min} onClick={() => onStep(Math.max(min, (valid ? current : 0) - step))} />
        <Input
          label={label}
          inputMode={inputMode}
          enterKeyHint="done"
          autoComplete="off"
          value={value}
          onChange={(event) => onText(event.target.value)}
          error={error}
          containerClassName="min-w-0 flex-1"
          className="text-center tabular-nums"
          data-field={field}
        />
        <IconButton label={`${label}: plus ${step}`} icon={<Plus />} variant="outline" disabled={valid && current + step > max} onClick={() => onStep(Math.min(max, (valid ? current : 0) + step))} />
      </div>
    </div>
  )
}

/** One set of the active workout (FIT-40): done, running, next (with its fields) or still to come. */
function SetRow({ exercise, set, index, current, now, repsMissing, onValues, onEdit, onCorrectTime, onToggleType, onRemove }: SetRowProps) {
  const state = setState(set)
  const labelId = useId()
  const [weightText, setWeightText] = useState(() => toText(set.weightKg))
  const [repsText, setRepsText] = useState(() => toText(set.reps))
  const [weightError, setWeightError] = useState<string>()
  const [repsError, setRepsError] = useState<string>()

  // Follow values changed elsewhere (prefilled, another tab, a correction), keeping what is being typed when it means the same.
  const [seen, setSeen] = useState({ weightKg: set.weightKg, reps: set.reps })
  if (seen.weightKg !== set.weightKg || seen.reps !== set.reps) {
    setSeen({ weightKg: set.weightKg, reps: set.reps })
    if (seen.weightKg !== set.weightKg && parseWeight(weightText) !== set.weightKg) {
      setWeightText(toText(set.weightKg))
      setWeightError(undefined)
    }
    if (seen.reps !== set.reps && parseReps(repsText) !== set.reps) {
      setRepsText(toText(set.reps))
      setRepsError(undefined)
    }
  }

  const commitWeight = (text: string) => {
    setWeightText(text)
    const value = parseWeight(text)
    setWeightError(value === null ? WEIGHT_ERROR : undefined)
    if (value !== null) onValues({ weightKg: value ?? null })
  }
  const commitReps = (text: string) => {
    setRepsText(text)
    const value = parseReps(text)
    setRepsError(value === null ? REPS_ERROR : undefined)
    if (value !== null) onValues({ reps: value ?? null })
  }

  const target = formatTarget(set.planned)
  const elapsed = setElapsedMs(set, now)
  const menuItems = [
    ...(state === 'done'
      ? [
          { id: 'edit', label: 'Correct weight or reps', icon: <Pencil />, onSelect: onEdit },
          { id: 'time', label: 'Correct time', icon: <Clock />, onSelect: onCorrectTime },
        ]
      : []),
    // A done set's type is a correction too (FIT-52); a running set keeps its type.
    ...(state !== 'running' ? [{ id: 'type', label: set.type === 'warmup' ? 'Make a working set' : 'Make a warm-up set', icon: <Repeat />, onSelect: onToggleType }] : []),
    { id: 'remove', label: 'Remove set', icon: <Trash2 />, destructive: true, onSelect: onRemove },
  ]

  return (
    <li
      aria-labelledby={labelId}
      aria-current={current ? 'step' : undefined}
      className={cn('flex flex-col gap-3 rounded-control border p-3', current ? 'border-accent bg-primary-subtle' : 'border-border bg-surface')}
      data-set={set.setId}
      data-state={state}
    >
      <div className="flex items-center gap-2">
        <span
          className={cn('flex size-8 shrink-0 items-center justify-center rounded-full text-label', state === 'done' ? 'bg-success-solid text-on-solid' : 'bg-surface-elevated text-foreground')}
          aria-hidden="true"
        >
          {state === 'done' ? <Check className="size-4" /> : index + 1}
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <span id={labelId} className="text-label text-foreground">
            Set {index + 1}
            {set.type === 'warmup' && <span className="text-foreground-muted"> · Warm-up</span>}
            {state === 'done' && <span className="sr-only">, done</span>}
          </span>
          {state === 'done' ? (
            <span className="text-body-sm text-foreground-muted tabular-nums">
              {formatSetResult(set.weightKg, set.reps ?? 0, exercise.loadType)} · {elapsed === null ? 'no timer' : formatDuration(elapsed)}
            </span>
          ) : (
            target && <span className="text-body-sm text-foreground-muted">{target}</span>
          )}
        </div>
        {set.corrected && <Badge variant="info">Corrected</Badge>}
        {state === 'running' && (
          <span className="inline-flex items-center gap-1 text-label text-accent tabular-nums" role="timer" aria-label={`Set time ${formatDuration(elapsed ?? 0)}`} data-testid="set-timer">
            <Timer className="size-4" aria-hidden="true" />
            {formatDuration(elapsed ?? 0)}
          </span>
        )}
        <Menu label={`Actions for set ${index + 1}`} icon={<MoreVertical />} items={menuItems} />
      </div>

      {current && state !== 'done' && (
        <div className="grid gap-3 sm:grid-cols-2">
          <StepperField
            label={weightFieldLabel(exercise.loading, exercise.loadType)}
            value={weightText}
            inputMode="decimal"
            step={2.5}
            min={0}
            max={1000}
            error={weightError}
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
            error={repsError ?? (repsMissing && repsText.trim() === '' ? 'Enter the reps you did.' : undefined)}
            onText={commitReps}
            onStep={(next) => commitReps(String(next))}
            field={`set.${set.setId}.reps`}
          />
        </div>
      )}
    </li>
  )
}

export default SetRow
