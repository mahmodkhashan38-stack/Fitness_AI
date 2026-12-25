import mongoose, { Types } from 'mongoose'
import { SESSION_TTL_MS } from '../auth/cookies.js'
import { hashPassword, needsRehash, verifyAgainstDummyHash, verifyPassword } from '../auth/password.js'
import { generateSessionToken, hashSessionToken, isWellFormedSessionToken } from '../auth/session-token.js'
import type { LoginInput, PasswordChangeInput, ProfileUpdateInput, RegistrationInput } from '../auth/validation.js'
import { FitnessProfileModel } from '../models/fitness-profile.js'
import { SessionModel } from '../models/session.js'
import { toPublicUser, UserModel, type PublicUser } from '../models/user.js'
import { HttpError } from '../utils/http-error.js'
import { isDuplicateKeyError } from '../utils/mongo-errors.js'
import { utcToday } from '../weight/dates.js'
import { hasFitnessProfile } from './fitness-profile-service.js'
import { recordWeight } from './weight-entry-service.js'

export interface SessionResult {
  user: PublicUser
  /** Raw token for the cookie. Never stored or logged. */
  token: string
  /** When the new session ends (fixed lifetime, FIT-51: lets the app know offline whether it may still be valid). */
  expiresAt: Date
}

/** Same response for unknown email and wrong password, so login never reveals which accounts exist. */
export const INVALID_CREDENTIALS_MESSAGE = 'Email or password is incorrect.'

/** How often a session's lastActiveAt is refreshed (FIT-16): coarse on purpose, to avoid a write per request. */
export const LAST_ACTIVE_RESOLUTION_MS = 5 * 60_000

async function createSession(userId: Types.ObjectId, device: string | undefined, dbSession?: mongoose.ClientSession): Promise<{ token: string; expiresAt: Date }> {
  const token = generateSessionToken()
  const now = new Date()
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS)
  await SessionModel.create(
    [{ tokenHash: hashSessionToken(token), userId, expiresAt, lastActiveAt: now, ...(device ? { device } : {}) }],
    dbSession ? { session: dbSession } : {},
  )
  return { token, expiresAt }
}

/** Deletes the session behind a cookie value, if any. Used on logout and before issuing a new session. */
export async function endSession(token: string | undefined): Promise<void> {
  if (!token || !isWellFormedSessionToken(token)) return
  await SessionModel.deleteOne({ tokenHash: hashSessionToken(token) })
}

/**
 * Creates the account and its fitness profile atomically (FIT-12): both documents are written in
 * one MongoDB transaction, so a failure at any point (duplicate email, validation, lost connection)
 * leaves neither behind and the email stays free for a retry. Transient transaction errors are
 * retried by the driver (withTransaction). The login session is created only after the commit.
 *
 * Requires a replica set (MongoDB Atlas always is); server.ts refuses to start without one.
 */
export async function register(input: RegistrationInput, previousToken?: string, device?: string): Promise<SessionResult> {
  const passwordHash = await hashPassword(input.password)
  const onboardingCompletedAt = new Date()
  let user
  try {
    user = await mongoose.connection.transaction(async (session) => {
      const [created] = await UserModel.create([{ email: input.email, name: input.name, passwordHash }], { session })
      // The weight entered at sign-up is also the first weight-history entry (FIT-16).
      const { weighedOn, ...profile } = input.profile
      const [createdProfile] = await FitnessProfileModel.create([{ ...profile, userId: created!._id, onboardingCompletedAt }], { session })
      await recordWeight(created!._id, weighedOn ?? utcToday(), createdProfile!.weightKg, session)
      return created!
    })
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new HttpError(409, 'EMAIL_TAKEN', 'An account with this email already exists. Log in instead.', {
        fields: { email: 'An account with this email already exists.' },
      })
    }
    throw error
  }
  await endSession(previousToken)
  return { user: toPublicUser(user, true), ...(await createSession(user._id, device)) }
}

export async function login(input: LoginInput, previousToken?: string, device?: string): Promise<SessionResult> {
  const user = await UserModel.findOne({ email: input.email }).select('+passwordHash')
  const valid = user ? await verifyPassword(user.passwordHash, input.password) : await verifyAgainstDummyHash(input.password)
  if (!user || !valid) throw new HttpError(401, 'INVALID_CREDENTIALS', INVALID_CREDENTIALS_MESSAGE)

  if (needsRehash(user.passwordHash)) {
    await UserModel.updateOne({ _id: user._id }, { passwordHash: await hashPassword(input.password) })
  }
  // A new session on every login: a token planted before login (session fixation) is never upgraded.
  await endSession(previousToken)
  return { user: toPublicUser(user, await hasFitnessProfile(user._id)), ...(await createSession(user._id, device)) }
}

export interface AuthenticatedSession {
  user: PublicUser
  userId: Types.ObjectId
  /** The current login session (FIT-16: marks "this device" and is kept when the password changes). */
  sessionId: Types.ObjectId
  /** When this session ends (FIT-51). */
  expiresAt: Date
}

