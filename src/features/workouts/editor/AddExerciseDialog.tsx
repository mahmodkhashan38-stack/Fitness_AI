import { ChevronLeft, Plus, Search, X } from 'lucide-react'
import { useId, useMemo, useState, type FormEvent } from 'react'
import { MuscleGroupCard, MuscleMap } from '@/components/muscle-map'
import { Alert, Badge, Button, Checkbox, Dialog, Input, Select, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui'
import { EQUIPMENT, LOAD_TYPES, LOADING_MODES, MUSCLE_GROUPS, ROUTINE_LIMITS, type Equipment, type Loading, type LoadType, type MuscleGroup } from '@/constants/exercise-catalog'
import { describeMuscles, LOADING_LABELS, loggingConvention, MUSCLE_GROUP_LABELS } from '@/constants/muscles'
import { EQUIPMENT_LABELS, isFiltering, libraryExercises, searchExercises, type LibraryExercise } from '@/features/workouts/exercise-search'
import { itemFromCatalog, itemFromCustom, normaliseName, type ItemDraft } from '@/features/workouts/routine-draft'
import { useCustomExercises } from '@/features/workouts/useCustomExercises'
import { createCustomExercise, toCustomExerciseFormError } from '@/services/api/custom-exercises'
import type { CustomExerciseField } from '@/types/custom-exercise'
import { cn } from '@/utils/cn'

export interface AddExerciseDialogProps {
  open: boolean
  onClose: () => void
  /** The chosen exercises as new routine items, in the order they were selected. */
  onAdd: (items: ItemDraft[]) => void
  /** How many more exercises fit (the routine limit minus the exercises already in it). */
  remaining: number
}

/** Diagrams are drawn only for short result lists (a group's 10 exercises), to keep the sheet fast. */
const MAX_DIAGRAMS = 12

function Chip({ pressed, onClick, children }: { pressed: boolean; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        'focus-ring inline-flex h-11 shrink-0 cursor-pointer items-center rounded-full border px-3.5 text-label transition-colors',
        pressed ? 'border-accent bg-primary-subtle text-foreground' : 'border-border bg-surface text-foreground-muted hover:bg-hover hover:text-foreground',
      )}
    >
      {children}
    </button>
  )
}

function ExerciseOption({ exercise, checked, onToggle, diagram }: { exercise: LibraryExercise; checked: boolean; onToggle: () => void; diagram: boolean }) {
  const catalog = exercise.catalog
  const loading: Loading = catalog?.loading ?? exercise.custom!.loading
  const loadType: LoadType = catalog?.loadType ?? exercise.custom!.loadType
  const details = [exercise.group ? MUSCLE_GROUP_LABELS[exercise.group] : null, exercise.equipment ? EQUIPMENT_LABELS[exercise.equipment] : null, LOADING_LABELS[loading]]
    .filter(Boolean)
    .join(' · ')
  return (
    <li
      className={cn('flex min-w-0 flex-col gap-3 rounded-card border p-3 transition-colors', checked ? 'border-accent bg-primary-subtle' : 'border-border bg-surface')}
      data-option={exercise.key}
    >
      <Checkbox
        checked={checked}
        onChange={onToggle}
        label={
          <span className="text-label break-words text-foreground">
            {exercise.name}
            {exercise.custom && (
              <Badge variant="info" size="sm" className="ml-2 align-middle">
                Custom
              </Badge>
            )}
          </span>
        }
        helperText={
          <>
            {details}
            <span className="sr-only">. Logging: {loggingConvention(loading, loadType)}.</span>
          </>
        }
      />
      {catalog && diagram && (
        <div className="grid gap-2 pl-9 sm:grid-cols-[8rem_minmax(0,1fr)] sm:items-start">
          <div className="rounded-control bg-surface-muted px-2 pt-2 pb-1">
            <MuscleMap
              primary={catalog.primaryMuscles}
              secondary={catalog.secondaryMuscles}
              label={`${catalog.name}. ${describeMuscles(catalog.primaryMuscles, catalog.secondaryMuscles)}`}
              className="mx-auto max-w-32"
            />
          </div>
          <details className="text-body-sm text-foreground-muted">
            <summary className="focus-ring w-fit cursor-pointer rounded-xs text-label text-foreground">How to do it</summary>
            <p className="mt-1.5">{catalog.instructions}</p>
          </details>
        </div>
      )}
    </li>
  )
}

