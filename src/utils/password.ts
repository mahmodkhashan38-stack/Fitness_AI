import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@/constants/auth'
import type { PasswordChangeField, PasswordChangeValues } from '@/types/account-security'

/**
 * Client-side mirror of the API's password-change rules (FIT-16; the same rules as registration).
 * The API stays authoritative, and only it can tell whether the current password is right.
 */
export function validatePasswordChange(values: PasswordChangeValues, email: string): Partial<Record<PasswordChangeField, string>> {
  const errors: Partial<Record<PasswordChangeField, string>> = {}
  if (values.currentPassword === '') errors.currentPassword = 'Enter your current password.'
  const next = values.newPassword.normalize('NFKC')
  if (values.newPassword === '') errors.newPassword = 'Create a password.'
  else if (next.length < PASSWORD_MIN_LENGTH) errors.newPassword = `Use at least ${PASSWORD_MIN_LENGTH} characters.`
  else if (next.length > PASSWORD_MAX_LENGTH) errors.newPassword = `Use at most ${PASSWORD_MAX_LENGTH} characters.`
  else if (next.trim().toLowerCase() === email.trim().toLowerCase()) errors.newPassword = 'Your password can’t be your email address.'
  else if (values.currentPassword !== '' && next === values.currentPassword.normalize('NFKC')) {
    errors.newPassword = 'Choose a password different from your current one.'
  }
  return errors
}
