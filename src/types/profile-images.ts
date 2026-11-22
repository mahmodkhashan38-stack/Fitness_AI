/** The two independent profile images. */
export type ProfileImageKind = 'avatar' | 'cover'

/** Part of the image to keep, as fractions (0–1) of the displayed (orientation-corrected) image. */
export interface CropArea {
  x: number
  y: number
  width: number
  height: number
}
