import { Pencil, Plus, Scale, Trash2 } from 'lucide-react'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Alert, Button, Input, Skeleton } from '@/components/ui'
import ProfileSectionCard from '@/features/account/ProfileSectionCard'
import type { WeightHistory } from '@/features/account/useWeightHistory'
import WeightChart from '@/features/account/WeightChart'
import { getErrorFeedback } from '@/services/api/error-feedback'
import { toWeightEntryFormError } from '@/services/api/weight-entries'
import type { WeightEntry, WeightEntryErrors, WeightEntryFormValues, WeightEntryInput } from '@/types/weight'
import { describeChange, formatEntryDate, formatKg, localDate, summarise, toWeightEntryInput, validateWeightEntry } from '@/utils/weight'

/** Entries shown before "Show all". */
const COLLAPSED_COUNT = 10

type RowAction = { id: string; mode: 'edit' | 'delete' } | null

/**
 * Weight History (FIT-16): the user's real, dated weight entries, a simple trend line, and add,
 * edit and delete. The latest entry is the current weight (the page's Body Information and header
 * update from each change). One form is open at a time.
 */
function WeightHistoryCard({ history }: { history: WeightHistory }) {
  const { state } = history
  const [adding, setAdding] = useState(false)
  const [row, setRow] = useState<RowAction>(null)
  const [expanded, setExpanded] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  const listId = useId()

  const startAdding = () => {
    setStatus(null)
    setRow(null)
    setAdding(true)
  }
  // Focus returns to "Add entry" once it is rendered again (after the add form closes, or a delete).
  const focusAdd = useRef(false)
  useEffect(() => {
    if (!adding && focusAdd.current) {
      addButton.current?.focus()
      focusAdd.current = false
    }
  })
  const finishAdding = (message: string | null) => {
    setAdding(false)
    setStatus(message)
    focusAdd.current = true
  }
  const startRow = (action: RowAction) => {
    setStatus(null)
    setAdding(false)
    setRow(action)
  }

  let body
  if (state.status === 'loading') {
    body = (
      <div aria-busy="true" className="flex flex-col gap-3">
        <p role="status" className="sr-only">
          Loading your weight history…
        </p>
        <Skeleton shape="rect" className="h-32 w-full" />
        <Skeleton className="w-2/3" />
        <Skeleton className="w-1/2" />
      </div>
    )
  } else if (state.status === 'error') {
    body = (
      <Alert
        variant="danger"
        title="Couldn’t load your weight history"
        action={
          <Button variant="secondary" size="sm" onClick={() => void history.reload()}>
            Try again
          </Button>
        }
      >
        {getErrorFeedback(state.error)?.message ?? 'Please try again.'}
      </Alert>
    )
  } else {
    const { entries, total } = state
    const summary = summarise(entries)
    const change = summary && describeChange(summary)
    const visible = expanded ? entries : entries.slice(0, COLLAPSED_COUNT)
    body = (
      <div className="flex flex-col gap-4">
        {summary ? (
          <div className="flex flex-col gap-0.5">
            <p className="text-body text-foreground">
              Latest: <span className="font-semibold">{formatKg(summary.latest.weightKg)}</span> on {formatEntryDate(summary.latest.date)}
            </p>
            {change && <p className="text-body-sm text-foreground-muted">{change}</p>}
          </div>
        ) : (
          <p className="text-body-sm text-foreground-muted">
            No entries yet. Add your weight to start tracking how it changes. Saving a new weight under Body Information adds an entry
            too.
          </p>
        )}

        <WeightChart entries={entries} />
        {entries.length === 1 && <p className="text-body-sm text-foreground-muted">Add another entry to see your trend.</p>}

        {adding ? (
          <EntryForm
            title="Add an entry"
            initial={{ date: localDate(), weightKg: '' }}
            submitLabel="Add entry"
            onSubmit={async (input) => {
              await history.add(input)
              finishAdding(`Entry for ${formatEntryDate(input.date)} added.`)
            }}
            onCancel={() => finishAdding(null)}
          />
        ) : (
          <Button ref={addButton} variant="secondary" leftIcon={<Plus aria-hidden="true" />} onClick={startAdding} className="self-start">
            Add entry
          </Button>
        )}

        {entries.length > 0 && (
          <>
            <ul id={listId} aria-label="Weight entries, newest first" className="flex flex-col divide-y divide-border">
              {visible.map((entry) => (
                <EntryRow
                  key={entry.id}
                  entry={entry}
                  action={row?.id === entry.id ? row.mode : null}
                  onAction={(mode) => startRow(mode ? { id: entry.id, mode } : null)}
                  onUpdate={async (changes) => {
                    await history.update(entry.id, changes)
                    setRow(null)
                    setStatus('Entry updated.')
                  }}
                  onDelete={async () => {
                    await history.remove(entry.id)
                    setRow(null)
                    setStatus(`Entry for ${formatEntryDate(entry.date)} deleted.`)
                    focusAdd.current = true
                  }}
                />
              ))}
            </ul>
            {entries.length > COLLAPSED_COUNT && (
              <Button variant="ghost" aria-controls={listId} aria-expanded={expanded} onClick={() => setExpanded((value) => !value)} className="self-start">
                {expanded ? 'Show fewer' : `Show all ${entries.length} entries`}
              </Button>
            )}
            {total > entries.length && (
              <p className="text-caption text-foreground-muted">
                Showing your latest {entries.length} of {total} entries.
              </p>
            )}
          </>
        )}
      </div>
    )
  }

  return (
    <ProfileSectionCard title="Weight History" icon={<Scale />} status={status}>
      {body}
    </ProfileSectionCard>
  )
}

