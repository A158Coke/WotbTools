/**
 * 目录图标的可见边界按**实际数据集图片**测量。
 *
 * `sources.json` 的 canvas/bounds 是 11.22 客户端的离线快照；资产 origin 按 dataset
 * 供给同名资源，游戏版本更新可能改变画布和可见区域（12.0.0 超测客户端的
 * `icon_tank-class_*` 就是 32×64/64×64）。静态 bounds 套到新画布上会横向拉伸并裁掉
 * 图标，因此目录组件在图片加载后重算 alpha 可见边界；测量不可用时仅当展示图的
 * 实际画布仍与静态快照一致才回退 `sources.json`，画布不一致则回退整幅原图
 * （等比 contain，允许留白但不裁切）。
 */

export type CatalogGeometry = {
  canvas: number[]
  bounds: number[]
}

type CatalogAsset = {
  canvas: number[]
  bounds: number[]
}

const cache = new Map<string, Promise<CatalogGeometry | null>>()

/**
 * @param data RGBA 像素
 * @param width
 * @param height
 * @returns [left, top, right, bottom]，全透明时为 null
 */
export function alphaBounds(
  data: Uint8ClampedArray | null | undefined,
  width: number,
  height: number,
): [number, number, number, number] | null {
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
 * 选择目录图标的裁剪几何。
 *
 * - 实测成功：一律以实测 alpha 边界为准。
 * - 实测不可用时：只有展示图实际尺寸与静态快照画布一致，才使用静态 bounds；
 *   尺寸不一致说明静态几何已失效，回退整幅原图（等比 contain，允许留白但不裁切）。
 *
 * @param meta sources.json 记录
 * @param measured 实测几何
 * @param imageSize 展示图 naturalWidth/naturalHeight
 */
export function resolveCatalogGeometry(
  meta: CatalogAsset | null | undefined,
  measured: CatalogGeometry | null,
  imageSize: readonly [number, number] | null,
): CatalogGeometry | null {
  if (measured) return measured
  if (!meta) return null
  const [width, height] = meta.canvas
  if (imageSize && imageSize[0] > 0 && imageSize[1] > 0
    && (imageSize[0] !== width || imageSize[1] !== height)) {
    return { canvas: [imageSize[0], imageSize[1]], bounds: [0, 0, imageSize[0], imageSize[1]] }
  }
  return { canvas: meta.canvas, bounds: meta.bounds }
}

/**
 * 测量一张目录图标的实际画布与可见边界。按 URL 缓存；失败不缓存，允许后续重试。
 */
export function measureCatalogIconBounds(url: string): Promise<CatalogGeometry | null> {
  if (!url || typeof Image === 'undefined' || typeof document === 'undefined') return Promise.resolve(null)
  const cached = cache.get(url)
  if (cached) return cached
  const request = new Promise<CatalogGeometry | null>(resolve => {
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

export function __resetCatalogIconBoundsCacheForTests(): void {
  cache.clear()
}