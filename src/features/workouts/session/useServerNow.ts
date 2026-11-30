import { useEffect, useState } from 'react'
import { serverClock } from '@/features/workouts/session/timers'

/**
 * The server-corrected time, redrawn every second while `active` (FIT-41). The interval only
 * redraws: every value is worked out from timestamps, so a throttled or suspended tab is right
 * again at the next tick, and a return to the foreground redraws at once.
 */
export function useServerNow(offsetMs: number, active = true): number {
  const [now, setNow] = useState(() => serverClock(offsetMs))
  useEffect(() => {
    const tick = () => setNow(serverClock(offsetMs))
    tick()
    if (!active) return
    const interval = window.setInterval(tick, 1000)
    const onVisible = () => document.visibilityState === 'visible' && tick()
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', tick)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', tick)
    }
  }, [offsetMs, active])
  return now
}
