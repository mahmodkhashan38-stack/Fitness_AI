import { ImagePlus, Minus, Plus, Trash2, UserRound } from 'lucide-react'
import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { Alert, Button, Dialog, IconButton, ProgressBar } from '@/components/ui'
import { PROFILE_IMAGE_ACCEPT, PROFILE_IMAGE_MAX_BYTES, PROFILE_IMAGE_MESSAGES, PROFILE_IMAGE_SPECS, PROFILE_IMAGE_TYPES } from '@/constants/profile-images'
import { useAuth } from '@/hooks/useAuth'
import { removeProfileImage, toProfileImageError, uploadProfileImage } from '@/services/api/profile-images'
import type { ProfileImageKind } from '@/types/profile-images'
import { cn } from '@/utils/cn'
import { clampView, cropArea, imagePlacement, INITIAL_CROP_VIEW, isLargeEnough, maxZoom, panView, type CropView, type ImageSize } from '@/utils/crop'

const COPY: Record<ProfileImageKind, { title: string; choose: string; remove: string; removeQuestion: string; removeDetail: string; save: string; saved: string; removed: string }> = {
  avatar: {
    title: 'Profile photo',
    choose: 'Choose a photo',
    remove: 'Remove photo',
    removeQuestion: 'Remove your profile photo?',
    removeDetail: 'The default picture will be shown instead.',
    save: 'Save photo',
    saved: 'Profile photo updated.',
    removed: 'Profile photo removed.',
  },
  cover: {
    title: 'Cover image',
    choose: 'Choose an image',
    remove: 'Remove cover',
    removeQuestion: 'Remove your cover image?',
    removeDetail: 'The default cover will be shown instead.',
    save: 'Save cover',
    saved: 'Cover image updated.',
    removed: 'Cover image removed.',
  },
}

interface Selected {
  file: File
  url: string
  size: ImageSize
}

/** Checks the chosen file and reads its displayed size (orientation applied). */
function loadSelection(file: File, kind: ProfileImageKind): Promise<Selected> {
  if (!(PROFILE_IMAGE_TYPES as readonly string[]).includes(file.type)) return Promise.reject(new Error(PROFILE_IMAGE_MESSAGES.type))
  if (file.size > PROFILE_IMAGE_MAX_BYTES) return Promise.reject(new Error(PROFILE_IMAGE_MESSAGES.size))
  const url = URL.createObjectURL(file)
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => {
      const size = { width: image.naturalWidth, height: image.naturalHeight }
      const spec = PROFILE_IMAGE_SPECS[kind]
      if (!size.width || !size.height) {
        URL.revokeObjectURL(url)
        reject(new Error(PROFILE_IMAGE_MESSAGES.unreadable))
      } else if (!isLargeEnough(size, spec.aspect, { width: spec.minWidth, height: spec.minHeight })) {
        URL.revokeObjectURL(url)
        reject(new Error(`This image is too small. Choose one at least ${spec.minWidth} × ${spec.minHeight} pixels.`))
      } else {
        resolve({ file, url, size })
      }
    }
    image.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error(PROFILE_IMAGE_MESSAGES.unreadable))
    }
    image.src = url
  })
}

export interface ProfileImageDialogProps {
  kind: ProfileImageKind
  open: boolean
  onClose: () => void
  /** Called with a short confirmation after a successful upload or removal. */
  onChanged: (message: string) => void
}

/**
 * Change or remove the profile photo or the cover: choose a file, position and zoom it in a frame of
 * the final shape, then upload it with progress. Removing asks for confirmation first.
 */
