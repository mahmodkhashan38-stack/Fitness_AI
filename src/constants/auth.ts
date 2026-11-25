/** Show the cold-start hint ("Waking up Fitness AI…") after a session check takes this long. */
export const SLOW_THRESHOLD_MS = 4_000

/** Delays between automatic session checks while the server is unreachable (last value repeats). */
export const RETRY_DELAYS_MS = [2_000, 4_000, 8_000, 15_000, 30_000] as const

/** Upper bound for any automatic session re-check delay, including a server's Retry-After. */
export const MAX_RETRY_DELAY_MS = 5 * 60_000

/**
 * A session check still running this long when the app returns to the foreground is restarted
 * instead of awaited: iOS suspends an installed web app's requests in the background, and a
 * request that was cut off may otherwise only fail at its 70-second timeout.
 */
export const STALE_CHECK_MS = 10_000

/** Foreground and focus events (which often fire together) re-check at most this often. */
export const RESUME_CHECK_MIN_INTERVAL_MS = 3_000

/** A manual "Try again" never starts a check sooner than this after the previous one. */
export const MANUAL_RETRY_MIN_INTERVAL_MS = 2_000

/** After this long without reaching the server, the status says it is taking longer than usual. */
export const LONG_OUTAGE_MS = 3 * 60_000

/** Password length rules, as the API counts them (after NFKC normalisation). */
export const PASSWORD_MIN_LENGTH = 12
export const PASSWORD_MAX_LENGTH = 128
