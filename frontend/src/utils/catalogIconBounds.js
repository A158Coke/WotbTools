/**
 * 目录图标的可见边界按**实际数据集图片**测量。
 *
 * `sources.json` 的 canvas/bounds 是 11.22 客户端的离线快照；资产 origin 按 dataset
 * 供给同名资源，游戏版本更新可能改变画布和可见区域（12.0.0 超测客户端的
 * `icon_tank-class_*` 就是 32×64/64×64）。静态 bounds 套到新画布上会横向拉伸并裁掉
 * 图标，因此目录组件在图片加载后重算 alpha 可见边界；测量不可用（CORS/canvas）
 * 时调用方回退 `sources.json`，不影响图标显示。
 */

const cache = new Map()

/**
 * @param {Uint8ClampedArray} data RGBA 像素
 * @param {number} width
 * @param {number} height
 * @returns {[number, number, number, number] | null} [left, top, right, bottom]，全透明时为 null
 */
export function alphaBounds(data, width, height) {
  if (!data || width <= 0 || height <= 0 || data.length < width * height * 4) return null
  let left = width
  let top = height
  let right = -1
  let bottom = -1
  for (let y = 0; y < height; y++) {
    const row = y * width * 4
    for (let x = 0; x < width; x++) {
      if (data[row + x * 4 + 3] === 0) continue
      if (x < left) left = x
      if (x > right) right = x
      if (y < top) top = y
      if (y > bottom) bottom = y
    }
  }
  return right < left ? null : [left, top, right + 1, bottom + 1]
}

/**
 * 测量一张目录图标的实际画布与可见边界。按 URL 缓存；失败不缓存，允许后续重试。
 * @param {string} url
 * @returns {Promise<{canvas: [number, number], bounds: [number, number, number, number]} | null>}
 */
export function measureCatalogIconBounds(url) {
  if (!url || typeof Image === 'undefined' || typeof document === 'undefined') return Promise.resolve(null)
  const cached = cache.get(url)
  if (cached) return cached
  const request = new Promise(resolve => {
    const image = new Image()
    // 资产 origin 对站点来源开放 CORS；纯展示 <img> 不设置 crossorigin，
    // 这里单独取一份可读像素的副本，失败时回退静态边界。
    image.crossOrigin = 'anonymous'
    image.decoding = 'async'
    image.onload = () => {
      try {
        const width = image.naturalWidth
        const height = image.naturalHeight
        if (!width || !height) return resolve(null)
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const context = canvas.getContext('2d', { willReadFrequently: true })
        if (!context) return resolve(null)
        context.drawImage(image, 0, 0)
        const data = context.getImageData(0, 0, width, height).data
        const bounds = alphaBounds(data, width, height)
        resolve(bounds ? { canvas: [width, height], bounds } : null)
      } catch {
        resolve(null)
      }
    }
    image.onerror = () => resolve(null)
    image.src = url
  }).then(result => {
    if (!result) cache.delete(url)
    return result
  })
  cache.set(url, request)
  return request
}

export function __resetCatalogIconBoundsCacheForTests() {
  cache.clear()
}