import { describe, expect, it } from 'vitest'
import { APP_LOCALE } from '@/constants/locale'

describe('app locale', () => {
  it('is English, matching the interface language', () => {
    expect(new Intl.DateTimeFormat(APP_LOCALE, { month: 'long', year: 'numeric' }).format(new Date(Date.UTC(2026, 10, 15)))).toBe('November 2026')
  })

  it('is passed to every date and number formatter, so the system language never leaks into English text', () => {
    const sources = import.meta.glob<string>(['/src/**/*.{ts,tsx}', '!/src/**/*.test.{ts,tsx}'], { query: '?raw', import: 'default', eager: true })
    const offenders = Object.entries(sources).flatMap(([file, text]) =>
      [...text.matchAll(/Intl\.\w+\(\s*(?:undefined|\)|\{)|\.toLocale(?:Date|Time)?String\(\s*(?:undefined|\)|\{)/g)].map((match) => `${file}: ${match[0]}`),
    )
    expect(offenders).toEqual([])
  })
})
