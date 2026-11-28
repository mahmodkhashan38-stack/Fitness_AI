import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { cn } from '@/utils/cn'

export interface MenuItem {
  id: string
  label: string
  icon?: ReactNode
  /** Styled as a destructive action (e.g. Delete). */
  destructive?: boolean
  disabled?: boolean
  onSelect: () => void
}

export interface MenuProps {
  /** Accessible name of the trigger, e.g. "Actions for Push Day". */
  label: string
  /** Trigger content (usually an icon). */
  icon: ReactNode
  items: readonly MenuItem[]
  align?: 'start' | 'end'
  className?: string
}

/**
 * An accessible menu button (WAI-ARIA menu button pattern, FIT-35): the trigger has
 * aria-haspopup/aria-expanded; the menu uses role="menu" with roving focus. Enter, Space or
 * ArrowDown open it on the first item, ArrowUp on the last; ArrowUp/Down, Home and End move;
 * Escape closes and returns focus to the trigger; Tab or an outside click closes it. Choosing an
 * item closes the menu, returns focus to the trigger (so a dialog it opens restores focus there),
 * then runs the item's action.
 */
function Menu({ label, icon, items, align = 'end', className }: MenuProps) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const menuId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([])
  const enabled = items.map((item, index) => (item.disabled ? -1 : index)).filter((index) => index >= 0)

  useEffect(() => {
    if (open) itemRefs.current[active]?.focus()
  }, [open, active])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  const openAt = (position: 'first' | 'last') => {
    if (enabled.length === 0) return
    setActive(position === 'first' ? enabled[0]! : enabled[enabled.length - 1]!)
    setOpen(true)
  }
  const close = (focusTrigger: boolean) => {
    setOpen(false)
    if (focusTrigger) triggerRef.current?.focus()
  }
  const move = (step: 1 | -1) => {
    const position = enabled.indexOf(active)
    setActive(enabled[(position + step + enabled.length) % enabled.length]!)
  }

  const onTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      openAt('first')
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      openAt('last')
    }
  }

  const onMenuKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const keys: Record<string, () => void> = {
      ArrowDown: () => move(1),
      ArrowUp: () => move(-1),
      Home: () => setActive(enabled[0]!),
      End: () => setActive(enabled[enabled.length - 1]!),
      Escape: () => close(true),
    }
    if (event.key === 'Tab') {
      close(false)
      return
    }
    const action = keys[event.key]
    if (!action) return
    event.preventDefault()
    event.stopPropagation()
    action()
  }

  const choose = (item: MenuItem) => {
    if (item.disabled) return
    close(true)
    item.onSelect()
  }

  return (
    <div ref={rootRef} className={cn('relative inline-flex', className)}>
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => (open ? close(false) : openAt('first'))}
        onKeyDown={onTriggerKeyDown}
        className="focus-ring flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-control text-foreground-muted transition-colors hover:bg-hover hover:text-foreground [&_svg]:size-5"
      >
        {icon}
      </button>
      {open && (
        <ul
          id={menuId}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKeyDown}
          className={cn(
            'absolute top-full z-40 mt-1 flex w-52 max-w-[calc(100vw-2rem)] flex-col gap-0.5 rounded-card border border-border bg-surface p-1.5 text-foreground shadow-elevated',
            align === 'end' ? 'right-0' : 'left-0',
          )}
        >
          {items.map((item, index) => (
            <li key={item.id} role="none">
              <button
                ref={(element) => {
                  itemRefs.current[index] = element
                }}
                type="button"
                role="menuitem"
                tabIndex={index === active ? 0 : -1}
                aria-disabled={item.disabled || undefined}
                onClick={() => choose(item)}
                onMouseEnter={() => !item.disabled && setActive(index)}
                className={cn(
                  'focus-ring flex h-11 w-full cursor-pointer items-center gap-3 rounded-control px-2.5 text-left text-label transition-colors [&_svg]:size-[1.125rem]',
                  item.disabled ? 'cursor-not-allowed text-disabled-foreground' : item.destructive ? 'text-danger hover:bg-danger-subtle' : 'hover:bg-hover',
                )}
              >
                {item.icon && (
                  <span aria-hidden="true" className={cn('flex', !item.destructive && 'text-foreground-muted')}>
                    {item.icon}
                  </span>
                )}
                {item.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export default Menu