interface CustomFormState {
  name: string
  muscleGroup: MuscleGroup | ''
  equipment: Equipment | ''
  loadType: LoadType
  loading: Loading
}
const EMPTY_FORM: CustomFormState = { name: '', muscleGroup: '', equipment: '', loadType: 'external', loading: 'bilateral' }

/**
 * Add Exercise sheet (FIT-37): a full-screen sheet on phones, a dialog on larger screens.
 * Library: search across the catalog and the user's own exercises, muscle-group and equipment
 * filters that combine, browsing by muscle group with diagrams, and multi-select ("Add (n)").
 * Create custom exercise: saved to the user's library, then selected. Reusable wherever exercises
 * are added (the active session in FIT-41). Mount it with a new `key` each time it opens, so it
 * starts fresh.
 */
function AddExerciseDialog({ open, onClose, onAdd, remaining }: AddExerciseDialogProps) {
  const [tab, setTab] = useState<'library' | 'custom'>('library')
  const [query, setQuery] = useState('')
  const [groups, setGroups] = useState<ReadonlySet<MuscleGroup>>(new Set())
  const [equipment, setEquipment] = useState<ReadonlySet<Equipment>>(new Set())
  const [selected, setSelected] = useState<LibraryExercise[]>([])
  const [form, setForm] = useState<CustomFormState>(EMPTY_FORM)
  const [formErrors, setFormErrors] = useState<Partial<Record<CustomExerciseField, string>>>({})
  const [formMessage, setFormMessage] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [status, setStatus] = useState('')
  const custom = useCustomExercises(open)
  const formId = useId()

  const all = useMemo(() => libraryExercises(custom.state.status === 'ready' ? custom.state.exercises : []), [custom.state])
  const filters = { query, groups, equipment }
  const filtering = isFiltering(filters)
  const results = useMemo(() => searchExercises(all, { query, groups, equipment }), [all, query, groups, equipment])
  const selectedKeys = new Set(selected.map((exercise) => exercise.key))
  const tooMany = selected.length > remaining

  const toggle = <T,>(set: ReadonlySet<T>, value: T): ReadonlySet<T> => {
    const next = new Set(set)
    if (next.has(value)) next.delete(value)
    else next.add(value)
    return next
  }
  const toggleSelected = (exercise: LibraryExercise) =>
    setSelected((current) => (current.some((entry) => entry.key === exercise.key) ? current.filter((entry) => entry.key !== exercise.key) : [...current, exercise]))

  const add = () => {
    if (selected.length === 0 || tooMany) return
    onAdd(selected.map((exercise) => (exercise.catalog ? itemFromCatalog(exercise.catalog) : itemFromCustom(exercise.custom!))))
  }

  const onCreate = async (event: FormEvent) => {
    event.preventDefault()
    const name = normaliseName(form.name)
    if (name.length === 0 || name.length > ROUTINE_LIMITS.nameMaxLength) {
      setFormErrors({ name: `Enter a name of 1–${ROUTINE_LIMITS.nameMaxLength} characters.` })
      return
    }
    setCreating(true)
    setFormErrors({})
    setFormMessage(null)
    try {
      const exercise = await createCustomExercise({
        name,
        ...(form.muscleGroup ? { muscleGroup: form.muscleGroup } : {}),
        ...(form.equipment ? { equipment: form.equipment } : {}),
        loadType: form.loadType,
        loading: form.loading,
      })
      custom.add(exercise)
      const entry: LibraryExercise = {
        key: `custom:${exercise.id}`,
        name: exercise.name,
        ...(exercise.muscleGroup ? { group: exercise.muscleGroup } : {}),
        ...(exercise.equipment ? { equipment: exercise.equipment } : {}),
        custom: exercise,
      }
      setSelected((current) => [...current, entry])
      setForm(EMPTY_FORM)
      setQuery('')
      setGroups(new Set())
      setEquipment(new Set())
      setTab('library')
      setStatus(`Created “${exercise.name}” and selected it.`)
    } catch (error) {
      const mapped = toCustomExerciseFormError(error)
      if (mapped) {
        setFormErrors(mapped.fields)
        setFormMessage(mapped.message)
      }
    } finally {
      setCreating(false)
    }
  }

  const browsingGroup = !query.trim() && equipment.size === 0 && groups.size === 1 ? [...groups][0]! : null

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add exercises"
      description={remaining > 0 ? `Choose up to ${remaining} more.` : 'This routine already has the most exercises it can.'}
      size="lg"
      fullScreenOnMobile
      footer={
        tab === 'library' ? (
          <>
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button leftIcon={<Plus />} disabled={selected.length === 0 || tooMany} onClick={add}>
              {selected.length > 0 ? `Add (${selected.length})` : 'Add'}
            </Button>
          </>
        ) : (
          <>
            <Button variant="outline" onClick={() => setTab('library')}>
              Back to library
            </Button>
            <Button type="submit" form={formId} loading={creating} loadingText="Creating…">
              Create and select
            </Button>
          </>
        )
      }
    >
      <p role="status" className="sr-only">
        {status}
      </p>
      <Tabs value={tab} onValueChange={(value) => setTab(value === 'custom' ? 'custom' : 'library')}>
        <TabsList aria-label="Add from" fullWidth>
          <TabsTrigger value="library">Library</TabsTrigger>
          <TabsTrigger value="custom">Create custom exercise</TabsTrigger>
        </TabsList>

        <TabsContent value="library" className="pt-4">
          <div className="flex flex-col gap-4">
            {tooMany && (
              <Alert variant="warning" live>
                {`This routine can take ${remaining} more ${remaining === 1 ? 'exercise' : 'exercises'}. Unselect ${selected.length - remaining}.`}
              </Alert>
            )}
            <Input
              type="search"
              label="Search exercises"
              placeholder="Name, muscle group or equipment"
              leadingIcon={<Search />}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              autoComplete="off"
              enterKeyHint="search"
              data-autofocus
            />
            <fieldset className="flex min-w-0 flex-col gap-2">
              <legend className="mb-2 text-label text-foreground">Muscle group</legend>
              <div className="flex flex-wrap gap-2">
                {MUSCLE_GROUPS.map((group) => (
                  <Chip key={group} pressed={groups.has(group)} onClick={() => setGroups(toggle(groups, group))}>
                    {MUSCLE_GROUP_LABELS[group]}
                  </Chip>
                ))}
              </div>
            </fieldset>
            <fieldset className="flex min-w-0 flex-col gap-2">
              <legend className="mb-2 text-label text-foreground">Equipment</legend>
              <div className="flex flex-wrap gap-2">
                {EQUIPMENT.map((item) => (
                  <Chip key={item} pressed={equipment.has(item)} onClick={() => setEquipment(toggle(equipment, item))}>
                    {EQUIPMENT_LABELS[item]}
                  </Chip>
                ))}
              </div>
            </fieldset>
            {filtering && (
              <Button
                variant="ghost"
                size="sm"
                leftIcon={browsingGroup ? <ChevronLeft /> : <X />}
                className="self-start"
                onClick={() => {
                  setQuery('')
                  setGroups(new Set())
                  setEquipment(new Set())
                }}
              >
                {browsingGroup ? 'All muscle groups' : 'Clear search and filters'}
              </Button>
            )}

            {custom.state.status === 'error' && (
              <Alert
                variant="warning"
                action={
                  <Button size="sm" variant="outline" onClick={custom.reload}>
                    Try again
                  </Button>
                }
              >
                Couldn’t load your own exercises. The exercise library is still available.
              </Alert>
            )}

            {!filtering && selected.length > 0 && (
              <section aria-labelledby={`${formId}-selected`} className="flex flex-col gap-3">
                <h3 id={`${formId}-selected`} className="text-h4 text-foreground">
                  Selected <span className="text-body-sm font-normal text-foreground-muted">({selected.length})</span>
                </h3>
                <ul className="flex flex-col gap-2" aria-label="Selected exercises">
                  {selected.map((exercise) => (
                    <ExerciseOption key={exercise.key} exercise={exercise} checked onToggle={() => toggleSelected(exercise)} diagram={false} />
                  ))}
                </ul>
              </section>
            )}
            {!filtering ? (
              <section aria-labelledby={`${formId}-groups`} className="flex flex-col gap-3">
                <h3 id={`${formId}-groups`} className="text-h4 text-foreground">
                  Browse by muscle group
                </h3>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {MUSCLE_GROUPS.map((group) => (
                    <MuscleGroupCard key={group} group={group} onSelect={() => setGroups(new Set([group]))} />
                  ))}
                </div>
              </section>
            ) : (
              <section aria-labelledby={`${formId}-results`} className="flex flex-col gap-3">
                <h3 id={`${formId}-results`} className="text-h4 text-foreground" aria-live="polite">
                  {browsingGroup ? MUSCLE_GROUP_LABELS[browsingGroup] : 'Results'}{' '}
                  <span className="text-body-sm font-normal text-foreground-muted">({results.length})</span>
                </h3>
                {results.length === 0 ? (
                  <p className="text-body-sm text-foreground-muted">No exercises match. Try another word, clear a filter, or create a custom exercise.</p>
                ) : (
                  <ul className="flex flex-col gap-2" aria-label="Exercises">
                    {results.map((exercise) => (
                      <ExerciseOption
                        key={exercise.key}
                        exercise={exercise}
                        checked={selectedKeys.has(exercise.key)}
                        onToggle={() => toggleSelected(exercise)}
                        diagram={results.length <= MAX_DIAGRAMS}
                      />
                    ))}
                  </ul>
                )}
              </section>
            )}
          </div>
        </TabsContent>

        <TabsContent value="custom" className="pt-4">
          <form id={formId} onSubmit={(event) => void onCreate(event)} noValidate className="flex flex-col gap-4" aria-label="Create custom exercise">
            {formMessage && (
              <Alert variant="danger" live>
                {formMessage}
              </Alert>
            )}
            <Input
              label="Name"
              required
              maxLength={ROUTINE_LIMITS.nameMaxLength}
              value={form.name}
              onChange={(event) => setForm({ ...form, name: event.target.value })}
              error={formErrors.name}
              autoComplete="off"
            />
            <Select
              label="Muscle group"
              placeholder="Not set"
              options={MUSCLE_GROUPS.map((group) => ({ value: group, label: MUSCLE_GROUP_LABELS[group] }))}
              value={form.muscleGroup}
              onChange={(event) => setForm({ ...form, muscleGroup: event.target.value as MuscleGroup | '' })}
              error={formErrors.muscleGroup}
              helperText="Optional"
            />
            <Select
              label="Equipment"
              placeholder="Not set"
              options={EQUIPMENT.map((item) => ({ value: item, label: EQUIPMENT_LABELS[item] }))}
              value={form.equipment}
              onChange={(event) => setForm({ ...form, equipment: event.target.value as Equipment | '' })}
              error={formErrors.equipment}
              helperText="Optional"
            />
            <Select
              label="Load"
              options={LOAD_TYPES.map((value) => ({ value, label: value === 'external' ? 'External weight (barbell, dumbbells, machine)' : 'Bodyweight (optional added weight)' }))}
              value={form.loadType}
              onChange={(event) => setForm({ ...form, loadType: event.target.value as LoadType })}
              error={formErrors.loadType}
            />
            <Select
              label="Loading"
              options={LOADING_MODES.map((value) => ({ value, label: LOADING_LABELS[value] }))}
              value={form.loading}
              onChange={(event) => setForm({ ...form, loading: event.target.value as Loading })}
              error={formErrors.loading}
              helperText={`Logged as: ${loggingConvention(form.loading, form.loadType)}`}
            />
          </form>
        </TabsContent>
      </Tabs>
    </Dialog>
  )
}

export default AddExerciseDialog
