import { KeyRound, LogOut, Monitor, ShieldCheck, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { Alert, Badge, Button, Checkbox, Dialog, Input, Skeleton } from '@/components/ui'
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@/constants/auth'
import { APP_LOCALE } from '@/constants/locale'
import { ROUTES } from '@/constants/routes'
import ProfileSectionCard from '@/features/account/ProfileSectionCard'
import { useAuth } from '@/hooks/useAuth'
import { changePassword, endSession, fetchSessions, toPasswordChangeError, toSessionError } from '@/services/api/account-security'
import { toAuthFormError } from '@/services/api/auth'
import { getErrorFeedback } from '@/services/api/error-feedback'
import type { PasswordChangeField, PasswordChangeValues, SessionInfo } from '@/types/account-security'
import { validatePasswordChange } from '@/utils/password'
import { isSignOutCancelled } from '@/utils/sign-out-guard'

const formatTime = (iso: string) => {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat(APP_LOCALE, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

type SessionsState = { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'ready'; sessions: SessionInfo[] }

/**
 * Security (FIT-16): change the password, see and end other login sessions, and log out
 * everywhere. Rate limits and CSRF protection are enforced by the API (FIT-11 rules).
 */
function SecurityCard({ email }: { email: string }) {
  const [sessions, setSessions] = useState<SessionsState>({ status: 'loading' })
  const controller = useRef<AbortController | null>(null)

  const loadSessions = useCallback(() => {
    controller.current?.abort()
    const current = new AbortController()
    controller.current = current
    return fetchSessions({ signal: current.signal }).then(
      (list) => {
        if (!current.signal.aborted) setSessions({ status: 'ready', sessions: list })
      },
      (error: unknown) => {
        if (!current.signal.aborted) setSessions({ status: 'error', error })
      },
    )
  }, [])

  useEffect(() => {
    void loadSessions()
    return () => controller.current?.abort()
  }, [loadSessions])

  return (
    <ProfileSectionCard title="Security" icon={<ShieldCheck />}>
      <div className="flex flex-col gap-6">
        <PasswordSection email={email} onChanged={() => void loadSessions()} />
        <SessionsSection
          state={sessions}
          onRetry={() => {
            setSessions({ status: 'loading' })
            void loadSessions()
          }}
          onEnded={(id) =>
            setSessions((previous) => (previous.status === 'ready' ? { status: 'ready', sessions: previous.sessions.filter((s) => s.id !== id) } : previous))
          }
        />
        <LogoutEverywhere />
        <DeleteAccount />
      </div>
    </ProfileSectionCard>
  )
}

function SectionHeading({ id, children }: { id: string; children: string }) {
  return (
    <h3 id={id} className="text-body font-semibold text-foreground">
      {children}
    </h3>
  )
}

function PasswordSection({ email, onChanged }: { email: string; onChanged: () => void }) {
  const headingId = useId()
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const toggle = useRef<HTMLButtonElement>(null)

  // Focus returns to "Change password" once it is rendered again.
  const wasOpen = useRef(false)
  useEffect(() => {
    if (!open && wasOpen.current) toggle.current?.focus()
    wasOpen.current = open
  }, [open])
  const close = (message: string | null) => {
    setOpen(false)
    setStatus(message)
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <SectionHeading id={headingId}>Password</SectionHeading>
      <p role="status" className="text-body-sm font-medium text-success empty:hidden">
        {status ?? ''}
      </p>
      {open ? (
        <PasswordForm
          email={email}
          onCancel={() => close(null)}
          onChanged={(ended) => {
            close(
              ended === 0
                ? 'Password changed.'
                : `Password changed. ${ended === 1 ? '1 other session was' : `${ended} other sessions were`} signed out.`,
            )
            onChanged()
          }}
        />
      ) : (
        <Button
          ref={toggle}
          variant="secondary"
          leftIcon={<KeyRound aria-hidden="true" />}
          className="self-start"
          onClick={() => {
            setStatus(null)
            setOpen(true)
          }}
        >
          Change password
        </Button>
      )}
    </section>
  )
}

function PasswordForm({ email, onCancel, onChanged }: { email: string; onCancel: () => void; onChanged: (endedSessions: number) => void }) {
  const [values, setValues] = useState<PasswordChangeValues>({ currentPassword: '', newPassword: '' })
  const [errors, setErrors] = useState<Partial<Record<PasswordChangeField, string>>>({})
  const [message, setMessage] = useState<string | null>(null)
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const currentRef = useRef<HTMLInputElement>(null)
  const newRef = useRef<HTMLInputElement>(null)

  useEffect(() => currentRef.current?.focus(), [currentRef])

  // Focus moves to the first invalid field once the form is enabled again (a disabled field can't take focus).
  const pendingFocus = useRef<PasswordChangeField | null>(null)
  useEffect(() => {
    if (busy || !pendingFocus.current) return
    ;(pendingFocus.current === 'currentPassword' ? currentRef : newRef).current?.focus()
    pendingFocus.current = null
  }, [busy, errors])
  const focusFirst = (found: Partial<Record<PasswordChangeField, string>>) => {
    pendingFocus.current = found.currentPassword ? 'currentPassword' : 'newPassword'
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    const found = validatePasswordChange(values, email)
    setErrors(found)
    setMessage(null)
    if (Object.keys(found).length > 0) {
      focusFirst(found)
      return
    }
    setBusy(true)
    try {
      const { endedSessions } = await changePassword(values)
      onChanged(endedSessions)
    } catch (error) {
      setBusy(false)
      const mapped = toPasswordChangeError(error)
      if (!mapped) return
      setErrors(mapped.fields)
      setMessage(mapped.message)
      if (Object.keys(mapped.fields).length > 0) focusFirst(mapped.fields)
    }
  }

  const change = (field: PasswordChangeField, value: string) => {
    setValues((current) => ({ ...current, [field]: value }))
    setErrors((current) => ({ ...current, [field]: undefined }))
  }

  return (
    <form noValidate aria-label="Change password" onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
      {message && (
        <Alert variant="danger" live>
          {message}
        </Alert>
      )}
      <Input
        ref={currentRef}
        label="Current password"
        type={show ? 'text' : 'password'}
        name="currentPassword"
        autoComplete="current-password"
        required
        maxLength={PASSWORD_MAX_LENGTH}
        disabled={busy}
        value={values.currentPassword}
        onChange={(event) => change('currentPassword', event.target.value)}
        error={errors.currentPassword}
      />
      <Input
        ref={newRef}
        label="New password"
        type={show ? 'text' : 'password'}
        name="newPassword"
        autoComplete="new-password"
        required
        minLength={PASSWORD_MIN_LENGTH}
        maxLength={PASSWORD_MAX_LENGTH}
        disabled={busy}
        helperText={`At least ${PASSWORD_MIN_LENGTH} characters. Your other devices will be signed out.`}
        value={values.newPassword}
        onChange={(event) => change('newPassword', event.target.value)}
        error={errors.newPassword}
      />
      <Checkbox label="Show passwords" checked={show} disabled={busy} onChange={(event) => setShow(event.target.checked)} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" loading={busy} loadingText="Changing password…">
          Change password
        </Button>
        <Button variant="outline" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

function SessionsSection({ state, onRetry, onEnded }: { state: SessionsState; onRetry: () => void; onEnded: (id: string) => void }) {
  const headingId = useId()
  const [status, setStatus] = useState<string | null>(null)

  let body
  if (state.status === 'loading') {
    body = (
      <div aria-busy="true" className="flex flex-col gap-2">
        <p role="status" className="sr-only">
          Loading your sessions…
        </p>
        <Skeleton className="w-2/3" />
        <Skeleton className="w-1/2" />
      </div>
    )
  } else if (state.status === 'error') {
    body = (
      <Alert
        variant="danger"
        title="Couldn’t load your sessions"
        action={
          <Button variant="secondary" size="sm" onClick={onRetry}>
            Try again
          </Button>
        }
      >
        {getErrorFeedback(state.error)?.message ?? 'Please try again.'}
      </Alert>
    )
  } else {
    body = (
      <ul aria-labelledby={headingId} className="flex flex-col divide-y divide-border">
        {state.sessions.map((session) => (
          <SessionRow
            key={session.id}
            session={session}
            onEnded={() => {
              onEnded(session.id)
              setStatus(`${session.device ?? 'Unknown device'} was signed out.`)
            }}
          />
        ))}
      </ul>
    )
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <SectionHeading id={headingId}>Active sessions</SectionHeading>
      <p className="text-body-sm text-foreground-muted">Devices where you’re signed in. Sign out any you don’t recognise.</p>
      <p role="status" className="text-body-sm font-medium text-success empty:hidden">
        {status ?? ''}
      </p>
      {body}
    </section>
  )
}

function SessionRow({ session, onEnded }: { session: SessionInfo; onEnded: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const label = session.device ?? 'Unknown device'
  const lastActive = session.lastActiveAt ? formatTime(session.lastActiveAt) : null

  return (
    <li className="flex flex-col gap-2 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 items-start gap-3">
          <Monitor aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-foreground-muted" />
          <div className="flex min-w-0 flex-col gap-0.5">
            <p className="flex flex-wrap items-center gap-2 text-body-sm font-semibold text-foreground">
              {label}
              {session.current && <Badge variant="primary">This device</Badge>}
            </p>
            <p className="text-caption text-foreground-muted">
              Signed in {formatTime(session.createdAt)}
              {lastActive && ` · Last active ${lastActive}`}
            </p>
          </div>
        </div>
        {!session.current && (
          <Button
            variant="outline"
            size="sm"
            loading={busy}
            loadingText="Signing out…"
            aria-label={`Sign out ${label}, signed in ${formatTime(session.createdAt)}`}
            onClick={async () => {
              setBusy(true)
              setError(null)
              try {
                await endSession(session.id)
                onEnded()
              } catch (caught) {
                const message = toSessionError(caught)
                // Already gone elsewhere: remove it from the list all the same.
                if (message === 'That session had already ended.') onEnded()
                else {
                  setError(message ?? 'Couldn’t sign out that session. Please try again.')
                  setBusy(false)
                }
              }
            }}
          >
            Sign out
          </Button>
        )}
      </div>
      {error && (
        <Alert variant="danger" live>
          {error}
        </Alert>
      )}
    </li>
  )
}

function LogoutEverywhere() {
  const { logoutEverywhere } = useAuth()
  const navigate = useNavigate()
  const headingId = useId()
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const start = useRef<HTMLButtonElement>(null)

  const wasConfirming = useRef(false)
  useEffect(() => {
    if (confirming) cancel.current?.focus()
    else if (wasConfirming.current) start.current?.focus()
    wasConfirming.current = confirming
  }, [confirming])

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <SectionHeading id={headingId}>Log out everywhere</SectionHeading>
      <p className="text-body-sm text-foreground-muted">Signs you out on every device, including this one.</p>
      {error && (
        <Alert variant="danger" live>
          {error}
        </Alert>
      )}
      {confirming ? (
        <div role="group" aria-label="Log out everywhere?" className="flex flex-wrap gap-2">
          <Button
            variant="destructive"
            leftIcon={<LogOut aria-hidden="true" />}
            loading={busy}
            loadingText="Logging out…"
            onClick={async () => {
              setBusy(true)
              setError(null)
              try {
                await logoutEverywhere()
                navigate(ROUTES.login, { replace: true })
              } catch (caught) {
                setBusy(false)
                if (isSignOutCancelled(caught)) return
                setError(getErrorFeedback(caught)?.message ?? 'Couldn’t log out everywhere. Please try again.')
              }
            }}
          >
            Yes, log out everywhere
          </Button>
          <Button
            ref={cancel}
            variant="outline"
            disabled={busy}
            onClick={() => setConfirming(false)}
          >
            Cancel
          </Button>
        </div>
      ) : (
        <Button ref={start} variant="outline" leftIcon={<LogOut aria-hidden="true" />} className="self-start" onClick={() => setConfirming(true)}>
          Log out everywhere
        </Button>
      )}
    </section>
  )
}

/**
 * Deletes the account and everything stored for it. Destructive and irreversible, so it needs the
 * password in a confirmation dialog; Cancel, Escape or closing the dialog change nothing.
 */
function DeleteAccount() {
  const { deleteAccount } = useAuth()
  const navigate = useNavigate()
  const headingId = useId()
  const [open, setOpen] = useState(false)
  const [password, setPassword] = useState('')
  const [error, setError] = useState<{ field: string | null; message: string | null }>({ field: null, message: null })
  const [busy, setBusy] = useState(false)
  const passwordRef = useRef<HTMLInputElement>(null)

  // After a failed attempt the field is enabled again: put the cursor back in it.
  const refocus = useRef(false)
  useEffect(() => {
    if (busy || !refocus.current) return
    passwordRef.current?.focus()
    refocus.current = false
  }, [busy, error])

  const close = () => {
    if (busy) return
    setOpen(false)
    setPassword('')
    setError({ field: null, message: null })
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    if (!password) {
      setError({ field: 'Enter your password.', message: null })
      refocus.current = true
      passwordRef.current?.focus()
      return
    }
    setBusy(true)
    setError({ field: null, message: null })
    try {
      await deleteAccount(password)
      navigate(ROUTES.login, { replace: true })
    } catch (caught) {
      const mapped = toAuthFormError<'password'>(caught, ['password'])
      setBusy(false)
      if (!mapped) return
      refocus.current = true
      setError({ field: mapped.fields.password ?? null, message: mapped.fields.password ? null : mapped.message })
    }
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3 border-t border-border pt-5">
      <SectionHeading id={headingId}>Delete account</SectionHeading>
      <p className="text-body-sm text-foreground-muted">
        Permanently deletes your account, fitness profile, weight history and photos, and signs you out on every device. This can’t be undone.
      </p>
      <Button variant="outline" leftIcon={<Trash2 aria-hidden="true" />} className="self-start text-danger" onClick={() => setOpen(true)}>
        Delete account
      </Button>
      <Dialog
        open={open}
        onClose={close}
        alert
        closeOnBackdropClick={false}
        title="Delete your account?"
        description="Your account, fitness profile, weight history and photos will be deleted for good, and every device will be signed out."
        footer={
          <>
            <Button variant="outline" onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" form={`${headingId}-form`} variant="destructive" loading={busy} loadingText="Deleting…">
              Delete my account
            </Button>
          </>
        }
      >
        <form id={`${headingId}-form`} noValidate aria-label="Delete account" onSubmit={(event) => void submit(event)} className="flex flex-col gap-3 pb-1">
          {error.message && (
            <Alert variant="danger" live>
              {error.message}
            </Alert>
          )}
          <Input
            ref={passwordRef}
            data-autofocus
            label="Password"
            type="password"
            name="password"
            autoComplete="current-password"
            required
            maxLength={PASSWORD_MAX_LENGTH}
            disabled={busy}
            helperText="Enter your password to confirm."
            value={password}
            onChange={(event) => {
              setPassword(event.target.value)
              setError({ field: null, message: null })
            }}
            error={error.field ?? undefined}
          />
        </form>
      </Dialog>
    </section>
  )
}

export default SecurityCard
