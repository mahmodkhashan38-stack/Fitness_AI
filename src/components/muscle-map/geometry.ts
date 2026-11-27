/**
 * Geometry for the muscle diagrams (FIT-32): smooth closed outlines through control points, and
 * limb muscles laid out along a limb segment so they always fit inside it.
 *
 * Coordinates are in the diagram's 200 × 432 viewBox. Shapes are drawn for the figure's half on the
 * viewer's left (x < 100) and mirrored about x = 100 when rendered.
 */
import type { Muscle } from '@/constants/exercise-catalog'

export type Point = readonly [number, number]

export type MuscleState = 'primary' | 'secondary' | 'inactive'

/** Every muscle has exactly one state; primary wins over secondary if a muscle is listed twice. */
export function muscleState(muscle: Muscle, primary: readonly Muscle[], secondary: readonly Muscle[]): MuscleState {
  if (primary.includes(muscle)) return 'primary'
  if (secondary.includes(muscle)) return 'secondary'
  return 'inactive'
}

export const VIEWBOX_WIDTH = 200
export const VIEWBOX_HEIGHT = 432

const round = (value: number) => Math.round(value * 10) / 10

/** Closed Catmull-Rom spline through the points, as cubic Bézier path data. */
export function smoothPath(points: readonly Point[]): string {
  const n = points.length
  const at = (i: number) => points[((i % n) + n) % n]!
  let d = `M${round(at(0)[0])} ${round(at(0)[1])}`
  for (let i = 0; i < n; i += 1) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)]
    const c1x = p1[0] + (p2[0] - p0[0]) / 6
    const c1y = p1[1] + (p2[1] - p0[1]) / 6
    const c2x = p2[0] - (p3[0] - p1[0]) / 6
    const c2y = p2[1] - (p3[1] - p1[1]) / 6
    d += `C${round(c1x)} ${round(c1y)} ${round(c2x)} ${round(c2y)} ${round(p2[0])} ${round(p2[1])}`
  }
  return `${d}Z`
}

/**
 * A limb segment from `top` to `bottom`, with its width sampled evenly along it. Lateral positions
 * run from u = −1 (outer edge, smaller x) to u = 1 (inner edge).
 */
export interface Segment {
  top: Point
  bottom: Point
  widths: readonly number[]
}

function sampleWidth(widths: readonly number[], t: number): number {
  const clamped = Math.min(Math.max(t, 0), 1)
  const last = widths.length - 1
  const i = Math.min(Math.floor(clamped * last), last - 1)
  const f = clamped * last - i
  return widths[i]! * (1 - f) + widths[i + 1]! * f
}

export function pointOn(segment: Segment, t: number, u: number): Point {
  const [x0, y0] = segment.top
  const [x1, y1] = segment.bottom
  const length = Math.hypot(x1 - x0, y1 - y0)
  // Unit normal pointing to the outer side (smaller x).
  let nx = -(y1 - y0) / length
  let ny = (x1 - x0) / length
  if (nx > 0) [nx, ny] = [-nx, -ny]
  const half = sampleWidth(segment.widths, t) / 2
  const cx = x0 + (x1 - x0) * t
  const cy = y0 + (y1 - y0) * t
  return [cx - nx * u * half, cy - ny * u * half]
}

/** The segment's outline with rounded caps, so joints blend into the next segment. */
export function segmentOutline(segment: Segment, steps = 10, cap = 0.05): Point[] {
  const outer: Point[] = []
  const inner: Point[] = []
  for (let i = 0; i <= steps; i += 1) {
    outer.push(pointOn(segment, i / steps, -1))
    inner.unshift(pointOn(segment, i / steps, 1))
  }
  const bottom = [pointOn(segment, 1 + cap * 0.7, -0.6), pointOn(segment, 1 + cap, 0), pointOn(segment, 1 + cap * 0.7, 0.6)]
  const top = [pointOn(segment, -cap * 0.7, 0.6), pointOn(segment, -cap, 0), pointOn(segment, -cap * 0.7, -0.6)]
  return [...outer, ...bottom, ...inner, ...top]
}

/**
 * A muscle lying along a segment between t0 and t1 (length) and u0 and u1 (width), narrowing to
 * points at both ends (`tip`: lower = blunter). A small gap keeps neighbouring muscles apart.
 */
export function band(segment: Segment, t0: number, t1: number, u0: number, u1: number, tip = 0.3, gap = 0.04, steps = 10): Point[] {
  const a = u0 + gap
  const b = u1 - gap
  const mid = (a + b) / 2
  const shape = (t: number) => Math.max(0, Math.sin((Math.PI * (t - t0)) / (t1 - t0))) ** tip
  const ts = Array.from({ length: steps + 1 }, (_, i) => t0 + ((t1 - t0) * i) / steps)
  const side = (u: number, list: number[]) => list.map((t) => pointOn(segment, t, mid + (u - mid) * shape(t)))
  return [...side(a, ts).slice(0, -1), ...side(b, [...ts].reverse()).slice(0, -1)]
}

/** The same points mirrored about the figure's centre line. */
export function mirror(points: readonly Point[]): Point[] {
  return points.map(([x, y]) => [VIEWBOX_WIDTH - x, y] as const).reverse()
}
