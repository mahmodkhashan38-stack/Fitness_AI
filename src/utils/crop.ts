import type { CropArea } from '@/types/profile-images'

/**
 * Geometry of the crop editor. The frame has a fixed aspect ratio (1 for the photo, 3 for the
 * cover); the image always covers it. The view is a zoom (1 = the whole frame filled with as much
 * of the image as fits) and the centre of the frame in image fractions (0–1).
 */
export interface CropView {
  zoom: number
  centerX: number
  centerY: number
}

export interface ImageSize {
  width: number
  height: number
}

export const MAX_CROP_ZOOM = 4
export const INITIAL_CROP_VIEW: CropView = { zoom: 1, centerX: 0.5, centerY: 0.5 }

/** Fraction of the image's width and height visible in the frame at zoom 1. */
function visibleAtZoomOne(image: ImageSize, aspect: number) {
  return image.width / image.height > aspect
    ? { width: (aspect * image.height) / image.width, height: 1 }
    : { width: 1, height: image.width / (aspect * image.height) }
}

/** The highest zoom that still keeps at least `min` source pixels (and never more than MAX_CROP_ZOOM). */
export function maxZoom(image: ImageSize, aspect: number, min: ImageSize): number {
  const visible = visibleAtZoomOne(image, aspect)
  const byPixels = Math.min((visible.width * image.width) / min.width, (visible.height * image.height) / min.height)
  return Math.max(1, Math.min(MAX_CROP_ZOOM, byPixels))
}

/** Whether the image has enough pixels for the shape at all. */
export function isLargeEnough(image: ImageSize, aspect: number, min: ImageSize): boolean {
  const visible = visibleAtZoomOne(image, aspect)
  return visible.width * image.width >= min.width - 0.5 && visible.height * image.height >= min.height - 0.5
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

/** Keeps the zoom in range and the frame inside the image. */
export function clampView(view: CropView, image: ImageSize, aspect: number, zoomLimit = MAX_CROP_ZOOM): CropView {
  const zoom = clamp(view.zoom, 1, Math.max(1, zoomLimit))
  const visible = visibleAtZoomOne(image, aspect)
  const halfWidth = visible.width / zoom / 2
  const halfHeight = visible.height / zoom / 2
  return { zoom, centerX: clamp(view.centerX, halfWidth, 1 - halfWidth), centerY: clamp(view.centerY, halfHeight, 1 - halfHeight) }
}

/** The part of the image inside the frame, as fractions (what the API crops). */
export function cropArea(view: CropView, image: ImageSize, aspect: number): CropArea {
  const visible = visibleAtZoomOne(image, aspect)
  const width = visible.width / view.zoom
  const height = visible.height / view.zoom
  return { x: clamp(view.centerX - width / 2, 0, 1 - width), y: clamp(view.centerY - height / 2, 0, 1 - height), width, height }
}

/** Moves the image by a drag of (dx, dy) screen pixels in a frame `frameWidth` pixels wide. */
export function panView(view: CropView, dx: number, dy: number, frameWidth: number, image: ImageSize, aspect: number, zoomLimit?: number): CropView {
  if (frameWidth <= 0) return view
  const area = cropArea(view, image, aspect)
  const frameHeight = frameWidth / aspect
  // Dragging the image right shows more of its left side: the frame's centre moves left.
  return clampView({ ...view, centerX: view.centerX - (dx * area.width) / frameWidth, centerY: view.centerY - (dy * area.height) / frameHeight }, image, aspect, zoomLimit)
}

/** Position and size of the image element inside the frame, in % of the frame. */
export function imagePlacement(area: CropArea) {
  return { left: (-area.x / area.width) * 100, top: (-area.y / area.height) * 100, width: 100 / area.width, height: 100 / area.height }
}
