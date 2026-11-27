import { useId, useState, type KeyboardEvent } from 'react'
import MuscleDiagram from '@/components/muscle-map/MuscleDiagram'
import { MUSCLES, type Muscle } from '@/constants/exercise-catalog'
import { MUSCLE_LABELS } from '@/constants/muscles'
import { cn } from '@/utils/cn'

export interface MuscleSelectorProps {
  value: Muscle | null
  onChange: (muscle: Muscle | null) => void
  /** Accessible name of the list, e.g. "Muscle". */
  label: string
  /** Muscles drawn as primary (e.g. the current filter's matches). */
  highlighted?: readonly Muscle[]
  className?: string
}

/**
 * Choose one muscle on the front and back diagrams (FIT-32). Development design-system page only
 * until a production feature needs it (product owner decision, 26 Nov 2026).
 *
 * Keyboard and screen readers use one single-select listbox: a single tab stop, arrow keys (and
 * Home/End) move through the 23 muscles, Enter or Space selects, selecting the selected muscle
 * clears it. The diagrams follow the keyboard position (dashed ring) and the selection (outline),
 * and are also clickable; they are hidden from assistive technology because the list carries the
 * same choices.
 */
function MuscleSelector({ value, onChange, label, highlighted = [], className }: MuscleSelectorProps) {
  const baseId = useId()
  const [active, setActive] = useState<Muscle>(value ?? MUSCLES[0])
  const [focused, setFocused] = useState(false)
  const optionId = (muscle: Muscle) => `${baseId}-${muscle}`

  const toggle = (muscle: Muscle) => {
    setActive(muscle)
    onChange(value === muscle ? null : muscle)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const index = MUSCLES.indexOf(active)
    const move: Partial<Record<string, number>> = {
      ArrowDown: index + 1,
      ArrowRight: index + 1,
      ArrowUp: index - 1,
      ArrowLeft: index - 1,
      Home: 0,
      End: MUSCLES.length - 1,
    }
    const next = move[event.key]
    if (next !== undefined) {
      event.preventDefault()
      setActive(MUSCLES[Math.min(Math.max(next, 0), MUSCLES.length - 1)]!)
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      toggle(active)
    }
  }

  return (
    <div className={cn('flex flex-col gap-4', className)} data-muscle-selector="">
      <div className="mx-auto flex w-full max-w-md items-start justify-center gap-[6%]">
        {(['front', 'back'] as const).map((view) => (
          <div key={view} className="flex min-w-0 flex-1 flex-col items-center gap-1.5">
            <MuscleDiagram
              view={view}
              primary={highlighted}
              selected={value}
              active={focused ? active : null}
              onMuscleClick={toggle}
            />
            <span className="text-caption text-foreground-muted" aria-hidden="true">
              {view === 'front' ? 'Front' : 'Back'}
            </span>
          </div>
        ))}
      </div>
      <ul
        role="listbox"
        aria-label={label}
        tabIndex={0}
        aria-activedescendant={optionId(active)}
        onKeyDown={onKeyDown}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        className="focus-ring flex flex-wrap gap-1.5 rounded-control p-1"
      >
        {MUSCLES.map((muscle) => (
          <li
            key={muscle}
            id={optionId(muscle)}
            role="option"
            aria-selected={value === muscle}
            onClick={() => toggle(muscle)}
            className={cn(
              'cursor-pointer rounded-full border px-3 py-1.5 text-body-sm select-none',
              value === muscle ? 'border-transparent bg-primary font-semibold text-primary-foreground' : 'border-border-strong text-foreground',
              focused && active === muscle && 'outline-2 outline-offset-2 outline-ring',
            )}
          >
            {MUSCLE_LABELS[muscle]}
          </li>
        ))}
      </ul>
    </div>
  )
}

export default MuscleSelector
