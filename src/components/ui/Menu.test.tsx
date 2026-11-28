import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import Menu from '@/components/ui/Menu'

function setup() {
  const edit = vi.fn()
  const remove = vi.fn()
  render(
    <>
      <Menu
        label="Actions for Push Day"
        icon={<span>⋮</span>}
        items={[
          { id: 'edit', label: 'Edit', onSelect: edit },
          { id: 'archive', label: 'Archive', disabled: true, onSelect: vi.fn() },
          { id: 'delete', label: 'Delete', destructive: true, onSelect: remove },
        ]}
      />
      <button type="button">Outside</button>
    </>,
  )
  return { edit, remove, trigger: screen.getByRole('button', { name: 'Actions for Push Day' }) }
}
const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key })

describe('Menu', () => {
  it('is a menu button: closed by default, opens on click with the first item focused', () => {
    const { trigger } = setup()
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('menu', { name: 'Actions for Push Day' })).toBeTruthy()
    expect(trigger.getAttribute('aria-controls')).toBe(screen.getByRole('menu').id)
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Edit' }))
  })

  it('moves with the arrow keys, Home and End, skipping disabled items and wrapping', () => {
    const { trigger } = setup()
    trigger.focus()
    press('ArrowDown')
    expect(document.activeElement?.textContent).toBe('Edit')
    press('ArrowDown')
    expect(document.activeElement?.textContent).toBe('Delete')
    press('ArrowDown')
    expect(document.activeElement?.textContent).toBe('Edit')
    press('ArrowUp')
    expect(document.activeElement?.textContent).toBe('Delete')
    press('Home')
    expect(document.activeElement?.textContent).toBe('Edit')
    press('End')
    expect(document.activeElement?.textContent).toBe('Delete')
  })

  it('opens on the last item with ArrowUp, and closes on Escape with focus back on the trigger', () => {
    const { trigger } = setup()
    trigger.focus()
    press('ArrowUp')
    expect(document.activeElement?.textContent).toBe('Delete')
    press('Escape')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('choosing an item closes the menu, returns focus to the trigger and runs the action', () => {
    const { trigger, remove } = setup()
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    expect(remove).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('disabled items do nothing; an outside click and Tab close the menu', () => {
    const { trigger, edit } = setup()
    fireEvent.click(trigger)
    const archive = screen.getByRole('menuitem', { name: 'Archive' })
    expect(archive.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(archive)
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Outside' }))
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(trigger)
    press('Tab')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(edit).not.toHaveBeenCalled()
  })
})
