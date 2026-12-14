import { describe, expect, it } from 'vitest'
import {
  __resetCatalogIconBoundsCacheForTests,
  alphaBounds,
  measureCatalogIconBounds,
  resolveCatalogGeometry,
} from './catalogIconBounds.js'

function pixels(width, height, points = []) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (const [x, y, alpha = 255] of points) data[(y * width + x) * 4 + 3] = alpha
  return data
}

describe('catalog icon visible bounds', () => {
  it('returns the tight nontransparent box and treats any nonzero alpha as visible', () => {
    const data = pixels(4, 3, [[1, 1, 1], [2, 1], [2, 2]])
    expect(alphaBounds(data, 4, 3)).toEqual([1, 1, 3, 3])
  })

  it('returns null for an empty image or malformed buffer', () => {
    expect(alphaBounds(pixels(4, 3), 4, 3)).toBeNull()
    expect(alphaBounds(null, 4, 3)).toBeNull()
    expect(alphaBounds(new Uint8ClampedArray(4), 4, 3)).toBeNull()
    expect(alphaBounds(pixels(4, 3, [[1, 1]]), 0, 3)).toBeNull()
  })

  it('degrades to null when the browser image pipeline is unavailable', async () => {
    __resetCatalogIconBoundsCacheForTests()
    await expect(measureCatalogIconBounds('https://assets.test/ui/icon.webp')).resolves.toBeNull()
    await expect(measureCatalogIconBounds('')).resolves.toBeNull()
  })
})

describe('catalog icon geometry fallback', () => {
  const meta = { canvas: [64, 64], bounds: [0, 0, 37, 49] }
  const measured = { canvas: [32, 64], bounds: [0, 0, 31, 43] }

  it('prefers measured alpha bounds over any static or displayed size', () => {
    expect(resolveCatalogGeometry(meta, measured, [32, 64])).toBe(measured)
    expect(resolveCatalogGeometry(meta, measured, [64, 64])).toBe(measured)
  })

  it('uses static bounds only when the displayed canvas still matches the snapshot', () => {
    expect(resolveCatalogGeometry(meta, null, [64, 64])).toEqual(meta)
    expect(resolveCatalogGeometry(meta, null, null)).toEqual(meta)
  })

  it('falls back to the full displayed image when its canvas no longer matches', () => {
    expect(resolveCatalogGeometry(meta, null, [32, 64])).toEqual({
      canvas: [32, 64],
      bounds: [0, 0, 32, 64],
    })
  })

  it('returns null without a catalog entry', () => {
    expect(resolveCatalogGeometry(null, null, [32, 64])).toBeNull()
    expect(resolveCatalogGeometry(undefined, measured, null)).toBe(measured)
  })
})