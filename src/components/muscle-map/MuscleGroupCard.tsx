import { Check } from 'lucide-react'
import MuscleMap from '@/components/muscle-map/MuscleMap'
import { catalogExercisesInGroup, type MuscleGroup } from '@/constants/exercise-catalog'
import { MUSCLE_GROUP_LABELS, MUSCLE_GROUP_MUSCLES, muscleList } from '@/constants/muscles'
import { cn } from '@/utils/cn'

export interface MuscleGroupCardProps {
  group: MuscleGroup
  /** Selected state for a picker (rendered as a toggle button: aria-pressed). */
  selected?: boolean
  onSelect?: (group: MuscleGroup) => void
  className?: string
}

/**
 * A muscle group as one button (FIT-32), for the future Add Exercise screen: front and back
 * thumbnails with the group's muscles highlighted, its name and exercise count. The thumbnails are
 * decorative; the button's text names the group.
 */
function MuscleGroupCard({ group, selected, onSelect, className }: MuscleGroupCardProps) {
  const count = catalogExercisesInGroup(group).length
  const muscles = MUSCLE_GROUP_MUSCLES[group]
  return (
    <button
      type="button"
      aria-pressed={selected === undefined ? undefined : selected}
      onClick={() => onSelect?.(group)}
      data-group={group}
      className={cn(
        'group relative flex min-w-0 flex-col gap-3 rounded-card border bg-surface p-3 text-left shadow-card transition-colors sm:p-4',
        'focus-ring hover:border-border-strong',
        selected ? 'border-accent ring-1 ring-accent ring-inset' : 'border-border',
        className,
      )}
    >
      <span className="block rounded-control bg-surface-muted px-2 pt-2.5 pb-1.5">
        <MuscleMap primary={muscles} label={null} className="mx-auto max-w-40" figureClassName="max-w-[4.5rem]" />
      </span>
      <span className="flex flex-col gap-0.5">
        <span className="text-h4 text-foreground">{MUSCLE_GROUP_LABELS[group]}</span>
        <span className="text-caption text-foreground-muted">
          {count} exercises · {muscleList(muscles)}
        </span>
      </span>
      {selected && (
        <span className="absolute top-2.5 right-2.5 flex size-6 items-center justify-center rounded-full bg-primary text-primary-foreground" aria-hidden="true">
          <Check className="size-3.5" strokeWidth={3} />
        </span>
      )}
    </button>
  )
}

export default MuscleGroupCard
