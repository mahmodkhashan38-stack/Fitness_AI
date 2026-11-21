import { describe, expect, it } from 'vitest'
import type { WeightEntry } from '@/types/weight'
import { describeChange, formatEntryDate, localDate, sortEntries, summarise, toWeightEntryInput, validateWeightEntry } from '@/utils/weight'

const entry = (date: string, weightKg: number): WeightEntry => ({ id: date, date, weightKg, createdAt: '', updatedAt: '' })

describe('weight history utilities (FIT-16)', () => {
  it('uses the local calendar day, not the UTC one', () => {
    // 23:30 local on 21 Nov stays 21 Nov wherever the test runs.
    expect(localDate(new Date(2026, 10, 21, 23, 30))).toBe('2026-11-21')
    expect(localDate(new Date(2026, 0, 5, 0, 5))).toBe('2026-01-05')
  })

  it('formats a calendar day without shifting it by time zone', () => {
    expect(formatEntryDate('2026-11-03')).toMatch(/3/)
    expect(formatEntryDate('2026-11-03')).toMatch(/2026/)
    expect(formatEntryDate('2026-01-01')).toMatch(/2026/)
  })

  it.each([
    [{ date: '', weightKg: '70' }, { date: 'Enter a date.' }],
    [{ date: '03/11/2026', weightKg: '70' }, { date: 'Enter a valid date.' }],
    [{ date: '1899-12-31', weightKg: '70' }, { date: 'Enter a date after 1900.' }],
    [{ date: '2026-11-22', weightKg: '70' }, { date: 'The date can’t be in the future.' }],
    [{ date: '2026-11-21', weightKg: '' }, { weightKg: 'Enter your weight in kilograms.' }],
    [{ date: '2026-11-21', weightKg: 'abc' }, { weightKg: 'Enter your weight in kilograms.' }],
    [{ date: '2026-11-21', weightKg: '29.9' }, { weightKg: 'Weight must be between 30 and 300 kg.' }],
    [{ date: '2026-11-21', weightKg: '300.1' }, { weightKg: 'Weight must be between 30 and 300 kg.' }],
    [{ date: '2026-11-21', weightKg: '72,5' }, {}],
    [{ date: '1900-01-01', weightKg: '30' }, {}],
  ])('validates %j like the API', (values, errors) => {
    expect(validateWeightEntry(values, '2026-11-21')).toEqual(errors)
  })

  it('converts to the API input with 0.1 kg precision (comma or dot)', () => {
    expect(toWeightEntryInput({ date: '2026-11-21', weightKg: '72,46' })).toEqual({ date: '2026-11-21', weightKg: 72.5 })
  })

  it('sorts newest first and summarises the change since the oldest entry shown', () => {
    const entries = sortEntries([entry('2026-10-12', 74), entry('2026-11-03', 72.5), entry('2026-10-30', 73.1)])
    expect(entries.map((e) => e.date)).toEqual(['2026-11-03', '2026-10-30', '2026-10-12'])
    const summary = summarise(entries)!
    expect(summary).toMatchObject({ latest: { weightKg: 72.5 }, earliest: { weightKg: 74 }, change: -1.5 })
    expect(describeChange(summary)).toMatch(/^1\.5 kg less than on /)
    expect(describeChange(summarise([entry('2026-11-03', 75), entry('2026-10-12', 74.6)])!)).toMatch(/^0\.4 kg more than on /)
    expect(describeChange(summarise([entry('2026-11-03', 70), entry('2026-10-12', 70)])!)).toMatch(/^The same as on /)
    expect(describeChange(summarise([entry('2026-11-03', 70)])!)).toBeNull()
    expect(summarise([])).toBeNull()
  })
})
