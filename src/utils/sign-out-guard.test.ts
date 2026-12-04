import { describe, expect, it } from 'vitest'
import { confirmSignOut, isSignOutCancelled, registerSignOutGuard, SignOutCancelledError } from '@/utils/sign-out-guard'

describe('sign-out guards', () => {
  it('lets the sign-out go ahead only when every registered guard agrees, and stops asking once removed', async () => {
    expect(await confirmSignOut()).toBe(true)
    const calls: string[] = []
    const removeYes = registerSignOutGuard(async () => (calls.push('yes'), true))
    const removeNo = registerSignOutGuard(async () => (calls.push('no'), false))
    expect(await confirmSignOut()).toBe(false)
    expect(calls).toEqual(['yes', 'no'])
    removeNo()
    expect(await confirmSignOut()).toBe(true)
    removeYes()
    expect(isSignOutCancelled(new SignOutCancelledError())).toBe(true)
    expect(isSignOutCancelled(new Error('x'))).toBe(false)
  })
})
