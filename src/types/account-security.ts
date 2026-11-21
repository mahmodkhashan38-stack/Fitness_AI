/** A login session of the signed-in user (FIT-16). */
export interface SessionInfo {
  id: string
  /** e.g. "Chrome on Windows"; null when unknown (older sessions, unrecognised browsers). */
  device: string | null
  createdAt: string
  /** null for older sessions not used since FIT-16. */
  lastActiveAt: string | null
  current: boolean
}

export interface PasswordChangeValues {
  currentPassword: string
  newPassword: string
}

export type PasswordChangeField = keyof PasswordChangeValues
