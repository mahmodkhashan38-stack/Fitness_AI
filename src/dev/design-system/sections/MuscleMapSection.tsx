import { useState } from 'react'
import { MuscleGroupCard, MuscleLegend, MuscleMap, MuscleSelector } from '@/components/muscle-map'
import { Badge, Button, Card } from '@/components/ui'
import { EXERCISE_CATALOG, getCatalogExercise, MUSCLE_GROUPS, type CatalogExercise, type Muscle, type MuscleGroup } from '@/constants/exercise-catalog'
import { describeMuscles, LOADING_LABELS, loggingConvention, MUSCLE_LABELS, muscleList } from '@/constants/muscles'
import { DemoGroup, Section } from '@/dev/design-system/Section'

const EXAMPLES = ['chest.barbell-bench-press', 'back.lat-pulldown', 'legs.barbell-back-squat', 'back.one-arm-dumbbell-row'] as const
const SIZES = [56, 88, 140, 240] as const

function ExerciseExample({ exercise }: { exercise: CatalogExercise }) {
  return (
    <Card as="article" className="grid gap-4 sm:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] sm:items-start" data-exercise={exercise.id}>
      <div className="rounded-control bg-surface-muted px-3 pt-3.5 pb-2">
        <MuscleMap
          primary={exercise.primaryMuscles}
          secondary={exercise.secondaryMuscles}
          label={`${exercise.name}. ${describeMuscles(exercise.primaryMuscles, exercise.secondaryMuscles)}`}
          captions
          className="mx-auto max-w-80"
        />
      </div>
      <div className="flex flex-col gap-3">
        <h3 className="text-h4 text-foreground">{exercise.name}</h3>
        <div className="flex flex-wrap gap-1.5">
          <Badge variant="neutral" size="sm">
            {exercise.equipment.replace('-', ' ')}
          </Badge>
          {exercise.loading === 'unilateral' ? (
            <Badge variant="primary" size="sm">
              {LOADING_LABELS.unilateral}
            </Badge>
          ) : (
            <Badge variant="outline" size="sm">
              {LOADING_LABELS[exercise.loading]}
            </Badge>
          )}
        </div>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-body-sm">
          <dt className="font-semibold text-foreground-muted">Primary</dt>
          <dd className="text-foreground">{muscleList(exercise.primaryMuscles)}</dd>
          <dt className="font-semibold text-foreground-muted">Secondary</dt>
          <dd className="text-foreground">{muscleList(exercise.secondaryMuscles)}</dd>
          <dt className="font-semibold text-foreground-muted">Logging</dt>
          <dd className="text-foreground">{loggingConvention(exercise.loading, exercise.loadType)}</dd>
        </dl>
      </div>
    </Card>
  )
}

/** Development preview of the FIT-32 muscle diagrams. Not part of the production bundle. */
export function MuscleMapSection() {
  const [group, setGroup] = useState<MuscleGroup | null>(null)
  const [muscle, setMuscle] = useState<Muscle | null>('lats')
  // The full list draws 160 diagrams (about 5,000 SVG paths): only on request, so opening the page
  // (and every test that renders it) stays fast.
  const [showAll, setShowAll] = useState(false)
  const trainedBy = muscle ? EXERCISE_CATALOG.filter((exercise) => exercise.primaryMuscles.includes(muscle)).length : 0
  const bench = getCatalogExercise('chest.barbell-bench-press')!

  return (
    <Section
      id="muscle-diagrams"
      title="Muscle diagrams"
      description="Original front and back anatomy (FIT-32) for the 23 catalog muscles. Primary muscles are solid, secondary muscles striped, selected muscles outlined: never colour alone."
    >
      <MuscleLegend showSelected />

      <DemoGroup title="Muscle group cards" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {MUSCLE_GROUPS.map((id) => (
          <MuscleGroupCard key={id} group={id} selected={group === id} onSelect={(next) => setGroup(group === next ? null : next)} />
        ))}
      </DemoGroup>

      <DemoGroup title="Exercise detail" className="grid gap-4 lg:grid-cols-2">
        {EXAMPLES.map((id) => (
          <ExerciseExample key={id} exercise={getCatalogExercise(id)!} />
        ))}
      </DemoGroup>

      <DemoGroup title="Muscle selection (development only)" className="flex flex-col gap-3">
        <Card className="gap-3">
          <p className="text-body-sm text-foreground" aria-live="polite" data-testid="muscle-selection-status">
            {muscle ? `${MUSCLE_LABELS[muscle]} selected: ${trainedBy} exercises train it as a primary muscle.` : 'No muscle selected.'}
          </p>
          <MuscleSelector label="Muscle" value={muscle} onChange={setMuscle} />
        </Card>
      </DemoGroup>

      <DemoGroup title="Sizes" className="flex flex-wrap items-end gap-6">
        {SIZES.map((height) => (
          <figure key={height} className="flex flex-col items-center gap-1.5">
            <div className="rounded-control bg-surface-muted p-1.5" style={{ width: `${(height * 200) / 432 * 2 + 18}px` }}>
              <MuscleMap primary={bench.primaryMuscles} secondary={bench.secondaryMuscles} label={`${bench.name} at ${height} pixels`} />
            </div>
            <figcaption className="text-caption text-foreground-muted">{height} px</figcaption>
          </figure>
        ))}
      </DemoGroup>

      <DemoGroup title={`All ${EXERCISE_CATALOG.length} catalog exercises`} className="flex flex-col gap-3">
        <Button variant="secondary" className="self-start" aria-expanded={showAll} aria-controls="muscle-diagrams-all" onClick={() => setShowAll(!showAll)}>
          {showAll ? 'Hide' : 'Show'} all {EXERCISE_CATALOG.length} exercises
        </Button>
        {showAll && (
          <div id="muscle-diagrams-all" className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
            {EXERCISE_CATALOG.map((exercise) => (
              <div key={exercise.id} className="flex min-w-0 items-center gap-2 rounded-control border border-border bg-surface p-2" data-exercise={exercise.id}>
                <MuscleMap
                  primary={exercise.primaryMuscles}
                  secondary={exercise.secondaryMuscles}
                  label={`${exercise.name}. ${describeMuscles(exercise.primaryMuscles, exercise.secondaryMuscles)}`}
                  className="w-14 shrink-0 gap-0.5"
                />
                <span className="flex min-w-0 flex-col">
                  <span className="text-caption font-semibold text-foreground">{exercise.name}</span>
                  <span className="text-caption text-foreground-muted">
                    {exercise.group}
                    {exercise.loading === 'unilateral' ? ` · ${LOADING_LABELS.unilateral.toLowerCase()}` : ''}
                  </span>
                </span>
              </div>
            ))}
          </div>
        )}
      </DemoGroup>
    </Section>
  )
}
