import type { ProfileImageKind } from '@/types/profile-images'

/** Mirrors the API (backend/src/images/processing.ts). */
export const PROFILE_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const
export const PROFILE_IMAGE_ACCEPT = PROFILE_IMAGE_TYPES.join(',')
export const PROFILE_IMAGE_MAX_BYTES = 10 * 1024 * 1024

export const PROFILE_IMAGE_SPECS: Record<ProfileImageKind, { aspect: number; minWidth: number; minHeight: number; label: string }> = {
  avatar: { aspect: 1, minWidth: 128, minHeight: 128, label: 'profile photo' },
  cover: { aspect: 3, minWidth: 600, minHeight: 200, label: 'cover image' },
}

export const PROFILE_IMAGE_MESSAGES = {
  type: 'Choose a JPG, PNG or WebP image.',
  size: 'Choose an image smaller than 10 MB.',
  unreadable: 'This image couldn’t be opened. Choose a different JPG, PNG or WebP file.',
} as const
