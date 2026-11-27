import { useId, type MouseEvent } from 'react'
import { BODY_PATHS, MUSCLE_PATHS, type MuscleView } from '@/components/muscle-map/anatomy'
import { muscleState, VIEWBOX_HEIGHT, VIEWBOX_WIDTH } from '@/components/muscle-map/geometry'
import type { Muscle } from '@/constants/exercise-catalog'
import { cn } from '@/utils/cn'

export interface MuscleDiagramProps {
  view: MuscleView
  primary?: readonly Muscle[]
  secondary?: readonly Muscle[]
  /** Outlined on a halo (selection is never shown by colour alone). */
  selected?: Muscle | null
  /** Keyboard position in a muscle selector: a dashed focus ring. */
  active?: Muscle | null
  /** Accessible name. Without one the diagram is decorative and hidden from assistive technology. */
  label?: string
  /** Pointer selection (used by MuscleSelector, which provides the keyboard and screen-reader path). */
  onMuscleClick?: (muscle: Muscle) => void
  className?: string
}

/**
 * One view (front or back) of the anatomy with muscles highlighted (FIT-32). Colours come from the
 * theme tokens; secondary muscles are striped so they differ from primary ones by pattern as well.
 * The stripe pattern's id is unique per instance, so any number of diagrams can share a page.
 */
function MuscleDiagram({ view, primary = [], secondary = [], selected = null, active = null, label, onMuscleClick, className }: MuscleDiagramProps) {
  const patternId = `muscle-stripes-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const paths = MUSCLE_PATHS[view]
  const entries = [...paths.entries()]
  const overlay = (muscle: Muscle | null) => (muscle ? paths.get(muscle) : undefined)
  const selectedPath = overlay(selected)
  const activePath = overlay(active)
  const click = onMuscleClick ? (muscle: Muscle) => (event: MouseEvent) => {
    event.preventDefault()
    onMuscleClick(muscle)
  } : undefined

  return (
    <svg
      viewBox={`0 0 ${VIEWBOX_WIDTH} ${VIEWBOX_HEIGHT}`}
      className={cn('block h-auto w-full', className)}
      data-view={view}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true, focusable: false })}
    >
      <defs>
        <pattern id={patternId} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="5" height="5" className="fill-muscle-secondary" />
          <rect width="2" height="5" className="fill-muscle-secondary-stripe" />
        </pattern>
      </defs>
      <g className="fill-muscle-body">
        {BODY_PATHS.map((d) => (
          <path key={d} d={d} />
        ))}
      </g>
      {entries.map(([muscle, d]) => {
        const state = muscleState(muscle, primary, secondary)
        return (
          <path
            key={muscle}
            d={d}
            data-muscle={muscle}
            data-state={state}
            fill={state === 'secondary' ? `url(#${patternId})` : undefined}
            className={cn(
              'stroke-muscle-body [stroke-linejoin:round] [stroke-width:0.9]',
              state === 'primary' && 'fill-muscle-primary',
              state === 'inactive' && 'fill-muscle-idle',
              click && 'cursor-pointer',
            )}
            onClick={click?.(muscle)}
          />
        )
      })}
      {selectedPath && (
        <g data-selected={selected ?? undefined} className="pointer-events-none fill-none [stroke-linejoin:round]">
          <path d={selectedPath} className="stroke-muscle-halo [stroke-width:5]" />
          <path d={selectedPath} className="stroke-muscle-selected [stroke-width:2.2]" />
        </g>
      )}
      {activePath && (
        <path
          d={activePath}
          data-active={active ?? undefined}
          className="pointer-events-none fill-none stroke-ring [stroke-dasharray:4_3] [stroke-linejoin:round] [stroke-width:2.6]"
        />
      )}
    </svg>
  )
}

export default MuscleDiagram
