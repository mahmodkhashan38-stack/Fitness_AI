import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import StickyActionBar from './StickyActionBar'

describe('StickyActionBar', () => {
  it('publishes its height for the page scroll padding and removes it when it goes away', () => {
    const root = document.documentElement
    const { container, unmount } = render(
      <StickyActionBar className="flex-col">
        <button type="button">Save</button>
      </StickyActionBar>,
    )
    const bar = container.querySelector('[data-sticky-actions]')
    expect(bar?.className).toMatch(/(^| )sticky( |$)/)
    expect(bar?.className).toContain('flex-col')
    expect(root.style.getPropertyValue('--sticky-actions-height')).toMatch(/^\d+px$/)
    unmount()
    expect(root.style.getPropertyValue('--sticky-actions-height')).toBe('')
  })
})
