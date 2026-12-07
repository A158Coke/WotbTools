import { Loader, LoadingManager, Texture } from 'three'
import type { Object3D } from 'three'
import { GLTFLoader, type GLTF, type GLTFParser } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { assetProvider } from '../assetProvider.js'
import { readAssetBuffer } from '../loadProgress.js'
import { disposeObject3D, disposeTexture, registerTextureDependency } from '../materialDispose.js'
import { decodeImageFromBytes, inferImageMime } from '../textureDecode.js'
import { anyAbortSignal } from './abortSignal.js'

const external = /^(?!blob:|data:).+/i

interface GltfImageDef {
  uri?: string
  bufferView?: number
  mimeType?: string
  name?: string
  extras?: unknown
}

type InternalGltfParser = GLTFParser & {
  sourceCache: Record<number, Promise<Texture> | undefined>
}

function wrapDecodedTexture(decoded: ImageBitmap | Texture): Texture {
  if (decoded instanceof Texture) {
    decoded.flipY = false
    return decoded
  }
  const tex = new Texture(decoded)
  tex.flipY = false
  tex.needsUpdate = true
  return tex
}

export async function parsePlaybackGltf(bytes: ArrayBuffer, base: string, owner: AbortSignal, onProgress?: () => void): Promise<GLTF> {
  owner.throwIfAborted()
  const failed = new AbortController()
  const combined = anyAbortSignal([owner, failed.signal])
  let parseDone = false
  const activeSignal = (): AbortSignal => (parseDone ? owner : combined.signal)

  const manager = new LoadingManager()
  let draining: Promise<void> | undefined
  let endBatch: (() => void) | undefined
  manager.onStart = () => { draining = new Promise(resolve => { endBatch = resolve }) }
  manager.onLoad = () => { draining = undefined; endBatch?.(); endBatch = undefined }

  let ownerScene: Object3D | null = null
  const parsedTextures = new Set<Texture>()
  const trackTexture = (tex: Texture): void => {
    if (ownerScene) registerTextureDependency(ownerScene, tex)
    else parsedTextures.add(tex)
  }

  async function fetchDependency<T>(url: string, read: (response: Response, sig: AbortSignal) => Promise<T>, done?: (data: T) => void, fail?: (error: unknown) => void) {
    manager.itemStart(url)
    try {
      const sig = activeSignal()
      sig.throwIfAborted()
      const response = await assetProvider.fetch(url, { signal: sig })
      if (!response.ok) {
        void response.body?.cancel?.().catch(() => {})
        throw new Error(`HTTP ${response.status}: ${url}`)
      }
      const result = await read(response, sig)
      done?.(result)
    } catch (error) { fail?.(error) }
    finally { manager.itemEnd(url) }
  }

  const loader = new GLTFLoader(manager)
  loader.register(rawParser => {
    const parser = rawParser as InternalGltfParser
    // FileLoader 按 URL 在所有 manager 间合并请求；由本次解析持有外部下载，保留内嵌 buffer 的原解析路径。
    const nativeLoad = parser.fileLoader.load.bind(parser.fileLoader)
    parser.fileLoader.load = (url, done, progress, fail) => {
      if (!external.test(url)) return nativeLoad(url, done, progress, fail)
      void fetchDependency(url, (response, sig) => readAssetBuffer(response, onProgress, sig), done, fail)
    }

    // 外部图片走 assetProvider + decodeImageFromBytes，避免 ImageLoader 无法取消及双重 Blob 往返。
    const images = new Loader(manager)
    images.load = (url, done, _progress, fail) => {
      void fetchDependency(url, async (response, sig) => {
        const buf = await readAssetBuffer(response, onProgress, sig)
        sig.throwIfAborted()
        const mime = response.headers?.get('content-type') || inferImageMime(url)
        const decoded = await decodeImageFromBytes(new Uint8Array(buf), mime, { flipY: false, signal: sig })
        const tex = wrapDecodedTexture(decoded)
        if (sig.aborted) {
          disposeTexture(tex)
          sig.throwIfAborted()
        }
        trackTexture(tex)
        return tex
      }, done, fail)
    }
    manager.addHandler(external, images)

    // 接管内嵌 GLB bufferView 图片：直接 ImageDecoder/createImageBitmap 解码，零 createObjectURL，且每张完成续期心跳。
    const nativeLoadImageSource = parser.loadImageSource.bind(parser)
    parser.loadImageSource = (sourceIndex: number, imageLoader: Loader): Promise<Texture> => {
      const imagesDef = (parser.json as { images?: GltfImageDef[] } | undefined)?.images
      const sourceDef = imagesDef?.[sourceIndex]
      if (!sourceDef || sourceDef.bufferView === undefined || imageLoader !== parser.textureLoader) {
        return nativeLoadImageSource(sourceIndex, imageLoader).then(tex => {
          trackTexture(tex)
          return tex
        })
      }
      const cached = parser.sourceCache[sourceIndex]
      if (cached !== undefined) {
        return cached.then(texture => {
          const cloned = texture.clone()
          trackTexture(cloned)
          return cloned
        })
      }
      const itemKey = `glb-image:${sourceIndex}`
      const promise = (async () => {
        manager.itemStart(itemKey)
        try {
          const sig = activeSignal()
          sig.throwIfAborted()
          const bufferView = await parser.getDependency('bufferView', sourceDef.bufferView!) as ArrayBuffer
          sig.throwIfAborted()
          const mime = sourceDef.mimeType || inferImageMime(sourceDef.uri)
          const decoded = await decodeImageFromBytes(new Uint8Array(bufferView), mime, { flipY: false, signal: sig })
          const tex = wrapDecodedTexture(decoded)
          if (sig.aborted) {
            disposeTexture(tex)
            sig.throwIfAborted()
          }
          if (sourceDef.extras && typeof sourceDef.extras === 'object') {
            Object.assign(tex.userData, sourceDef.extras)
          }
          tex.userData.mimeType = mime
          trackTexture(tex)
          onProgress?.()
          return tex
        } finally {
          manager.itemEnd(itemKey)
        }
      })()
      parser.sourceCache[sourceIndex] = promise
      return promise
    }

    return { name: 'ReplayAssetDependencies' }
  })
  try {
    const gltf = await new Promise<GLTF>((resolve, reject) => loader.parse(bytes, base, resolve, reject))
    // Three 可能在撤销下载后返回无纹理的场景；此时尚未移交给 map/vehicle owner。
    if (activeSignal().aborted) {
      for (const tex of parsedTextures) registerTextureDependency(gltf.scene, tex)
      parsedTextures.clear()
      disposeObject3D(gltf.scene)
      throw activeSignal().reason
    }
    ownerScene = gltf.scene
    for (const tex of parsedTextures) registerTextureDependency(gltf.scene, tex)
    parsedTextures.clear()
    return gltf
  } catch (error) {
    if (!activeSignal().aborted) failed.abort(error)
    throw activeSignal().reason ?? error
  } finally {
    // GLTF 中某条分支可以先失败；等并行的下载和不可取消的图片解码都结束才归还物理槽。
    while (draining) await draining
    if (!ownerScene && parsedTextures.size > 0) {
      const released = new Set<object>()
      for (const tex of parsedTextures) disposeTexture(tex, released)
      parsedTextures.clear()
    }
    parseDone = true
    combined.dispose()
  }
}
