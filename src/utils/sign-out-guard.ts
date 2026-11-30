/**
 * Checks that run before signing out (FIT-40 follow-up): a feature with data that would be lost
 * (the active workout's unsent changes) registers a guard that asks the user, and can say no.
 * Kept outside React context so AuthProvider can consult it without importing features.
 */
export type SignOutGuard = () => Promise<boolean>

const guards = new Set<SignOutGuard>()

/** Returns the function that removes the guard. */
export function registerSignOutGuard(guard: SignOutGuard): () => void {
  guards.add(guard)
  return () => guards.delete(guard)
}

/** True when every guard lets the sign-out go ahead. */
export async function confirmSignOut(): Promise<boolean> {
  for (const guard of guards) {
    if (!(await guard())) return false
  }
  return true
}

/** Thrown by logout when the user chose to stay signed in; callers just stop, without an error message. */
export class SignOutCancelledError extends Error {
  constructor() {
    super('Sign-out cancelled')
    this.name = 'SignOutCancelledError'
  }
}

export const isSignOutCancelled = (error: unknown): error is SignOutCancelledError => error instanceof SignOutCancelledError
