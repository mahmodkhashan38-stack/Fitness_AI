import { Schema, model, type HydratedDocument, type Types } from 'mongoose'
import { EMAIL_MAX_LENGTH, NAME_MAX_LENGTH } from '../auth/validation.js'

export interface User {
  _id: Types.ObjectId
  /** Normalised (trimmed, lower-case). Unique. */
  email: string
  /** Argon2id encoded hash. Excluded from queries unless explicitly selected. */
  passwordHash: string
  name: string
  /** Profile photo (small, square). Absent until one is uploaded. */
  avatar?: ProfileImageRef
  /** Profile cover (wide banner). Absent until one is uploaded. */
  cover?: ProfileImageRef
  /**
   * Internal write-guard counter (FIT-30): transactions that create workout data increment it first,
   * so they conflict with a concurrent account deletion instead of leaving orphaned documents (see
   * services/account-write-guard.ts). Never returned by the API; absent until the first such write.
   */
  writeGuard?: number
  createdAt: Date
  updatedAt: Date
}

/** Where a profile image is stored. The file itself is in object storage, never in MongoDB. */
export interface ProfileImageRef {
  /** Object key, e.g. users/<user id>/avatar-<random>.webp. A new upload always gets a new key. */
  key: string
  updatedAt: Date
}

const imageRefSchema = new Schema<ProfileImageRef>(
  {
    key: { type: String, required: true, maxlength: 200 },
    updatedAt: { type: Date, required: true },
  },
  { _id: false, strict: 'throw' },
)

const userSchema = new Schema<User>(
  {
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: EMAIL_MAX_LENGTH },
    passwordHash: { type: String, required: true, select: false },
    name: { type: String, required: true, trim: true, maxlength: NAME_MAX_LENGTH },
    avatar: { type: imageRefSchema, required: false },
    cover: { type: imageRefSchema, required: false },
    writeGuard: { type: Number, select: false },
  },
  { timestamps: true, strict: 'throw' },
)

// The unique index (not an application check) is what prevents duplicate accounts,
// including two registrations racing each other.
userSchema.index({ email: 1 }, { unique: true })

export const UserModel = model<User>('User', userSchema)
export type UserDocument = HydratedDocument<User>

/** The only shape of a user that leaves the API. */
export interface PublicUser {
  id: string
  email: string
  name: string
  createdAt: string
  /** False for accounts created before FIT-12 that have no fitness profile yet (the app then asks for it). */
  onboardingCompleted: boolean
  /** Same-origin URL of the profile photo, or null for the default silhouette. Changes with every upload. */
  avatarUrl: string | null
  /** Same-origin URL of the profile cover, or null for the default cover. Changes with every upload. */
  coverUrl: string | null
}

/** The random part of an image key: the URL's version, so a replaced image is never served from a cache. */
export function imageVersion(key: string): string {
  return /-([0-9a-f]+)\.webp$/.exec(key)?.[1] ?? ''
}

const imageUrl = (kind: 'avatar' | 'cover', ref: ProfileImageRef | undefined) =>
  ref ? `/api/users/me/images/${kind}?v=${imageVersion(ref.key)}` : null

export function toPublicUser(
  user: Pick<User, '_id' | 'email' | 'name' | 'createdAt' | 'avatar' | 'cover'>,
  onboardingCompleted: boolean,
): PublicUser {
  return {
    id: user._id.toString(),
    email: user.email,
    name: user.name,
    createdAt: user.createdAt.toISOString(),
    onboardingCompleted,
    avatarUrl: imageUrl('avatar', user.avatar),
    coverUrl: imageUrl('cover', user.cover),
  }
}
