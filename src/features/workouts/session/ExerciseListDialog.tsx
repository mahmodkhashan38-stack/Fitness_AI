import { ArrowDown, ArrowUp, Plus, Replace, Trash2 } from 'lucide-react'
import { Button, Dialog, IconButton } from '@/components/ui'
import { canReplace } from '@/features/workouts/session/session-state'
import type { SessionExercise } from '@/types/workout-session'
import { cn } from '@/utils/cn'

export interface ExerciseListDialogProps {
  open: boolean
  onClose: () => void
  exercises: SessionExercise[]
  current: number
  canAdd: boolean
  onSelect: (index: number) => void
  onMove: (index: number, step: -1 | 1) => void
  onReplace: (index: number) => void
  onRemove: (index: number) => void
  onAdd: () => void
}

/** The workout's exercises (FIT-40): go to, reorder, replace, remove, add. */
function ExerciseListDialog({ open, onClose, exercises, current, canAdd, onSelect, onMove, onReplace, onRemove, onAdd }: ExerciseListDialogProps) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Exercises"
      description="Go to an exercise, change the order, or replace one you haven’t started."
      fullScreenOnMobile
      footer={
        <>
          <Button variant="outline" leftIcon={<Plus />} onClick={onAdd} disabled={!canAdd}>
            Add exercises
          </Button>
          <Button onClick={onClose} data-autofocus>
            Done
          </Button>
        </>
      }
    >
      <ol className="flex flex-col gap-2">
        {exercises.map((exercise, index) => {
          const done = exercise.sets.filter((set) => set.endedAt !== undefined).length
          return (
            <li key={exercise.itemId} className={cn('flex items-center gap-2 rounded-control border p-2', index === current ? 'border-accent bg-primary-subtle' : 'border-border')} data-exercise={exercise.itemId}>
              <button type="button" className="focus-ring flex min-h-11 min-w-0 flex-1 cursor-pointer flex-col items-start rounded-control px-2 text-left" onClick={() => onSelect(index)} aria-current={index === current ? 'true' : undefined}>
                <span className="text-label break-words text-foreground">
                  {index + 1}. {exercise.name}
                </span>
                <span className="text-caption text-foreground-muted">
                  {done} of {exercise.sets.length} sets done
                </span>
              </button>
              <IconButton label={`Move ${exercise.name} up`} icon={<ArrowUp />} variant="ghost" disabled={index === 0} onClick={() => onMove(index, -1)} />
              <IconButton label={`Move ${exercise.name} down`} icon={<ArrowDown />} variant="ghost" disabled={index === exercises.length - 1} onClick={() => onMove(index, 1)} />
              <IconButton label={`Replace ${exercise.name}`} icon={<Replace />} variant="ghost" disabled={!canReplace(exercise)} onClick={() => onReplace(index)} />
              <IconButton label={`Remove ${exercise.name}`} icon={<Trash2 />} variant="ghost" onClick={() => onRemove(index)} />
            </li>
          )
        })}
      </ol>
    </Dialog>
  )
}

export default ExerciseListDialog
