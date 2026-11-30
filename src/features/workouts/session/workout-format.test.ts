import { describe, expect, it } from 'vitest'
import { formatVolume } from '@/features/workouts/session/workout-format'

describe('formatVolume', () => {
  it('shows "—" when no set carried a load, never "0 kg"', () => {
    expect(formatVolume(0)).toBe('—')
    expect(formatVolume(null)).toBe('—')
  })
  it('keeps real volume, including added weight on bodyweight exercises', () => {
    expect(formatVolume(100)).toBe('100 kg')
    expect(formatVolume(1440.5)).toBe('1,440.5 kg')
  })
})
