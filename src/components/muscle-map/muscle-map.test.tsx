import { fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { BODY_PATHS, MUSCLE_PATHS } from '@/components/muscle-map/anatomy'
import MuscleDiagram from '@/components/muscle-map/MuscleDiagram'
import MuscleGroupCard from '@/components/muscle-map/MuscleGroupCard'
import MuscleLegend from '@/components/muscle-map/MuscleLegend'
import MuscleMap from '@/components/muscle-map/MuscleMap'
import MuscleSelector from '@/components/muscle-map/MuscleSelector'
import { EXERCISE_CATALOG, MUSCLE_GROUPS, MUSCLES, type Muscle } from '@/constants/exercise-catalog'
import { describeMuscles, MUSCLE_GROUP_LABELS, MUSCLE_GROUP_MUSCLES } from '@/constants/muscles'

const states = (root: ParentNode) =>
  Object.fromEntries([...root.querySelectorAll('path[data-muscle]')].map((path) => [path.getAttribute('data-muscle'), path.getAttribute('data-state')]))

describe('anatomy artwork (FIT-32)', () => {
  it('draws every one of the 23 catalog muscles in at least one view, and nothing else', () => {
    const drawn = new Set([...MUSCLE_PATHS.front.keys(), ...MUSCLE_PATHS.back.keys()])
    expect([...drawn].sort()).toEqual([...MUSCLES].sort())
    expect(MUSCLES).toHaveLength(23)
  })

  it('draws the muscles both views share consistently', () => {
    const shared = [...MUSCLE_PATHS.front.keys()].filter((muscle) => MUSCLE_PATHS.back.has(muscle))
    expect(shared.sort()).toEqual(['adductors', 'brachioradialis', 'calves', 'forearm-flexors', 'lats', 'obliques', 'side-delts', 'traps', 'triceps'])
    // The side delts are the same shape seen from both sides.
    expect(MUSCLE_PATHS.front.get('side-delts')).toBe(MUSCLE_PATHS.back.get('side-delts'))
  })

  it('produces finite, mirrored path data inside the view box', () => {
    for (const d of [...BODY_PATHS, ...MUSCLE_PATHS.front.values(), ...MUSCLE_PATHS.back.values()]) {
      expect(d).toMatch(/^M[\d.]+ [\d.]+C/)
      expect(d).not.toMatch(/NaN|Infinity|-\d/)
      const numbers = d.match(/[\d.]+/g)!.map(Number)
      expect(Math.max(...numbers)).toBeLessThanOrEqual(432)
    }
    // Both halves: every muscle path has an even number of closed shapes.
    for (const d of MUSCLE_PATHS.front.values()) expect((d.match(/Z/g) ?? []).length % 2).toBe(0)
  })

  it('keeps every curve close to its outline (no spline overshoot, e.g. along the centre line)', () => {
    for (const d of [...BODY_PATHS, ...MUSCLE_PATHS.front.values(), ...MUSCLE_PATHS.back.values()]) {
      for (const shape of d.split('Z').filter(Boolean)) {
        const numbers = shape.match(/[\d.]+/g)!.map(Number)
        const points = Array.from({ length: numbers.length / 2 }, (_, i) => [numbers[2 * i]!, numbers[2 * i + 1]!] as const)
        // Anchors: the move-to point and every third point after it; the rest are control points.
        const anchors = points.filter((_, i) => i % 3 === 0)
        const [minX, maxX] = [Math.min(...anchors.map((p) => p[0])), Math.max(...anchors.map((p) => p[0]))]
        const [minY, maxY] = [Math.min(...anchors.map((p) => p[1])), Math.max(...anchors.map((p) => p[1]))]
        for (const [x, y] of points) {
          expect(x).toBeGreaterThanOrEqual(minX - 6)
          expect(x).toBeLessThanOrEqual(maxX + 6)
          expect(y).toBeGreaterThanOrEqual(minY - 6)
          expect(y).toBeLessThanOrEqual(maxY + 6)
        }
      }
    }
  })

  it('keeps mirrored halves on their own side of the centre line', () => {
    for (const [muscle, d] of [...MUSCLE_PATHS.front, ...MUSCLE_PATHS.back]) {
      const shapes = d.split('Z').filter(Boolean)
      if (shapes.length === 1) continue // one symmetric shape across the centre (back traps)
      for (const shape of shapes) {
        const xs = shape.match(/[\d.]+/g)!.map(Number).filter((_, i) => i % 2 === 0)
        const left = xs.filter((x) => x < 100).length >= xs.length / 2
        for (const x of xs) expect(left ? x : 200 - x, muscle).toBeLessThanOrEqual(100.5)
      }
    }
  })

  it('uses only local SVG: no image elements, external references or URLs', () => {
    const { container } = render(<MuscleMap primary={['chest']} secondary={['triceps']} />)
    expect(container.querySelector('image, use, foreignObject')).toBeNull()
    expect(container.innerHTML).not.toMatch(/https?:|xlink:href|href=/)
  })
})

describe('muscle states (FIT-32)', () => {
  it('marks primary, secondary and inactive muscles, primary winning over secondary', () => {
    const { container } = render(<MuscleDiagram view="front" primary={['chest']} secondary={['triceps', 'chest', 'front-delts']} />)
    const s = states(container)
    expect(s.chest).toBe('primary')
    expect(s.triceps).toBe('secondary')
    expect(s['front-delts']).toBe('secondary')
    expect(s.abs).toBe('inactive')
  })

  it('shows secondary muscles with a stripe pattern, not only another shade', () => {
    const { container } = render(<MuscleDiagram view="back" primary={['lats']} secondary={['upper-back']} />)
    const upperBack = container.querySelector('path[data-muscle="upper-back"]')!
    const fill = upperBack.getAttribute('fill')!
    expect(fill).toMatch(/^url\(#muscle-stripes-[A-Za-z0-9_-]+\)$/)
    const pattern = container.querySelector(`pattern${fill.slice(4, -1)}`)!
    expect(pattern.querySelectorAll('rect')).toHaveLength(2)
    expect(container.querySelector('path[data-muscle="lats"]')!.getAttribute('fill')).toBeNull()
    expect(container.querySelector('path[data-muscle="lats"]')!.getAttribute('class')).toContain('fill-muscle-primary')
  })

  it('outlines the selected muscle on a halo, above the other muscles', () => {
    const { container } = render(<MuscleDiagram view="front" primary={['chest']} selected="chest" />)
    const overlay = container.querySelector('g[data-selected="chest"]')!
    expect(overlay.querySelectorAll('path')).toHaveLength(2)
    expect(overlay.querySelector('.stroke-muscle-halo')).not.toBeNull()
    expect(overlay.querySelector('.stroke-muscle-selected')).not.toBeNull()
    expect(container.querySelector('svg')!.lastElementChild).toBe(overlay)
    expect(container.querySelector('path[data-muscle="chest"]')!.getAttribute('data-state')).toBe('primary')
  })

  it('draws no selection for a muscle not in the view', () => {
    const { container } = render(<MuscleDiagram view="front" selected="glutes" />)
    expect(container.querySelector('[data-selected]')).toBeNull()
  })
})

describe('multiple diagrams on one page (FIT-32)', () => {
  it('never repeats an id, and every pattern reference resolves inside its own diagram', () => {
    const { container } = render(
      <>
        {EXERCISE_CATALOG.slice(0, 6).map((exercise) => (
          <MuscleMap key={exercise.id} primary={exercise.primaryMuscles} secondary={exercise.secondaryMuscles} />
        ))}
        <MuscleLegend showSelected />
        <MuscleLegend />
      </>,
    )
    const ids = [...container.querySelectorAll('[id]')].map((element) => element.id)
    expect(ids.length).toBeGreaterThan(12)
    expect(new Set(ids).size).toBe(ids.length)
    for (const element of container.querySelectorAll('[fill^="url("]')) {
      const id = element.getAttribute('fill')!.slice(5, -1)
      expect(element.closest('svg')!.querySelector(`[id="${id}"]`)).not.toBeNull()
    }
  })
})

describe('accessible descriptions (FIT-32)', () => {
  it('describes an exercise diagram as one image with its primary and secondary muscles', () => {
    render(<MuscleMap primary={['chest']} secondary={['front-delts', 'triceps']} />)
    const image = screen.getByRole('img', { name: 'Primary: Chest. Secondary: Front delts and Triceps.' })
    expect(within(image).queryAllByRole('img')).toHaveLength(0)
    for (const svg of image.querySelectorAll('svg')) expect(svg.getAttribute('aria-hidden')).toBe('true')
  })

  it('formats the description for one, two and many muscles', () => {
    expect(describeMuscles(['quads', 'glutes'], ['adductors', 'hamstrings', 'lower-back'])).toBe('Primary: Quads and Glutes. Secondary: Adductors, Hamstrings and Lower back.')
    expect(describeMuscles(['triceps'])).toBe('Primary: Triceps.')
  })

  it('makes a diagram decorative when the label is null', () => {
    const { container } = render(<MuscleMap primary={['abs']} label={null} />)
    expect(container.querySelector('[role="img"]')).toBeNull()
    expect(container.querySelector('[aria-label]')).toBeNull()
  })

  it('provides a legend that names all four states', () => {
    render(<MuscleLegend showSelected />)
    const legend = screen.getByRole('list', { name: 'Diagram key' })
    expect(within(legend).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Primary',
      'Secondary (striped)',
      'Not worked',
      'Selected (outlined)',
    ])
  })
})

describe('all catalog exercises and groups (FIT-32)', () => {
  it('renders all 80 exercises with their catalog muscles in the right states', () => {
    expect(EXERCISE_CATALOG).toHaveLength(80)
    for (const exercise of EXERCISE_CATALOG) {
      const { container, unmount } = render(<MuscleMap primary={exercise.primaryMuscles} secondary={exercise.secondaryMuscles} />)
      const [front, back] = [...container.querySelectorAll('svg')]
      const seen = { ...states(back!), ...states(front!) }
      for (const muscle of exercise.primaryMuscles) expect(seen[muscle], `${exercise.id} ${muscle}`).toBe('primary')
      for (const muscle of exercise.secondaryMuscles.filter((m) => !exercise.primaryMuscles.includes(m))) {
        expect(seen[muscle], `${exercise.id} ${muscle}`).toBe('secondary')
      }
      expect(container.querySelector('[role="img"]')!.getAttribute('aria-label')).toBe(describeMuscles(exercise.primaryMuscles, exercise.secondaryMuscles))
      unmount()
    }
  })

  it('maps each of the 8 groups to muscles that are primary in that group', () => {
    expect(Object.keys(MUSCLE_GROUP_MUSCLES).sort()).toEqual([...MUSCLE_GROUPS].sort())
    for (const group of MUSCLE_GROUPS) {
      const primaries = new Set(EXERCISE_CATALOG.filter((exercise) => exercise.group === group).flatMap((exercise) => exercise.primaryMuscles))
      for (const muscle of MUSCLE_GROUP_MUSCLES[group]) expect(primaries.has(muscle), `${group}: ${muscle}`).toBe(true)
    }
  })

  it('renders all 8 group cards as buttons named by their text, with decorative thumbnails', () => {
    render(
      <>
        {MUSCLE_GROUPS.map((group) => (
          <MuscleGroupCard key={group} group={group} />
        ))}
      </>,
    )
    const buttons = screen.getAllByRole('button')
    expect(buttons).toHaveLength(8)
    for (const [index, group] of MUSCLE_GROUPS.entries()) {
      const button = buttons[index]!
      expect(button.textContent).toContain(MUSCLE_GROUP_LABELS[group])
      expect(button.textContent).toContain('10 exercises')
      expect(button.querySelectorAll('svg[aria-hidden="true"]').length).toBeGreaterThanOrEqual(2)
      expect(within(button).queryAllByRole('img')).toHaveLength(0)
      expect(button.hasAttribute('aria-pressed')).toBe(false)
      const highlighted = new Set([...button.querySelectorAll('path[data-state="primary"]')].map((path) => path.getAttribute('data-muscle')))
      expect([...highlighted].sort()).toEqual([...MUSCLE_GROUP_MUSCLES[group]].sort())
    }
  })

  it('works as a toggle button when selectable', () => {
    function Picker() {
      const [selected, setSelected] = useState<string | null>(null)
      return <MuscleGroupCard group="legs" selected={selected === 'legs'} onSelect={(group) => setSelected(selected === group ? null : group)} />
    }
    render(<Picker />)
    const card = screen.getByRole('button', { name: /Legs/ })
    expect(card.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(card)
    expect(card.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(card)
    expect(card.getAttribute('aria-pressed')).toBe('false')
  })
})

describe('MuscleSelector keyboard and selection semantics (FIT-32)', () => {
  function Harness({ onChange }: { onChange?: (muscle: Muscle | null) => void }) {
    const [value, setValue] = useState<Muscle | null>(null)
    return (
      <MuscleSelector
        label="Muscle"
        value={value}
        onChange={(muscle) => {
          setValue(muscle)
          onChange?.(muscle)
        }}
      />
    )
  }
  const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key })

  it('is a single tab stop: one listbox with 23 options; the diagrams are not focusable', () => {
    const { container } = render(<Harness />)
    const listbox = screen.getByRole('listbox', { name: 'Muscle' })
    expect(screen.getAllByRole('option')).toHaveLength(23)
    const tabbable = container.querySelectorAll('[tabindex]:not([tabindex="-1"]), button, a[href], input')
    expect([...tabbable]).toEqual([listbox])
    for (const svg of container.querySelectorAll('svg')) expect(svg.getAttribute('aria-hidden')).toBe('true')
  })

  it('moves with the arrow keys, Home and End, and selects with Enter or Space', () => {
    const onChange = vi.fn()
    const { container } = render(<Harness onChange={onChange} />)
    const listbox = screen.getByRole('listbox')
    listbox.focus()
    fireEvent.focus(listbox)
    const active = () => document.getElementById(listbox.getAttribute('aria-activedescendant')!)!.textContent
    expect(active()).toBe('Upper chest')
    press('ArrowRight')
    press('ArrowDown')
    expect(active()).toBe('Front delts')
    press('ArrowUp')
    expect(active()).toBe('Chest')
    press('End')
    expect(active()).toBe('Calves')
    press('ArrowDown')
    expect(active()).toBe('Calves')
    press('Home')
    expect(active()).toBe('Upper chest')
    press('ArrowRight')
    press('Enter')
    expect(onChange).toHaveBeenLastCalledWith('chest')
    expect(screen.getByRole('option', { name: 'Chest' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getAllByRole('option', { selected: true })).toHaveLength(1)
    // The diagram follows: an outline on the selected muscle, a dashed ring at the keyboard position.
    expect(container.querySelector('g[data-selected="chest"]')).not.toBeNull()
    expect(container.querySelector('path[data-active="chest"]')).not.toBeNull()
    press(' ')
    expect(onChange).toHaveBeenLastCalledWith(null)
    expect(screen.queryAllByRole('option', { selected: true })).toHaveLength(0)
  })

  it('selects by clicking a muscle on the diagram or an option', () => {
    const onChange = vi.fn()
    const { container } = render(<Harness onChange={onChange} />)
    fireEvent.click(container.querySelector('svg[data-view="back"] path[data-muscle="glutes"]')!)
    expect(onChange).toHaveBeenLastCalledWith('glutes')
    expect(screen.getByRole('option', { name: 'Glutes' }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(screen.getByRole('option', { name: 'Abs' }))
    expect(onChange).toHaveBeenLastCalledWith('abs')
    expect(container.querySelector('path[data-active]')).toBeNull() // no keyboard ring without focus
  })
})

describe('catalog source of truth in the browser (FIT-32)', () => {
  it('imports only the two import-free catalog files from the backend', () => {
    const sources = import.meta.glob<string>(['/src/**/*.{ts,tsx}', '!/src/**/*.test.{ts,tsx}'], { query: '?raw', import: 'default', eager: true })
    expect(Object.keys(sources).length).toBeGreaterThan(100)
    const imports = Object.entries(sources).flatMap(([file, text]) =>
      [...text.matchAll(/from '(@catalog\/[^']+|[^']*backend\/[^']+)'/g)].map((match) => `${file}: ${match[1]}`),
    )
    expect(imports.sort()).toEqual(['/src/constants/exercise-catalog.ts: @catalog/exercise-catalog-data', '/src/constants/exercise-catalog.ts: @catalog/vocabulary'])
  })
})
