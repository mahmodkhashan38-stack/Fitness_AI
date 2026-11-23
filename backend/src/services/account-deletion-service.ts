import mongoose from 'mongoose'
import { verifyPassword } from '../auth/password.js'
import { hasLoneSurrogate, type AccountDeletionInput } from '../auth/validation.js'
import { ImageStorageError, type ImageStore } from '../images/storage.js'
import { FitnessProfileModel } from '../models/fitness-profile.js'
import { SessionModel } from '../models/session.js'
import { UserModel } from '../models/user.js'
import { WeightEntryModel } from '../models/weight-entry.js'
import { HttpError } from '../utils/http-error.js'
import type { Logger } from '../utils/logger.js'
import type { AuthenticatedSession } from './auth-service.js'
import { userImagePrefix } from './profile-image-service.js'

const WRONG_PASSWORD = () =>
  new HttpError(400, 'VALIDATION_FAILED', 'Check the highlighted fields and try again.', { fields: { password: 'Your password is incorrect.' } })

/**
 * Deletes the account and everything stored for it: the user, the fitness profile, the weight
 * history and every session (all devices are signed out), in one transaction. Profile images are
 * deleted from storage afterwards; if that fails, the account is still gone and the leftover files
 * (under users/<id>/, reachable by nobody) are logged for cleanup.
 */
export async function deleteAccount(
  auth: AuthenticatedSession,
  input: AccountDeletionInput,
  { store, logger, requestId }: { store: ImageStore | undefined; logger: Logger; requestId?: string },
): Promise<void> {
  const user = await UserModel.findById(auth.userId).select('+passwordHash')
  if (!user) throw new HttpError(401, 'UNAUTHENTICATED', 'Please log in to continue.')
  // No stored password contains a lone surrogate (see hasLoneSurrogate), so such input is simply wrong.
  if (hasLoneSurrogate(input.password) || !(await verifyPassword(user.passwordHash, input.password))) throw WRONG_PASSWORD()

  const userId = user._id
  await mongoose.connection.transaction(async (session) => {
    const deleted = await UserModel.deleteOne({ _id: userId, passwordHash: user.passwordHash }, { session })
    // The password changed between the check and now: let the user try again with the new one.
    if (deleted.deletedCount !== 1) throw WRONG_PASSWORD()
    await FitnessProfileModel.deleteMany({ userId }, { session })
    await WeightEntryModel.deleteMany({ userId }, { session })
    await SessionModel.deleteMany({ userId }, { session })
  })
  logger.info('Account deleted', { userId: userId.toString() })

  if (!store) return
  try {
    await store.deletePrefix(userImagePrefix(userId))
  } catch (error) {
    const failure = error instanceof ImageStorageError ? error.failure : { error }
    logger.error('Account deleted, but its profile images could not be removed from storage', { requestId, prefix: userImagePrefix(userId), ...failure })
  }
}
