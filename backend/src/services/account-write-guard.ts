import type { ClientSession, Types } from 'mongoose'
import { UserModel } from '../models/user.js'
import { HttpError } from '../utils/http-error.js'

/**
 * Protects account deletion against concurrent workout writes (FIT-30, WM-1).
 *
 * The problem: account deletion removes the user and all their documents in one transaction. A
 * request that was authenticated just before could still *create* a workout document (a custom
 * exercise, routine or session) after the deletion's `deleteMany` ran, leaving data that belongs
 * to nobody. Updates are harmless (they match nothing once the documents are gone); creates are not.
 *
 * The fix: every transaction that creates user-owned workout data calls this first, inside the
 * same transaction. It increments a counter on the user's own document, so it and the deletion
 * (which deletes that document) write the same document and MongoDB lets only one of them commit:
 * - deletion first: this finds no user and throws 401, so nothing is created;
 * - this first: the deletion's transaction gets a write conflict, retries after this commits, and
 *   then deletes the new document too.
 * (Mongoose's `connection.transaction()` retries transient write conflicts automatically.)
 */
export async function lockAccountForWrite(userId: Types.ObjectId, session: ClientSession): Promise<void> {
  // `timestamps: false`: the guard is not a change to the account, so `updatedAt` stays as it is.
  const result = await UserModel.updateOne({ _id: userId }, { $inc: { writeGuard: 1 } }, { session, timestamps: false })
  if (result.matchedCount !== 1) throw new HttpError(401, 'UNAUTHENTICATED', 'Please log in to continue.')
}
