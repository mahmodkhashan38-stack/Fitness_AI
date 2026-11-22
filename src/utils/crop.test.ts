import { describe, expect, it } from 'vitest'
import { clampView, cropArea, imagePlacement, INITIAL_CROP_VIEW, isLargeEnough, maxZoom, panView } from '@/utils/crop'

const landscape = { width: 4000, height: 2000 }
const portrait = { width: 1200, height: 1600 }
const avatarMin = { width: 128, height: 128 }

describe('crop geometry', () => {
  it('starts centred, filling the frame with as much of the image as fits', () => {
    expect(cropArea(INITIAL_CROP_VIEW, landscape, 1)).toEqual({ x: 0.25, y: 0, width: 0.5, height: 1 })
    expect(cropArea(INITIAL_CROP_VIEW, portrait, 1)).toEqual({ x: 0, y: 0.125, width: 1, height: 0.75 })
    const cover = cropArea(INITIAL_CROP_VIEW, portrait, 3)
    expect(cover.width).toBe(1)
    expect(cover.height).toBeCloseTo(0.25)
    expect(cover.y).toBeCloseTo(0.375)
  })

  it('zooms into the centre', () => {
    expect(cropArea({ ...INITIAL_CROP_VIEW, zoom: 2 }, landscape, 1)).toEqual({ x: 0.375, y: 0.25, width: 0.25, height: 0.5 })
  })

  it('never lets the frame leave the image', () => {
    expect(clampView({ zoom: 1, centerX: 0, centerY: 0.9 }, landscape, 1)).toEqual({ zoom: 1, centerX: 0.25, centerY: 0.5 })
    expect(clampView({ zoom: 9, centerX: 1, centerY: 1 }, landscape, 1)).toEqual({ zoom: 4, centerX: 1 - 0.0625, centerY: 1 - 0.125 })
    expect(clampView({ zoom: 0.2, centerX: 0.5, centerY: 0.5 }, landscape, 1).zoom).toBe(1)
  })

  it('pans by screen pixels: dragging right reveals the left side', () => {
    // At zoom 1 the 300 px frame shows half the image width: 300 px = 0.5 of the image.
    const moved = panView(INITIAL_CROP_VIEW, 60, 0, 300, landscape, 1)
    expect(moved.centerX).toBeCloseTo(0.4)
    expect(panView(INITIAL_CROP_VIEW, 10_000, 0, 300, landscape, 1).centerX).toBe(0.25)
    expect(panView(INITIAL_CROP_VIEW, 0, 50, 300, landscape, 1).centerY).toBe(0.5)
    expect(panView(INITIAL_CROP_VIEW, 10, 10, 0, landscape, 1)).toBe(INITIAL_CROP_VIEW)
  })

  it('limits zoom so the crop keeps enough pixels', () => {
    expect(maxZoom(landscape, 1, avatarMin)).toBe(4)
    expect(maxZoom({ width: 300, height: 300 }, 1, avatarMin)).toBeCloseTo(300 / 128)
    expect(maxZoom({ width: 100, height: 100 }, 1, avatarMin)).toBe(1)
    expect(isLargeEnough({ width: 100, height: 100 }, 1, avatarMin)).toBe(false)
    expect(isLargeEnough({ width: 600, height: 200 }, 3, { width: 600, height: 200 })).toBe(true)
    expect(isLargeEnough({ width: 900, height: 250 }, 3, { width: 600, height: 200 })).toBe(true)
    expect(isLargeEnough({ width: 590, height: 400 }, 3, { width: 600, height: 200 })).toBe(false)
  })

  it('places the image so exactly the crop is visible', () => {
    expect(imagePlacement({ x: 0.25, y: 0, width: 0.5, height: 1 })).toEqual({ left: -50, top: -0, width: 200, height: 100 })
  })
})