function EntryRow({
  entry,
  action,
  onAction,
  onUpdate,
  onDelete,
}: {
  entry: WeightEntry
  action: 'edit' | 'delete' | null
  onAction: (mode: 'edit' | 'delete' | null) => void
  onUpdate: (changes: Partial<WeightEntryInput>) => Promise<void>
  onDelete: () => Promise<void>
}) {
  const date = formatEntryDate(entry.date)
  const editButton = useRef<HTMLButtonElement>(null)
  const wasOpen = useRef(false)
  useEffect(() => {
    // Back to the row's Edit button when its form or confirmation closes (unless the row is gone).
    if (wasOpen.current && action === null) editButton.current?.focus()
    wasOpen.current = action !== null
  }, [action])

  if (action === 'edit') {
    return (
      <li className="py-3">
        <EntryForm
          title={`Edit the entry for ${date}`}
          initial={{ date: entry.date, weightKg: String(entry.weightKg) }}
          submitLabel="Save"
          onSubmit={async (input) => {
            const changes: Partial<WeightEntryInput> = {}
            if (input.date !== entry.date) changes.date = input.date
            if (input.weightKg !== entry.weightKg) changes.weightKg = input.weightKg
            if (Object.keys(changes).length === 0) onAction(null)
            else await onUpdate(changes)
          }}
          onCancel={() => onAction(null)}
        />
      </li>
    )
  }

  return (
    <li className="flex flex-col gap-2 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <div className="flex min-w-0 flex-col">
          <time dateTime={entry.date} className="text-body-sm text-foreground-muted">
            {date}
          </time>
          <span className="text-body font-semibold text-foreground tabular-nums">{formatKg(entry.weightKg)}</span>
        </div>
        {action !== 'delete' && (
          <div className="flex gap-1">
            <Button ref={editButton} variant="ghost" leftIcon={<Pencil aria-hidden="true" />} aria-label={`Edit the entry for ${date}`} onClick={() => onAction('edit')}>
              Edit
            </Button>
            <Button variant="ghost" leftIcon={<Trash2 aria-hidden="true" />} aria-label={`Delete the entry for ${date}`} onClick={() => onAction('delete')}>
              Delete
            </Button>
          </div>
        )}
      </div>
      {action === 'delete' && <DeleteConfirmation date={date} onConfirm={onDelete} onCancel={() => onAction(null)} />}
    </li>
  )
}

