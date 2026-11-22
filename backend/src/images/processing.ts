import sharp, { type Metadata } from 'sharp'
import { HttpError } from '../utils/http-error.js'

// One image at a time per process and no libvips cache: the API runs in a small container.
sharp.concurrency(1)
sharp.cache(false)

export const PROFILE_IMAGE_KINDS = ['avatar', 'cover'] as const
export type ProfileImageKind = (typeof PROFILE_IMAGE_KINDS)[number]

/** Largest upload accepted, before processing. */
export const IMAGE_MAX_BYTES = 10 * 1024 * 1024
/** Decoding limit (about a 50-megapixel photo); stops "decompression bombs". */
export const IMAGE_MAX_PIXELS = 50_000_000

export const ACCEPTED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const
export type AcceptedImageType = (typeof ACCEPTED_IMAGE_TYPES)[number]

/** Output size of each kind, and the smallest crop that still looks acceptable. */
export const IMAGE_SPECS: Record<ProfileImageKind, { width: number; height: number; minWidth: number; minHeight: number }> = {
  avatar: { width: 512, height: 512, minWidth: 128, minHeight: 128 },
  cover: { width: 1800, height: 600, minWidth: 600, minHeight: 200 },
}

/** Crop rectangle as fractions of the (orientation-corrected) image: 0 ≤ x < 1, 0 < width ≤ 1 - x. */
export interface CropFractions {
  x: number
  y: number
  width: number
  height: number
}

export const MESSAGES = {
  type: 'Choose a JPG, PNG or WebP image.',
  size: 'Choose an image smaller than 10 MB.',
  unreadable: 'This image couldn’t be read. Choose a different JPG, PNG or WebP file.',
  pixels: 'This image has too many pixels. Choose one under 50 megapixels.',
  crop: 'The selected area isn’t valid. Adjust the crop and try again.',
} as const

const invalid = (message: string) => new HttpError(400, 'INVALID_IMAGE', message, { fields: { image: message } })

/** The real format from the file's first bytes; the declared Content-Type alone is not trusted. */
export function sniffImageType(bytes: Uint8Array): AcceptedImageType | null {
  const starts = (...values: number[]) => values.every((value, index) => bytes[index] === value)
  if (bytes.length >= 3 && starts(0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (bytes.length >= 8 && starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png'
  if (bytes.length >= 12 && starts(0x52, 0x49, 0x46, 0x46) && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP') return 'image/webp'
  return null
}

const FRACTION = /^(?:0|1|0?\.\d{1,6}|1\.0{1,6})$/

/**
 * Reads the crop from the query string (?x=&y=&w=&h=). All four or none: without a crop the
 * image is centre-cropped to the target shape.
 */
export function parseCrop(query: Record<string, unknown>): CropFractions | undefined {
  const raw = { x: query.x, y: query.y, width: query.w, height: query.h }
  const values = Object.values(raw)
  if (values.every((value) => value === undefined)) return undefined
  if (!values.every((value) => typeof value === 'string' && FRACTION.test(value))) throw invalid(MESSAGES.crop)
  const crop = { x: Number(raw.x), y: Number(raw.y), width: Number(raw.width), height: Number(raw.height) }
  const EPSILON = 1e-6
  if (crop.x >= 1 || crop.y >= 1 || crop.width <= 0 || crop.height <= 0) throw invalid(MESSAGES.crop)
  if (crop.x + crop.width > 1 + EPSILON || crop.y + crop.height > 1 + EPSILON) throw invalid(MESSAGES.crop)
  return crop
}

/**
 * Validates and re-encodes an upload: real JPG/PNG/WebP, at most IMAGE_MAX_PIXELS, orientation
 * applied, cropped, resized to the kind's size and written as WebP. Re-encoding drops all metadata
 * (camera details, GPS position) and anything hidden in the original file.
 */
export async function processProfileImage(kind: ProfileImageKind, input: Uint8Array, crop: CropFractions | undefined): Promise<Uint8Array> {
  const spec = IMAGE_SPECS[kind]
  // The bytes decide, not the file name or declared type (a PNG saved as .jpg is still accepted).
  const sniffed = sniffImageType(input)
  if (!sniffed) throw invalid(MESSAGES.type)

  let metadata: Metadata
  try {
    metadata = await sharp(input, { limitInputPixels: IMAGE_MAX_PIXELS }).metadata()
  } catch (error) {
    throw invalid(error instanceof Error && /pixel limit/i.test(error.message) ? MESSAGES.pixels : MESSAGES.unreadable)
  }
  if (!metadata.width || !metadata.height) throw invalid(MESSAGES.unreadable)
  if (metadata.width * metadata.height > IMAGE_MAX_PIXELS) throw invalid(MESSAGES.pixels)
  const expectedFormat = { 'image/jpeg': 'jpeg', 'image/png': 'png', 'image/webp': 'webp' }[sniffed]
  if (metadata.format !== expectedFormat) throw invalid(MESSAGES.type)

  // EXIF orientations 5-8 swap width and height once applied.
  const swapped = (metadata.orientation ?? 1) >= 5
  const width = swapped ? metadata.height : metadata.width
  const height = swapped ? metadata.width : metadata.height

  const region = crop
    ? {
        left: Math.min(width - 1, Math.round(crop.x * width)),
        top: Math.min(height - 1, Math.round(crop.y * height)),
        width: 0,
        height: 0,
      }
    : centred(width, height, spec.width / spec.height)
  if (crop) {
    region.width = Math.max(1, Math.min(width - region.left, Math.round(crop.width * width)))
    region.height = Math.max(1, Math.min(height - region.top, Math.round(crop.height * height)))
  }
  if (region.width < spec.minWidth || region.height < spec.minHeight) {
    const message = `This image is too small. Choose one at least ${spec.minWidth} × ${spec.minHeight} pixels${crop ? ', or select a larger area' : ''}.`
    throw invalid(message)
  }

  try {
    const output = await sharp(input, { limitInputPixels: IMAGE_MAX_PIXELS })
      .rotate()
      .extract(region)
      .resize(spec.width, spec.height, { fit: 'cover', position: 'centre' })
      .webp({ quality: 82, effort: 4 })
      .toBuffer()
    return new Uint8Array(output)
  } catch {
    throw invalid(MESSAGES.unreadable)
  }
}

/** The largest centred region with the target aspect ratio. */
function centred(width: number, height: number, ratio: number) {
  if (width / height > ratio) {
    const cropWidth = Math.round(height * ratio)
    return { left: Math.floor((width - cropWidth) / 2), top: 0, width: cropWidth, height }
  }
  const cropHeight = Math.round(width / ratio)
  return { left: 0, top: Math.floor((height - cropHeight) / 2), width, height: cropHeight }
}
