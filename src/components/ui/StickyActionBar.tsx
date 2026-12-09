import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { cn } from '@/utils/cn'

export interface StickyActionBarProps {
  className?: string
  children: ReactNode
}

const HEIGHT_VAR = '--sticky-actions-height'

/**
 * The bar of page actions that stays at the bottom of the screen (above the bottom navigation on
 * phones). Its height is published as `--sticky-actions-height`, which the page's scroll padding
 * (base.css) adds, so a control focused with the keyboard is scrolled clear of the bar instead of
 * ending up behind it (WCAG 2.4.11).
 */
export default function StickyActionBar({ className, children }: StickyActionBarProps) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = ref.current
    const root = document.documentElement
    if (!element) return
    const publish = () => root.style.setProperty(HEIGHT_VAR, `${element.offsetHeight}px`)
    publish()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(publish)
    observer?.observe(element)
    return () => {
      observer?.disconnect()
      root.style.removeProperty(HEIGHT_VAR)
    }
  }, [])
  return (
    <div
      ref={ref}
      data-sticky-actions=""
      className={cn(
        'sticky bottom-[calc(var(--spacing-bottom-nav)+env(safe-area-inset-bottom))] z-20 -mx-4 flex gap-2 border-t border-border bg-surface/95 px-4 py-3 backdrop-blur-sm sm:mx-0 sm:rounded-card sm:border md:bottom-4',
        className,
      )}
    >
      {children}
    </div>
  )
}