function ProfileImageDialog({ kind, open, onClose, onChanged }: ProfileImageDialogProps) {
  const { user, showUpdatedUser } = useAuth()
  const copy = COPY[kind]
  const spec = PROFILE_IMAGE_SPECS[kind]
  const currentUrl = kind === 'avatar' ? (user?.avatarUrl ?? null) : (user?.coverUrl ?? null)

  const [selected, setSelected] = useState<Selected | null>(null)
  const [view, setView] = useState<CropView>(INITIAL_CROP_VIEW)
  const [confirmingRemove, setConfirmingRemove] = useState(false)
  const [busy, setBusy] = useState<'reading' | 'uploading' | 'removing' | null>(null)
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const upload = useRef<AbortController | null>(null)
  const frame = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number; x: number; y: number } | null>(null)
  const instructionsId = useId()

  // Object URLs are released when replaced, and when the dialog goes away.
  useEffect(() => {
    if (!selected) return
    return () => URL.revokeObjectURL(selected.url)
  }, [selected])
  useEffect(() => () => upload.current?.abort(), [])

  const reset = () => {
    upload.current?.abort()
    upload.current = null
    setSelected(null)
    setView(INITIAL_CROP_VIEW)
    setConfirmingRemove(false)
    setBusy(null)
    setProgress(0)
    setError(null)
  }

  const close = () => {
    reset()
    onClose()
  }

  const chooseFile = () => {
    setError(null)
    fileInput.current?.click()
  }

  const onFileChosen = (file: File | undefined) => {
    if (fileInput.current) fileInput.current.value = ''
    if (!file) return
    setBusy('reading')
    setError(null)
    loadSelection(file, kind).then(
      (selection) => {
        setSelected(selection)
        setView(INITIAL_CROP_VIEW)
        setBusy(null)
      },
      (reason: unknown) => {
        setBusy(null)
        setError(reason instanceof Error ? reason.message : PROFILE_IMAGE_MESSAGES.unreadable)
      },
    )
  }

  const zoomLimit = selected ? maxZoom(selected.size, spec.aspect, { width: spec.minWidth, height: spec.minHeight }) : 1
  const area = selected ? cropArea(view, selected.size, spec.aspect) : null
  const updateView = (next: CropView) => selected && setView(clampView(next, selected.size, spec.aspect, zoomLimit))
  const zoomBy = (delta: number) => updateView({ ...view, zoom: Math.round((view.zoom + delta) * 100) / 100 })

  const pan = (dx: number, dy: number) => {
    if (!selected || !frame.current) return
    setView(panView(view, dx, dy, frame.current.clientWidth, selected.size, spec.aspect, zoomLimit))
  }

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (busy) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current
    if (!start || start.id !== event.pointerId) return
    drag.current = { id: start.id, x: event.clientX, y: event.clientY }
    pan(event.clientX - start.x, event.clientY - start.y)
  }
  const endDrag = () => {
    drag.current = null
  }

  const onFrameKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Each arrow press moves the image by 5% of the frame (as if the frame were 100 px wide).
    const moves: Record<string, [number, number]> = { ArrowLeft: [5, 0], ArrowRight: [-5, 0], ArrowUp: [0, 5], ArrowDown: [0, -5] }
    const move = moves[event.key]
    if (move && selected) setView(panView(view, move[0], move[1] / spec.aspect, 100, selected.size, spec.aspect, zoomLimit))
    else if (event.key === '+' || event.key === '=') zoomBy(0.1)
    else if (event.key === '-' || event.key === '_') zoomBy(-0.1)
    else return
    event.preventDefault()
  }

  const save = () => {
    if (!selected || !area) return
    const controller = new AbortController()
    upload.current = controller
    setBusy('uploading')
    setProgress(0)
    setError(null)
    uploadProfileImage(kind, selected.file, area, { signal: controller.signal, onProgress: setProgress }).then(
      (updated) => {
        upload.current = null
        showUpdatedUser(updated)
        reset()
        onChanged(copy.saved)
        onClose()
      },
      (reason: unknown) => {
        upload.current = null
        setBusy(null)
        const message = toProfileImageError(reason)
        if (message) setError(message)
      },
    )
  }

  const remove = () => {
    setBusy('removing')
    setError(null)
    removeProfileImage(kind).then(
      (updated) => {
        showUpdatedUser(updated)
        reset()
        onChanged(copy.removed)
        onClose()
      },
      (reason: unknown) => {
        setBusy(null)
        setError(toProfileImageError(reason) ?? 'Something went wrong. Please try again.')
      },
    )
  }

  const placement = area ? imagePlacement(area) : null
  const uploading = busy === 'uploading'

  let footer
  if (selected) {
    footer = uploading ? (
      <Button variant="outline" onClick={() => upload.current?.abort()}>
        Cancel upload
      </Button>
    ) : (
      <>
        <Button variant="outline" onClick={() => setSelected(null)}>
          Back
        </Button>
        <Button onClick={save}>{copy.save}</Button>
      </>
    )
  } else if (confirmingRemove) {
    footer = (
      <>
        <Button variant="outline" onClick={() => setConfirmingRemove(false)} disabled={busy === 'removing'}>
          Keep it
        </Button>
        <Button variant="destructive" onClick={remove} loading={busy === 'removing'} loadingText="Removing…" data-autofocus>
          {copy.remove}
        </Button>
      </>
    )
  } else {
    footer = (
      <>
        {currentUrl && (
          <Button variant="outline" leftIcon={<Trash2 aria-hidden="true" />} onClick={() => setConfirmingRemove(true)}>
            {copy.remove}
          </Button>
        )}
        <Button leftIcon={<ImagePlus aria-hidden="true" />} onClick={chooseFile} loading={busy === 'reading'} loadingText="Opening…" data-autofocus>
          {copy.choose}
        </Button>
      </>
    )
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title={confirmingRemove ? copy.removeQuestion : copy.title}
      description={
        confirmingRemove
          ? copy.removeDetail
          : selected
            ? 'Drag the image or use the arrow keys to position it, and zoom to frame it.'
            : `JPG, PNG or WebP, up to 10 MB. Only you can see it.`
      }
      size={kind === 'cover' ? 'lg' : 'md'}
      closeOnBackdropClick={!busy}
      alert={confirmingRemove}
      footer={footer}
    >
      <div className="flex flex-col gap-4">
        <input
          ref={fileInput}
          type="file"
          accept={PROFILE_IMAGE_ACCEPT}
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          data-testid={`${kind}-file-input`}
          onChange={(event) => onFileChosen(event.target.files?.[0])}
        />

        {selected && placement ? (
          <>
            <div
              ref={frame}
              tabIndex={0}
              role="group"
              aria-label={`Position the ${spec.label}`}
              aria-describedby={instructionsId}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              onKeyDown={onFrameKeyDown}
              data-testid="crop-frame"
              className={cn(
                'focus-ring relative w-full touch-none overflow-hidden rounded-control bg-surface-muted select-none',
                busy ? 'cursor-default' : 'cursor-grab active:cursor-grabbing',
                kind === 'avatar' ? 'mx-auto aspect-square max-w-80' : 'aspect-[3/1]',
              )}
            >
              <img
                src={selected.url}
                alt=""
                draggable={false}
                className="pointer-events-none absolute max-w-none"
                style={{ left: `${placement.left}%`, top: `${placement.top}%`, width: `${placement.width}%`, height: `${placement.height}%` }}
              />
              {kind === 'avatar' && (
                <span className="pointer-events-none absolute inset-0 rounded-full shadow-[0_0_0_9999px_rgb(0_0_0/0.45)]" aria-hidden="true" />
              )}
            </div>
            <p id={instructionsId} className="sr-only">
              Use the arrow keys to move the image and the plus and minus keys to zoom.
            </p>
            <div className="flex items-center gap-2">
              <IconButton label="Zoom out" icon={<Minus />} variant="outline" size="sm" onClick={() => zoomBy(-0.25)} disabled={uploading || view.zoom <= 1} />
              <input
                type="range"
                aria-label="Zoom"
                min={1}
                max={zoomLimit}
                step={0.01}
                value={view.zoom}
                disabled={uploading || zoomLimit <= 1}
                onChange={(event) => updateView({ ...view, zoom: Number(event.target.value) })}
                className="h-11 min-w-0 flex-1 cursor-pointer accent-primary disabled:cursor-default"
              />
              <IconButton label="Zoom in" icon={<Plus />} variant="outline" size="sm" onClick={() => zoomBy(0.25)} disabled={uploading || view.zoom >= zoomLimit} />
            </div>
          </>
        ) : (
          !confirmingRemove && <CurrentImage kind={kind} url={currentUrl} name={user?.name ?? ''} />
        )}

        {uploading && (
          <ProgressBar
            label={progress < 1 ? 'Uploading…' : 'Processing…'}
            value={Math.round(progress * 100)}
            valueText={progress < 1 ? `${Math.round(progress * 100)}%` : 'Almost done'}
          />
        )}
        {error && (
          <Alert variant="danger" live>
            {error}
          </Alert>
        )}
      </div>
    </Dialog>
  )
}

function CurrentImage({ kind, url, name }: { kind: ProfileImageKind; url: string | null; name: string }) {
  if (kind === 'avatar') {
    return (
      <div className="flex justify-center py-2">
        <span className="flex size-32 items-center justify-center overflow-hidden rounded-full bg-primary-subtle text-accent ring-1 ring-border">
          {url ? <img src={url} alt={`Current profile photo of ${name}`} className="size-full object-cover" /> : <UserRound className="size-16" aria-label="No profile photo yet" role="img" strokeWidth={1.75} />}
        </span>
      </div>
    )
  }
  return url ? (
    <img src={url} alt="Current cover image" className="aspect-[3/1] w-full rounded-control object-cover" />
  ) : (
    <p className="rounded-control bg-surface-muted px-4 py-6 text-center text-body-sm text-foreground-muted">No cover image yet. The default cover is shown.</p>
  )
}

export default ProfileImageDialog
