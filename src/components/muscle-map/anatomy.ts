/**
 * The muscle diagram artwork (FIT-32): original front and back anatomy drawn for Fitness AI, no
 * third-party images (docs/asset-licenses.md). Both views share one body: the same silhouette and
 * the same limb segments, so muscles line up between them.
 *
 * Each shape is drawn for the figure's half on the viewer's left and mirrored when rendered. Every
 * catalog muscle appears in at least one view (tested).
 */
import type { Muscle } from '@/constants/exercise-catalog'
import { band, mirror, segmentOutline, smoothPath, type Point, type Segment } from '@/components/muscle-map/geometry'

export type MuscleView = 'front' | 'back'

const UPPER_ARM: Segment = { top: [52, 98], bottom: [41, 180], widths: [24, 23, 21, 18, 15] }
const FOREARM: Segment = { top: [41, 180], bottom: [27, 250], widths: [19, 19, 16, 12, 10] }
const THIGH: Segment = { top: [80, 246], bottom: [79, 336], widths: [40, 36, 31, 26, 21] }
const SHANK: Segment = { top: [79, 338], bottom: [80, 404], widths: [21, 25, 20, 14, 10] }

/**
 * Centre pieces (head, neck, torso) are drawn as one symmetric outline from the centre line round
 * the left side and back: splitting them at the centre would make the spline overshoot there.
 */
const HEAD: Point[] = [[100, 8], [92, 9], [85, 14], [81, 24], [81, 36], [84, 46], [90, 55], [100, 60]]
const NECK: Point[] = [[100, 46], [91, 46], [90, 64], [82, 76], [100, 78]]
const TORSO: Point[] = [[100, 72], [88, 74], [72, 80], [58, 84], [50, 94], [54, 114], [60, 136], [64, 160], [66, 184], [66, 206], [64, 226], [64, 244], [72, 258], [86, 266], [100, 268]]
const symmetric = (half: readonly Point[]) => [...half, ...mirror(half).slice(1, -1)]

/** Body pieces (one side); they overlap at the joints and render as one silhouette. */
const BODY: Point[][] = [
  segmentOutline(UPPER_ARM),
  segmentOutline(FOREARM),
  [[24, 246], [17, 256], [15, 272], [19, 287], [25, 291], [31, 284], [35, 266], [33, 250]],
  segmentOutline(THIGH),
  segmentOutline(SHANK),
  [[68, 322], [66, 338], [70, 350], [88, 350], [92, 336], [90, 322]],
  [[73, 398], [67, 410], [68, 421], [85, 424], [91, 416], [88, 400]],
]

/** A muscle's shapes: drawn on the left and mirrored, or (`centre`) one symmetric shape across the centre line. */
type Shapes = Partial<Record<Muscle, Point[][] | { centre: Point[] }>>

/** The side delts look the same from the front and the back. */
const SIDE_DELTS: Point[][] = [[[59, 84], [49, 88], [42, 98], [39, 112], [41, 124], [46, 132], [49, 116], [52, 98]]]

const FRONT: Shapes = {
  traps: [[[93, 62], [88, 70], [78, 78], [66, 83], [78, 84], [89, 79], [95, 72]]],
  'front-delts': [[[72, 84], [63, 85], [56, 92], [52, 104], [52, 118], [55, 130], [60, 120], [64, 104], [70, 93]]],
  'side-delts': SIDE_DELTS,
  'upper-chest': [[[98, 86], [86, 84], [74, 87], [67, 95], [68, 103], [84, 103], [98, 104]]],
  chest: [[[98, 107], [84, 106], [69, 105], [63, 112], [63, 124], [68, 136], [80, 143], [91, 144], [98, 141]]],
  lats: [[[63, 130], [61, 142], [63, 158], [67, 154], [67, 140]]],
  triceps: [band(UPPER_ARM, 0.32, 0.62, -1, -0.55)],
  brachialis: [band(UPPER_ARM, 0.55, 0.99, -1, -0.42)],
  biceps: [band(UPPER_ARM, 0.22, 0.97, -0.45, 0.9)],
  brachioradialis: [band(FOREARM, 0, 0.8, -1, -0.08, 0.4)],
  'forearm-flexors': [band(FOREARM, 0.02, 0.96, -0.08, 1, 0.4)],
  abs: [
    [[98, 146], [89, 147], [88, 164], [98, 164]],
    [[98, 168], [88, 168], [87, 186], [98, 186]],
    [[98, 190], [87, 190], [87, 208], [98, 208]],
    [[98, 212], [87, 212], [88, 232], [93, 248], [98, 252], [98, 232]],
  ],
  obliques: [[[85, 146], [76, 146], [67, 154], [65, 174], [67, 198], [68, 218], [75, 234], [84, 240], [85, 210], [85, 180]]],
  'hip-flexors': [[[72, 242], [68, 252], [74, 262], [84, 270], [91, 272], [88, 260], [80, 248]]],
  quads: [band(THIGH, 0.08, 0.97, -1, -0.24, 0.4), band(THIGH, 0.12, 0.9, -0.26, 0.4, 0.4), band(THIGH, 0.5, 1, 0.36, 0.95, 0.4)],
  adductors: [band(THIGH, 0.02, 0.52, 0.46, 1, 0.45)],
  calves: [band(SHANK, 0.03, 0.64, 0.2, 1, 0.45), band(SHANK, 0.06, 0.56, -1, -0.55, 0.45)],
}

