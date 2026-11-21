/**
 * A short, non-identifying label for a login session (FIT-16), such as "Chrome on Windows", so
 * users can tell their sessions apart. Only this label is stored: never the raw User-Agent, the
 * IP address or a location. No library: a few well-known tokens are enough for a label, and an
 * unrecognised client simply has no label ("Unknown device" in the app).
 */
export const DEVICE_LABEL_MAX_LENGTH = 60

const BROWSERS: [RegExp, string][] = [
  // Order matters: Edge, Opera and Samsung Internet also say "Chrome"; Chrome also says "Safari".
  [/\bEdg(?:e|A|iOS)?\//, 'Edge'],
  [/\b(?:OPR|Opera)\//, 'Opera'],
  [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\b(?:Firefox|FxiOS)\//, 'Firefox'],
  [/\b(?:Chrome|CriOS|Chromium)\//, 'Chrome'],
  [/\bVersion\/[\d.]+.*\bSafari\//, 'Safari'],
]

const SYSTEMS: [RegExp, string][] = [
  [/\b(?:iPhone|iPod)\b/, 'iPhone'],
  [/\biPad\b/, 'iPad'],
  [/\bAndroid\b/, 'Android'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bWindows\b/, 'Windows'],
  [/\bMac OS X\b|\bMacintosh\b/, 'macOS'],
  [/\bLinux\b/, 'Linux'],
]

const find = (rules: [RegExp, string][], value: string) => rules.find(([pattern]) => pattern.test(value))?.[1]

export function describeDevice(userAgent: string | undefined): string | undefined {
  if (!userAgent) return undefined
  // Bounded input for the patterns; the label never contains any of it verbatim.
  const value = userAgent.slice(0, 512)
  const browser = find(BROWSERS, value)
  const system = find(SYSTEMS, value)
  if (browser && system) return `${browser} on ${system}`
  return browser ?? system
}
