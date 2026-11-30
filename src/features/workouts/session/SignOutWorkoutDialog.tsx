import { CloudUpload, LogOut } from 'lucide-react'
import { useState } from 'react'
import { Alert, Button, Dialog } from '@/components/ui'

export interface SignOutWorkoutDialogProps {
  open: boolean
  routineName: string
  /** The workout was finished but its completion hasn't reached the server yet. */
  finishing: boolean
  /** Sends everything now; resolves true once the server has it. */
  onSave: () => Promise<boolean>
  /** true: sign out; false: stay signed in. */
  onDecide: (proceed: boolean) => void
}

/**
 * Before signing out with workout changes that only this device has (FIT-40 follow-up): signing
 * out removes the device's copy, so the user saves it first, discards it explicitly, or stays.
 */
function SignOutWorkoutDialog({ open, routineName, finishing, onSave, onDecide }: SignOutWorkoutDialogProps) {
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)

  const close = (proceed: boolean) => {
    setFailed(false)
    setSaving(false)
    onDecide(proceed)
  }

  const save = async () => {
    setSaving(true)
    setFailed(false)
    const ok = await onSave()
    setSaving(false)
    if (ok) close(true)
    else setFailed(true)
  }

  return (
    <Dialog
      open={open}
      onClose={() => !saving && close(false)}
      title="Your workout isn’t saved yet"
      alert
      description={
        finishing
          ? `“${routineName}” is finished but hasn’t reached your history yet. Signing out removes it from this device.`
          : `Some changes to “${routineName}” are only on this device. Signing out removes them from this device.`
      }
      footer={
        // Three choices: they wrap instead of overflowing a narrow dialog.
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:flex-wrap sm:justify-end sm:gap-3 [&>*]:w-full sm:[&>*]:w-auto">
          <Button variant="outline" onClick={() => close(false)} disabled={saving} data-autofocus>
            Stay signed in
          </Button>
          <Button variant="destructive" leftIcon={<LogOut />} onClick={() => close(true)} disabled={saving}>
            Discard and sign out
          </Button>
          <Button leftIcon={<CloudUpload />} onClick={() => void save()} loading={saving} loadingText="Saving…">
            Save and sign out
          </Button>
        </div>
      }
    >
      {failed && (
        <Alert variant="danger" live>
          Couldn’t save right now (offline, or the workout changed on another device). Stay signed in to keep it, or discard it.
        </Alert>
      )}
    </Dialog>
  )
}

export default SignOutWorkoutDialog
