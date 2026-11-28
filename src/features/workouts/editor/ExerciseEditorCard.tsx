import { ArrowDown, ArrowUp, Plus, Trash2, X } from 'lucide-react'
import { useId } from 'react'
import { Alert, Badge, Button, Card, IconButton, Input, Select, Textarea } from '@/components/ui'
import { ROUTINE_LIMITS, type Loading, type LoadType } from '@/constants/exercise-catalog'
import { LOADING_LABELS, loggingConvention, MUSCLE_GROUP_LABELS } from '@/constants/muscles'
import { EQUIPMENT_LABELS } from '@/features/workouts/exercise-search'
import { defaultRest, newSet, type ConventionChange, type DraftErrors, type ItemDraft, type SetDraft } from '@/features/workouts/routine-draft'

const L = ROUTINE_LIMITS

/** 0:00 … 10:00 in 15-second steps (the API accepts any 5-second step; a stored odd value is kept). */
const REST_STEP = 15
const formatRest = (seconds: number) => (seconds === 0 ? 'No rest' : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`)
function restOptions(current: number) {
  const values = Array.from({ length: L.restSeconds.max / REST_STEP + 1 }, (_, index) => index * REST_STEP)
  if (!values.includes(current)) values.push(current)
  return values.sort((a, b) => a - b).map((value) => ({ value: String(value), label: formatRest(value) }))
}

/** What the weight field means for this exercise (FIT-31 conventions). */
function weightLabel(loading: Loading, loadType: LoadType): { label: string; helper: string } {
  if (loadType === 'bodyweight') return { label: 'Added kg', helper: 'Leave empty for bodyweight only.' }
  if (loading === 'paired') return { label: 'kg each', helper: 'Weight of one dumbbell, cable or band.' }
  if (loading === 'unilateral') return { label: 'kg per side', helper: 'Weight used on one side.' }
  return { label: 'kg', helper: 'Total weight. Leave empty for no target.' }
}

export interface ExerciseEditorCardProps {
  item: ItemDraft
  index: number
  count: number
  /** Messages for this exercise, by the API's paths (`exercises.<index>.…`). */
  errors: DraftErrors
  /** Set when a duplicated routine's custom exercise now logs weight differently (FIT-36). */
  convention?: ConventionChange
  onChange: (item: ItemDraft) => void
  onMove: (step: -1 | 1) => void
  onRemove: () => void
}

/** One exercise of the routine editor (FIT-36, FIT-38): its planned sets, rest and notes. */
function ExerciseEditorCard({ item, index, count, errors, convention, onChange, onMove, onRemove }: ExerciseEditorCardProps) {
  const headingId = useId()
  const path = `exercises.${index}`
  const weight = weightLabel(item.loading, item.loadType)
  const total = count

  const setSets = (sets: SetDraft[]) => onChange({ ...item, sets, restSeconds: item.restTouched ? item.restSeconds : defaultRest(sets) })
  const updateSet = (setIndex: number, changes: Partial<SetDraft>) => setSets(item.sets.map((set, s) => (s === setIndex ? { ...set, ...changes } : set)))
  const itemError = errors[`${path}.exerciseId`] ?? errors[`${path}.sets`] ?? errors[`${path}.source`]

  return (
    <Card as="article" padding="sm" aria-labelledby={headingId} className="flex min-w-0 flex-col gap-4" data-item={item.itemId}>
      <header className="flex items-start gap-2">
        <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-surface-elevated text-caption font-semibold text-foreground-muted" aria-hidden="true">
          {index + 1}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <h3 id={headingId} className="text-h4 break-words text-foreground">
            <span className="sr-only">Exercise {index + 1} of {total}: </span>
            {item.name}
          </h3>
          <div className="flex flex-wrap gap-1.5">
            {item.muscleGroup && (
              <Badge variant="neutral" size="sm">
                {MUSCLE_GROUP_LABELS[item.muscleGroup]}
              </Badge>
            )}
            {item.equipment && (
              <Badge variant="neutral" size="sm">
                {EQUIPMENT_LABELS[item.equipment]}
              </Badge>
            )}
            <Badge variant={item.loading === 'bilateral' ? 'outline' : 'primary'} size="sm">
              {LOADING_LABELS[item.loading]}
            </Badge>
            {item.source === 'custom' && (
              <Badge variant="info" size="sm">
                Custom
              </Badge>
            )}
          </div>
          <p className="text-caption text-foreground-muted">Logged as: {loggingConvention(item.loading, item.loadType)}</p>
        </div>
        <div className="flex shrink-0 flex-wrap justify-end">
          <IconButton label={`Move ${item.name} up`} icon={<ArrowUp />} variant="ghost" disabled={index === 0} onClick={() => onMove(-1)} data-move="up" />
          <IconButton label={`Move ${item.name} down`} icon={<ArrowDown />} variant="ghost" disabled={index === count - 1} onClick={() => onMove(1)} data-move="down" />
          <IconButton label={`Remove ${item.name}`} icon={<X />} variant="ghost" onClick={onRemove} />
        </div>
      </header>

      {convention && (
        <Alert variant="warning" title="Check the target weights">
          This exercise now logs weight as “{loggingConvention(convention.to.loading, convention.to.loadType)}” instead of “
          {loggingConvention(convention.from.loading, convention.from.loadType)}”. The copied weights were planned the old way.
        </Alert>
      )}
      {itemError && (
        <p className="text-body-sm text-danger" data-field={`${path}.exerciseId`} tabIndex={-1}>
          {itemError}
        </p>
      )}

      <fieldset className="flex min-w-0 flex-col gap-3">
        <legend className="mb-1 text-label text-foreground">Sets</legend>
        <ol className="flex flex-col gap-3">
          {item.sets.map((set, s) => {
            const setPath = `${path}.sets.${s}`
            return (
              <li key={set.setId} className="rounded-control border border-border bg-surface-muted p-3" data-set={set.setId}>
                <fieldset className="flex min-w-0 flex-col gap-3">
                  <legend className="sr-only">
                    Set {s + 1} of {item.name}
                  </legend>
                  <div className="flex items-end gap-2">
                    <span className="flex h-11 shrink-0 items-center text-label text-foreground" aria-hidden="true">
                      Set {s + 1}
                    </span>
                    <Select
                      label={`Set ${s + 1} type`}
                      hideLabel
                      options={[
                        { value: 'normal', label: 'Normal' },
                        { value: 'warmup', label: 'Warm-up' },
                      ]}
                      value={set.type}
                      onChange={(event) => updateSet(s, { type: event.target.value === 'warmup' ? 'warmup' : 'normal' })}
                      containerClassName="min-w-0 flex-1"
                    />
                    <IconButton
                      label={`Remove set ${s + 1} of ${item.name}`}
                      icon={<Trash2 />}
                      variant="ghost"
                      disabled={item.sets.length <= 1}
                      onClick={() => setSets(item.sets.filter((_, other) => other !== s))}
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <Input
                      label="Min reps"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      enterKeyHint="next"
                      autoComplete="off"
                      value={set.minReps}
                      onChange={(event) => updateSet(s, { minReps: event.target.value })}
                      error={errors[`${setPath}.minReps`]}
                      data-field={`${setPath}.minReps`}
                    />
                    <Input
                      label="Max reps"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      enterKeyHint="next"
                      autoComplete="off"
                      value={set.maxReps}
                      onChange={(event) => updateSet(s, { maxReps: event.target.value })}
                      error={errors[`${setPath}.maxReps`]}
                      data-field={`${setPath}.maxReps`}
                    />
                    <Input
                      label={weight.label}
                      inputMode="decimal"
                      enterKeyHint="next"
                      autoComplete="off"
                      placeholder="—"
                      value={set.weightKg}
                      onChange={(event) => updateSet(s, { weightKg: event.target.value.replace(',', '.') })}
                      error={errors[`${setPath}.weightKg`]}
                      data-field={`${setPath}.weightKg`}
                    />
                  </div>
                </fieldset>
              </li>
            )
          })}
        </ol>
        <p className="text-caption text-foreground-muted">{weight.helper}</p>
        <Button
          variant="outline"
          leftIcon={<Plus />}
          className="self-start"
          disabled={item.sets.length >= L.setsPerExercise}
          onClick={() => setSets([...item.sets, newSet(item.sets.at(-1)?.type ?? 'normal', item.sets.at(-1))])}
        >
          Add set
        </Button>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
        <Select
          label="Rest between sets"
          options={restOptions(item.restSeconds)}
          value={String(item.restSeconds)}
          onChange={(event) => onChange({ ...item, restSeconds: Number(event.target.value), restTouched: true })}
          error={errors[`${path}.restSeconds`]}
          data-field={`${path}.restSeconds`}
        />
        <Textarea
          label="Notes"
          rows={2}
          maxLength={L.notesMaxLength}
          value={item.notes}
          onChange={(event) => onChange({ ...item, notes: event.target.value })}
          error={errors[`${path}.notes`]}
          helperText={`Optional · ${item.notes.length}/${L.notesMaxLength}`}
          data-field={`${path}.notes`}
        />
      </div>
    </Card>
  )
}

export default ExerciseEditorCard
