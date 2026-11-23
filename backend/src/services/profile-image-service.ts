import { randomBytes } from 'node:crypto'
import type { Types } from 'mongoose'
import { processProfileImage, type CropFractions, type ProfileImageKind } from '../images/processing.js'
import { ImageStorageError, type ImageStore, type StoredImage } from '../images/storage.js'
import { imageVersion, toPublicUser, UserModel, type PublicUser } from '../models/user.js'
import { HttpError } from '../utils/http-error.js'
import type { Logger } from '../utils/logger.js'

/** Every object of a user lives under this prefix, so deleting the account can remove them all. */
export const userImagePrefix = (userId: Types.ObjectId) => `users/${userId.toString()}/`

const newImageKey = (userId: Types.ObjectId, kind: ProfileImageKind) => `${userImagePrefix(userId)}${kind}-${randomBytes(12).toString('hex')}.webp`

export const STORAGE_UNAVAILABLE = () =>
  new HttpError(503, 'IMAGE_STORAGE_UNAVAILABLE', 'Photos can’t be saved or loaded right now. Please try again in a moment.', { retryAfterSeconds: 30 })

const UNAUTHENTICATED = () => new HttpError(401, 'UNAUTHENTICATED', 'Please log in to continue.')

export interface ImageDependencies {
  store: ImageStore
  logger: Logger
  /** The request's id (X-Request-Id), so a failure in the logs can be matched to the browser's request. */
  requestId?: string
}

/**
 * Runs a storage call; if storage fails, logs why (ImageStorageError.failure: operation, category,
 * Cloudinary status, safe code and sanitized message, duration) and answers with the generic 503.
 * Nothing about Cloudinary reaches the client.
 */
async function withStorage<T>(kind: ProfileImageKind, { logger, requestId }: ImageDependencies, operation: () => Promise<T>): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    if (!(error instanceof ImageStorageError)) throw error
    logger.error('Image storage request failed', { requestId, kind, ...error.failure })
    throw STORAGE_UNAVAILABLE()
  }
}

/** Removing a replaced or deleted file must not fail the request: the database no longer points to it. */
async function deleteQuietly(key: string, { store, logger, requestId }: ImageDependencies): Promise<void> {
  try {
    await store.delete(key)
  } catch (error) {
    // The key contains only the user id and a random part.
    const failure = error instanceof ImageStorageError ? error.failure : { error }
    logger.warn('Could not delete a replaced profile image; it is orphaned in storage', { requestId, key, ...failure })
  }
}

/**
 * Processes the upload, stores it under a new key, points the user at it, then deletes the file it
 * replaces. The database update returns the previous reference atomically, so two uploads racing
 * each other never leave a file behind: each deletes exactly what it replaced.
 */
export async function setProfileImage(
  userId: Types.ObjectId,
  onboardingCompleted: boolean,
  kind: ProfileImageKind,
  input: Uint8Array,
  crop: CropFractions | undefined,
  dependencies: ImageDependencies,
): Promise<PublicUser> {
  const output = await processProfileImage(kind, input, crop)
  const key = newImageKey(userId, kind)
  await withStorage(kind, dependencies, () => dependencies.store.put(key, output, 'image/webp'))

  let previous
  try {
    previous = await UserModel.findOneAndUpdate({ _id: userId }, { $set: { [kind]: { key, updatedAt: new Date() } } }, { returnDocument: 'before', runValidators: true }).lean()
  } catch (error) {
    await deleteQuietly(key, dependencies)
    throw error
  }
  if (!previous) {
    // The account was deleted meanwhile.
    await deleteQuietly(key, dependencies)
    throw UNAUTHENTICATED()
  }
  const replaced = previous[kind]?.key
  if (replaced && replaced !== key) await deleteQuietly(replaced, dependencies)
  return toPublicUser({ ...previous, [kind]: { key, updatedAt: new Date() } }, onboardingCompleted)
}

/** Clears the reference first, then deletes the file. Idempotent: removing nothing succeeds. */
export async function removeProfileImage(
  userId: Types.ObjectId,
  onboardingCompleted: boolean,
  kind: ProfileImageKind,
  dependencies: ImageDependencies,
): Promise<PublicUser> {
  const previous = await UserModel.findOneAndUpdate({ _id: userId }, { $unset: { [kind]: 1 } }, { returnDocument: 'before' }).lean()
  if (!previous) throw UNAUTHENTICATED()
  const removed = previous[kind]?.key
  if (removed) await deleteQuietly(removed, dependencies)
  return toPublicUser({ ...previous, [kind]: undefined }, onboardingCompleted)
}

/**
 * The signed-in user's own image. `version` must be the one in their current URL: an old URL
 * (a replaced or removed image) answers 404 rather than another image.
 */
export async function readProfileImage(userId: Types.ObjectId, kind: ProfileImageKind, version: string, dependencies: ImageDependencies): Promise<StoredImage> {
  const user = await UserModel.findById(userId).select({ [kind]: 1 }).lean()
  const ref = user?.[kind]
  if (!ref || imageVersion(ref.key) !== version) throw new HttpError(404, 'IMAGE_NOT_FOUND', 'This image no longer exists.')
  const image = await withStorage(kind, dependencies, () => dependencies.store.get(ref.key))
  if (!image) throw new HttpError(404, 'IMAGE_NOT_FOUND', 'This image no longer exists.')
  return image
}
