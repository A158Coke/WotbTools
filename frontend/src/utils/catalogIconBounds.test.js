import { describe, expect, it } from 'vitest'
import {
  __resetCatalogIconBoundsCacheForTests,
  alphaBounds,
  measureCatalogIconBounds,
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