/** Resolves a cookie token to its user, or null if the token is unknown, expired or its user no longer exists. */
export async function findSessionUser(token: string | undefined): Promise<AuthenticatedSession | null> {
  if (!token || !isWellFormedSessionToken(token)) return null
  const session = await SessionModel.findOne({ tokenHash: hashSessionToken(token), expiresAt: { $gt: new Date() } }).lean()
  if (!session) return null
  const [user, onboardingCompleted] = await Promise.all([UserModel.findById(session.userId).lean(), hasFitnessProfile(session.userId)])
  if (!user) {
    await SessionModel.deleteOne({ _id: session._id })
    return null
  }
  const now = Date.now()
  if (!session.lastActiveAt || now - session.lastActiveAt.getTime() >= LAST_ACTIVE_RESOLUTION_MS) {
    await SessionModel.updateOne({ _id: session._id }, { $set: { lastActiveAt: new Date(now) } })
  }
  return { user: toPublicUser(user, onboardingCompleted), userId: user._id, sessionId: session._id, expiresAt: session.expiresAt }
}

/** Updates the authenticated user's own account details. The user id always comes from the session, never from the request. */
export async function updateProfile(session: AuthenticatedSession, input: ProfileUpdateInput): Promise<PublicUser> {
  const user = await UserModel.findOneAndUpdate(
    { _id: session.userId },
    { name: input.name },
    { returnDocument: 'after', runValidators: true },
  ).lean()
  if (!user) throw new HttpError(401, 'UNAUTHENTICATED', 'Please log in to continue.')
  return toPublicUser(user, session.user.onboardingCompleted)
}

// ---- Account security (FIT-16) ----

export interface PublicSession {
  id: string
  /** e.g. "Chrome on Windows"; null when unknown (sessions from before FIT-16, unrecognised clients). */
  device: string | null
  createdAt: string
  /** null for sessions from before FIT-16 that haven't been used since. */
  lastActiveAt: string | null
  current: boolean
}

/** The user's unexpired sessions: the current one first, then the most recently active. */
export async function listSessions(auth: AuthenticatedSession): Promise<PublicSession[]> {
  const sessions = await SessionModel.find({ userId: auth.userId, expiresAt: { $gt: new Date() } }).lean()
  const lastActive = (s: (typeof sessions)[number]) => (s.lastActiveAt ?? s.createdAt).getTime()
  return sessions
    .map((s) => ({ s, current: s._id.equals(auth.sessionId) }))
    .sort((a, b) => Number(b.current) - Number(a.current) || lastActive(b.s) - lastActive(a.s))
    .map(({ s, current }) => ({
      id: s._id.toString(),
      device: s.device ?? null,
      createdAt: s.createdAt.toISOString(),
      lastActiveAt: s.lastActiveAt?.toISOString() ?? null,
      current,
    }))
}

const OBJECT_ID = /^[a-f\d]{24}$/i
const SESSION_NOT_FOUND = () => new HttpError(404, 'SESSION_NOT_FOUND', 'That session has already ended.')

/**
 * Ends one of the user's other sessions. Another user's session id is reported exactly like an
 * unknown one. The current session is ended with Log out instead.
 */
export async function endOtherSession(auth: AuthenticatedSession, id: string): Promise<void> {
  if (!OBJECT_ID.test(id)) throw SESSION_NOT_FOUND()
  if (auth.sessionId.equals(id)) {
    throw new HttpError(400, 'CURRENT_SESSION', 'This is the session you’re using. Use Log out to end it.')
  }
  const { deletedCount } = await SessionModel.deleteOne({ _id: id, userId: auth.userId })
  if (deletedCount === 0) throw SESSION_NOT_FOUND()
}

/** Log out everywhere: ends every session of the user, the current one included. Returns how many ended. */
export async function endAllSessions(userId: Types.ObjectId): Promise<number> {
  return (await SessionModel.deleteMany({ userId })).deletedCount
}

export const WRONG_CURRENT_PASSWORD = () =>
  new HttpError(400, 'VALIDATION_FAILED', 'Check the highlighted fields and try again.', {
    fields: { currentPassword: 'Your current password is incorrect.' },
  })

export interface PasswordChangeResult {
  /** New cookie token: the current session is replaced, so an older copy of its token stops working. */
  token: string
  /** How many other sessions were ended. */
  endedSessions: number
}

/**
 * Changes the password (Argon2id). The current password must be right. In one transaction: the
 * new hash is stored, **every** session of the user is deleted, and a fresh session replaces the
 * current one, so the user stays signed in here and everywhere else is signed out.
 */
export async function changePassword(auth: AuthenticatedSession, input: PasswordChangeInput, device: string | undefined): Promise<PasswordChangeResult> {
  const user = await UserModel.findById(auth.userId).select('+passwordHash')
  if (!user) throw new HttpError(401, 'UNAUTHENTICATED', 'Please log in to continue.')
  if (!(await verifyPassword(user.passwordHash, input.currentPassword))) throw WRONG_CURRENT_PASSWORD()

  const passwordHash = await hashPassword(input.newPassword)
  return mongoose.connection.transaction(async (session) => {
    // Only if the hash is still the one just verified: a concurrent change can't be silently overwritten.
    const updated = await UserModel.updateOne({ _id: user._id, passwordHash: user.passwordHash }, { $set: { passwordHash } }, { session })
    if (updated.modifiedCount !== 1) throw WRONG_CURRENT_PASSWORD()
    const { deletedCount } = await SessionModel.deleteMany({ userId: user._id }, { session })
    const { token } = await createSession(user._id, device, session)
    // deletedCount includes the session in use, which is replaced rather than ended.
    return { token, endedSessions: Math.max(0, deletedCount - 1) }
  })
}
