import { useState } from 'react'
import { Alert, Button, Dialog, Input } from '@/components/ui'
import { APP_LOCALE } from '@/constants/locale'
import { instantDuring, timeOfDayIn, type SetTimesWindow } from '@/features/workouts/session/set-times'
import { formatDuration } from '@/features/workouts/session/timers'
import type { SessionSet } from '@/types/workout-session'

export interface SetTimesDialogProps {
  /** The set being corrected; the dialog is open while it is set. */
  set: SessionSet | null
  /** "Set 2 of Barbell Bench Press". */
  setLabel: string
  /** The workout's own time zone: times are entered as it was there. */
  timeZone: string
  window: SetTimesWindow
  /** Why the times can't be used, or null (set-times.ts `setTimesProblem` for this set). */
  check: (start: number | null, end: number | null) => string | null
  onClose: () => void
  onSave: (times: { startedAt: string | null; endedAt: string }) => void
}

const deviceZone = () => new Intl.DateTimeFormat(APP_LOCALE).resolvedOptions().timeZone

/**
 * Corrects when a recorded set started and finished (FIT-52). Leaving the start empty records the
 * set as untimed (its duration unknown). Times are checked as the server checks them; the set is
 * marked as corrected.
 */
function SetTimesDialog({ set, setLabel, timeZone, window, check, onClose, onSave }: SetTimesDialogProps) {
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [opened, setOpened] = useState<string | null>(null)
  const initialStart = set?.startedAt ? timeOfDayIn(set.startedAt, timeZone) : ''
  const initialEnd = set?.endedAt ? timeOfDayIn(set.endedAt, timeZone) : ''
  if (set && opened !== set.setId) {
    setOpened(set.setId)
    setStart(initialStart)
    setEnd(initialEnd)
    setSubmitted(false)
  }

  // A time left as it was keeps its exact recorded instant (the field shows whole seconds).
  const startMs = start.trim() === '' ? null : set?.startedAt && start === initialStart ? Date.parse(set.startedAt) : instantDuring(start, timeZone, window.from, window.to)
  const endMs = set?.endedAt && end === initialEnd ? Date.parse(set.endedAt) : instantDuring(end, timeZone, window.from, window.to)
  const startInvalid = start.trim() !== '' && startMs === null
  const problem = startInvalid ? 'Enter a valid start time, or leave it empty.' : check(startMs, endMs)
  const duration = startMs !== null && endMs !== null && endMs >= startMs ? endMs - startMs : null
  const otherZone = timeZone !== deviceZone()

  const save = () => {
    setSubmitted(true)
    if (problem || endMs === null) return
    onSave({ startedAt: startMs === null ? null : new Date(startMs).toISOString(), endedAt: new Date(endMs).toISOString() })
  }

  return (
    <Dialog
      open={set !== null}
      onClose={onClose}
      title={`Correct the time of ${setLabel}`}
      description="Change when the set started and finished. Rest and set time are recalculated, and the set is marked as corrected."
      size="sm"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save}>Save</Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-3">
          <Input
            label="Started"
            type="time"
            step={1}
            value={start}
            onChange={(event) => setStart(event.target.value)}
            helperText="Empty: not timed"
            error={submitted && startInvalid ? 'Enter a valid time.' : undefined}
            data-autofocus
          />
          <Input label="Finished" type="time" step={1} required value={end} onChange={(event) => setEnd(event.target.value)} error={submitted && endMs === null ? 'Enter when the set finished.' : undefined} />
        </div>
        <p className="text-body-sm text-foreground-muted" aria-live="polite">
          {duration !== null ? `Set time ${formatDuration(duration)}.` : 'Without a start, the set is untimed: its duration is unknown.'}
          {otherZone && ` Times are in ${timeZone}, where the workout was done.`}
        </p>
        {submitted && problem && endMs !== null && (
          <Alert variant="danger" live>
            {problem}
          </Alert>
        )}
      </div>
    </Dialog>
  )
}

export default SetTimesDialog