function DeleteConfirmation({ date, onConfirm, onCancel }: { date: string; onConfirm: () => Promise<void>; onCancel: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  useEffect(() => cancel.current?.focus(), [])

  return (
    <div role="group" aria-label={`Delete the entry for ${date}?`} className="flex flex-col gap-2 rounded-control bg-surface-elevated p-3">
      <p className="text-body-sm text-foreground">Delete the entry for {date}? This can’t be undone.</p>
      {error && (
        <Alert variant="danger" live>
          {error}
        </Alert>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="destructive"
          loading={busy}
          loadingText="Deleting…"
          onClick={async () => {
            setBusy(true)
            setError(null)
            try {
              await onConfirm()
            } catch (caught) {
              setError(toWeightEntryFormError(caught)?.message ?? 'Couldn’t delete the entry. Please try again.')
              setBusy(false)
            }
          }}
        >
          Delete
        </Button>
        <Button ref={cancel} variant="outline" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  )
}

/** Date and weight, validated like the API; server errors are shown on the fields. */
function EntryForm({
  title,
  initial,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  title: string
  initial: WeightEntryFormValues
  submitLabel: string
  onSubmit: (input: WeightEntryInput) => Promise<void>
  onCancel: () => void
}) {
  const [values, setValues] = useState(initial)
  const [errors, setErrors] = useState<WeightEntryErrors>({})
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const dateRef = useRef<HTMLInputElement>(null)
  const weightRef = useRef<HTMLInputElement>(null)
  const today = localDate()

  useEffect(() => {
    ;(initial.weightKg === '' ? weightRef : dateRef).current?.focus()
  }, [initial.weightKg])

  // Focus moves to the first invalid field once the form is enabled again (a disabled field can't take focus).
  const pendingFocus = useRef<'date' | 'weightKg' | null>(null)
  useEffect(() => {
    if (busy || !pendingFocus.current) return
    ;(pendingFocus.current === 'date' ? dateRef : weightRef).current?.focus()
    pendingFocus.current = null
  }, [busy, errors])
  const focusFirstError = (found: WeightEntryErrors) => {
    pendingFocus.current = found.date ? 'date' : 'weightKg'
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    const found = validateWeightEntry(values, today)
    setErrors(found)
    setMessage(null)
    if (Object.keys(found).length > 0) {
      focusFirstError(found)
      return
    }
    setBusy(true)
    try {
      await onSubmit(toWeightEntryInput(values))
    } catch (error) {
      const mapped = toWeightEntryFormError(error)
      setBusy(false)
      if (!mapped) return
      setErrors(mapped.fields)
      setMessage(mapped.message)
      if (Object.keys(mapped.fields).length > 0) focusFirstError(mapped.fields)
    }
  }

  const change = (field: keyof WeightEntryFormValues, value: string) => {
    setValues((current) => ({ ...current, [field]: value }))
    setErrors((current) => ({ ...current, [field]: undefined }))
  }

  return (
    <form noValidate aria-label={title} onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
      {message && (
        <Alert variant="danger" live>
          {message}
        </Alert>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          ref={dateRef}
          label="Date"
          type="date"
          name="date"
          required
          min="1900-01-01"
          max={today}
          disabled={busy}
          value={values.date}
          onChange={(event) => change('date', event.target.value)}
          error={errors.date}
        />
        <Input
          ref={weightRef}
          label="Weight"
          name="weightKg"
          inputMode="decimal"
          autoComplete="off"
          suffix="kg"
          required
          maxLength={6}
          disabled={busy}
          value={values.weightKg}
          onChange={(event) => change('weightKg', event.target.value)}
          error={errors.weightKg}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" loading={busy} loadingText="Saving…">
          {submitLabel}
        </Button>
        <Button variant="outline" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

export default WeightHistoryCard
