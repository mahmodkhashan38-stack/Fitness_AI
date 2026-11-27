import { useId } from 'react'
import { cn } from '@/utils/cn'

const ITEMS = [
  { key: 'primary', label: 'Primary' },
  { key: 'secondary', label: 'Secondary (striped)' },
  { key: 'inactive', label: 'Not worked' },
  { key: 'selected', label: 'Selected (outlined)' },
] as const

export interface MuscleLegendProps {
  /** Leave out "Selected" where nothing can be selected. */
  showSelected?: boolean
  className?: string
}

/** The key to the diagram states, drawn with the same fills as the diagrams. */
function MuscleLegend({ showSelected = false, className }: MuscleLegendProps) {
  const patternId = `muscle-legend-stripes-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  return (
    <ul className={cn('flex flex-wrap gap-x-4 gap-y-2 text-caption text-foreground-muted', className)} aria-label="Diagram key">
      {ITEMS.filter((item) => showSelected || item.key !== 'selected').map((item) => (
        <li key={item.key} className="flex items-center gap-1.5">
          <svg viewBox="0 0 14 14" className="size-3.5 shrink-0" aria-hidden="true" focusable="false">
            {item.key === 'secondary' && (
              <defs>
                <pattern id={patternId} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                  <rect width="5" height="5" className="fill-muscle-secondary" />
                  <rect width="2" height="5" className="fill-muscle-secondary-stripe" />
                </pattern>
              </defs>
            )}
            <rect
              x="1"
              y="1"
              width="12"
              height="12"
              rx="3"
              fill={item.key === 'secondary' ? `url(#${patternId})` : undefined}
              className={cn(
                'stroke-muscle-body',
                item.key === 'primary' && 'fill-muscle-primary',
                (item.key === 'inactive' || item.key === 'selected') && 'fill-muscle-idle',
                item.key === 'selected' && 'stroke-muscle-selected [stroke-width:2]',
              )}
            />
          </svg>
          {item.label}
        </li>
      ))}
    </ul>
  )
}

export default MuscleLegend
