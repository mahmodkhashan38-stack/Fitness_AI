import { Pause, Play, SkipForward } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { Button, ProgressBar } from '@/components/ui'
import { restOverAlert } from '@/features/workouts/session/alerts'
import { describeDuration, formatDuration, restView } from '@/features/workouts/session/timers'
import type { RestTimer } from '@/types/workout-session'
import { cn } from '@/utils/cn'

export interface RestTimerPanelProps {
  timer: RestTimer
  now: number
  onAction: (action: 'pause' | 'resume' | 'skip' | 'plus' | 'minus') => void
}

/**
 * The rest countdown (FIT-41): remaining time, ±15 s, pause/resume and skip. When it reaches zero
 * while the app is open it plays a short tone and vibrates where supported, once per countdown.
 */
function RestTimerPanel({ timer, now, onAction }: RestTimerPanelProps) {
  const view = restView(timer, now)
  const alerted = useRef<string | null>(null)
  const key = `${timer.afterSetId}:${timer.startedAt}`

  useEffect(() => {
    // Only when it runs out while the screen is visible, never for a countdown that ran out while away.
    if (view.state !== 'expired' || alerted.current === key) return
    alerted.current = key
    if (document.visibilityState === 'visible' && view.remainingMs > -3_000) restOverAlert()
  }, [view.state, view.remainingMs, key])

  if (view.state === 'none' || view.state === 'dismissed') return null
  const expired = view.state === 'expired'
  const paused = view.state === 'paused'
  const remaining = Math.max(0, view.remainingMs)
  return (
    <section
      aria-label="Rest timer"
      className={cn('flex flex-col gap-3 rounded-card border p-3', expired ? 'border-success bg-success-subtle' : 'border-border bg-surface-elevated')}
      data-testid="rest-timer"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex flex-col">
          <span className="text-caption font-semibold tracking-wide text-foreground-muted uppercase">{expired ? 'Rest done' : paused ? 'Rest paused' : 'Rest'}</span>
          <span role="timer" aria-label={`Rest ${expired ? 'done' : `remaining ${describeDuration(remaining)}`}`} className="text-h2 font-semibold text-foreground tabular-nums" data-testid="rest-remaining">
            {expired ? `+${formatDuration(-view.remainingMs)}` : formatDuration(remaining + 999)}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <Button variant="outline" size="md" onClick={() => onAction('minus')} disabled={expired}>
            −15 s<span className="sr-only"> of rest</span>
          </Button>
          <Button variant="outline" size="md" onClick={() => onAction('plus')}>
            +15 s<span className="sr-only"> of rest</span>
          </Button>
        </div>
      </div>
      <ProgressBar value={Math.min(view.elapsedMs, view.totalMs)} max={Math.max(view.totalMs, 1)} label="Rest progress" hideLabel size="sm" tone={expired ? 'success' : 'primary'} />
      <div className="grid grid-cols-2 gap-2">
        {!expired && (
          <Button variant="secondary" leftIcon={paused ? <Play /> : <Pause />} onClick={() => onAction(paused ? 'resume' : 'pause')}>
            {paused ? 'Resume' : 'Pause'}
          </Button>
        )}
        <Button variant="ghost" leftIcon={<SkipForward />} onClick={() => onAction('skip')} className={cn(expired && 'col-span-2')}>
          {expired ? 'Dismiss' : 'Skip rest'}
        </Button>
      </div>
      <p className="sr-only" role="status">
        {expired ? 'Rest finished. Start your next set when ready.' : ''}
      </p>
    </section>
  )
}

export default RestTimerPanel
