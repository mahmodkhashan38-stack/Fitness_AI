import MuscleDiagram from '@/components/muscle-map/MuscleDiagram'
import type { Muscle } from '@/constants/exercise-catalog'
import { describeMuscles } from '@/constants/muscles'
import { cn } from '@/utils/cn'

export interface MuscleMapProps {
  primary?: readonly Muscle[]
  secondary?: readonly Muscle[]
  selected?: Muscle | null
  /**
   * Text alternative for the pair. Defaults to "Primary: …. Secondary: …." Pass `null` when the
   * surrounding control already names it (a card button), which makes the figures decorative.
   */
  label?: string | null
  /** "Front" and "Back" under the figures. */
  captions?: boolean
  className?: string
  figureClassName?: string
}

/** Front and back views side by side, described to assistive technology as one image. */
function MuscleMap({ primary = [], secondary = [], selected = null, label, captions = false, className, figureClassName }: MuscleMapProps) {
  const description = label === undefined ? describeMuscles(primary, secondary) : label
  return (
    <div
      className={cn('flex items-start justify-center gap-[6%]', className)}
      {...(description ? { role: 'img', 'aria-label': description } : {})}
    >
      {(['front', 'back'] as const).map((view) => (
        <div key={view} className={cn('flex min-w-0 flex-1 flex-col items-center gap-1.5', figureClassName)}>
          <MuscleDiagram view={view} primary={primary} secondary={secondary} selected={selected} />
          {captions && (
            <span className="text-caption text-foreground-muted" aria-hidden="true">
              {view === 'front' ? 'Front' : 'Back'}
            </span>
          )}
        </div>
      ))}
    </div>
  )
}

export default MuscleMap