const BACK: Shapes = {
  traps: { centre: [[100, 60], [91, 66], [80, 76], [64, 84], [74, 90], [84, 102], [90, 126], [96, 158], [100, 168]] },
  'rear-delts': [[[66, 86], [58, 89], [53, 100], [53, 116], [56, 128], [61, 114], [66, 98]]],
  'side-delts': SIDE_DELTS,
  'upper-back': [[[84, 108], [74, 102], [65, 108], [64, 122], [74, 132], [86, 128], [88, 118]]],
  lats: [[[88, 132], [76, 136], [66, 130], [63, 144], [66, 166], [74, 190], [84, 208], [92, 210], [92, 178], [90, 152]]],
  'lower-back': [[[97, 168], [93, 176], [91, 198], [91, 222], [93, 236], [98, 240], [98, 216], [98, 192]]],
  obliques: [[[67, 174], [66, 196], [68, 220], [78, 232], [84, 222], [76, 200]]],
  triceps: [band(UPPER_ARM, 0.2, 0.95, -0.1, 0.95), band(UPPER_ARM, 0.22, 0.86, -1, -0.12)],
  brachioradialis: [band(FOREARM, 0, 0.42, -1, -0.5)],
  'forearm-extensors': [band(FOREARM, 0.06, 0.95, -0.55, 0.45, 0.45)],
  'forearm-flexors': [band(FOREARM, 0.06, 0.82, 0.45, 1)],
  glutes: [[[97, 240], [84, 236], [70, 242], [65, 258], [70, 274], [84, 281], [97, 279], [98, 260]]],
  hamstrings: [band(THIGH, 0.4, 0.98, -1, -0.02, 0.4), band(THIGH, 0.4, 0.98, 0.02, 0.76, 0.4)],
  adductors: [band(THIGH, 0.3, 0.72, 0.74, 1, 0.45)],
  calves: [band(SHANK, 0.02, 0.6, -1, -0.02, 0.5), band(SHANK, 0.02, 0.68, 0.02, 1, 0.5), band(SHANK, 0.6, 0.86, -0.7, 0.7, 0.6)],
}

/** Path data for one muscle in one view: both halves of the body in a single path. */
export type MusclePaths = ReadonlyMap<Muscle, string>

function pathsOf(shapes: Shapes): MusclePaths {
  const entries = Object.entries(shapes) as [Muscle, Point[][] | { centre: Point[] }][]
  return new Map(
    entries.map(([muscle, shape]) => [
      muscle,
      'centre' in shape ? smoothPath(symmetric(shape.centre)) : shape.flatMap((points) => [smoothPath(points), smoothPath(mirror(points))]).join(''),
    ]),
  )
}

/**
 * The silhouette: head, then every body piece on both sides. Separate paths, because the pieces
 * overlap at the joints and a single path could cut holes where windings cancel.
 */
export const BODY_PATHS: readonly string[] = [
  ...[HEAD, NECK, TORSO].map((half) => smoothPath(symmetric(half))),
  ...BODY.flatMap((piece) => [smoothPath(piece), smoothPath(mirror(piece))]),
]

export const MUSCLE_PATHS: Readonly<Record<MuscleView, MusclePaths>> = {
  front: pathsOf(FRONT),
  back: pathsOf(BACK),
}
