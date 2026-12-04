/**
 * The "rest is over" alert (FIT-41): a short tone (Web Audio) and a vibration, only while the app is
 * open and only where the browser supports them. Browsers allow audio only after a user gesture,
 * so the audio context is created on the first tap in the workout screen. Nothing is promised while
 * the screen is locked or the app is in the background (iOS suspends it; the timer is simply right
 * again when the user returns).
 */
type AudioContextConstructor = typeof AudioContext

let context: AudioContext | null = null

function audioConstructor(): AudioContextConstructor | null {
  if (typeof window === 'undefined') return null
  const candidate = window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioContextConstructor }).webkitAudioContext
  return candidate ?? null
}

/** Call from a user gesture (tap). Safe to call repeatedly. */
export function unlockAudio(): void {
  try {
    const Constructor = audioConstructor()
    if (!Constructor) return
    context ??= new Constructor()
    if (context.state === 'suspended') void context.resume()
  } catch {
    context = null
  }
}

export const canVibrate = () => typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function'

export function restOverAlert(): void {
  try {
    if (context && context.state === 'running') {
      const oscillator = context.createOscillator()
      const gain = context.createGain()
      oscillator.type = 'sine'
      oscillator.frequency.value = 880
      gain.gain.setValueAtTime(0.0001, context.currentTime)
      gain.gain.exponentialRampToValueAtTime(0.25, context.currentTime + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.35)
      oscillator.connect(gain).connect(context.destination)
      oscillator.start()
      oscillator.stop(context.currentTime + 0.4)
    }
  } catch {
    // No sound on this device.
  }
  if (canVibrate()) navigator.vibrate([200, 100, 200])
}
