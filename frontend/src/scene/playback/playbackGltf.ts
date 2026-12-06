import { Loader, LoadingManager, Texture } from 'three'
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { assetProvider } from '../assetProvider.js'
import { withAssetProgress } from '../loadProgress.js'
import { disposeObject3D } from '../materialDispose.js'
import { combineAbortSignals } from '../../utils/abortSignal.js'

const external = /^(?!blob:|data:).+/i

export async function parsePlaybackGltf(bytes: ArrayBuffer, base: string, owner: AbortSignal, onProgress?: () => void): Promise<GLTF> {
  owner.throwIfAborted()
  const failed = new AbortController()
  const combined = combineAbortSignals([owner, failed.signal])
  let activeSignal = combined.signal
  const manager = new LoadingManager()
  let draining: Promise<void> | undefined
  let endBatch: (() => void) | undefined
  manager.onStart = () => { draining = new Promise(resolve => { endBatch = resolve }) }
  manager.onLoad = () => { draining = undefined; endBatch?.(); endBatch = undefined }

  async function fetchDependency<T>(url: string, read: (response: Response) => Promise<T>, done?: (data: T) => void, fail?: (error: unknown) => void) {
    const depSignal = activeSignal
    manager.itemStart(url)
    try {
      depSignal.throwIfAborted()
      const response = await assetProvider.fetch(url, { signal: depSignal })
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${url}`)
      const result = await read(withAssetProgress(response, onProgress, depSignal))
      done?.(result)
    } catch (error) { fail?.(error) }
    finally { manager.itemEnd(url) }
  }

  const loader = new GLTFLoader(manager)
  loader.register(parser => {
    // FileLoader 按 URL 在所有 manager 间合并请求；由本次解析持有外部下载，保留内嵌 buffer 的原解析路径。
    const nativeLoad = parser.fileLoader.load.bind(parser.fileLoader)
    parser.fileLoader.load = (url, done, progress, fail) => {
      if (!external.test(url)) return nativeLoad(url, done, progress, fail)
      void fetchDependency(url, response => response.arrayBuffer(), done, fail)
    }

    // HTML ImageLoader 本身不能取消远端请求。两种原生图片解码器都只接收本次下载的对象 URL。
    const decoder = parser.textureLoader
    const images = Object.assign(new Loader(manager), { isImageBitmapLoader: 'isImageBitmapLoader' in decoder })
    images.load = (url, done, _progress, fail) => {
      void fetchDependency(url, async response => {
        const depSignal = activeSignal
        const blob = await response.blob()
        depSignal.throwIfAborted()
        const local = URL.createObjectURL(blob)
        try {
          const image = await decoder.loadAsync(local)
          if (depSignal.aborted) {
            if (image instanceof Texture) image.dispose()
            else image.close()
            depSignal.throwIfAborted()
          }
          return image
        }
        finally { URL.revokeObjectURL(local) }
      }, done, fail)
    }
    manager.addHandler(external, images)
    return { name: 'ReplayAssetDependencies' }
  })
  try {
    const gltf = await new Promise<GLTF>((resolve, reject) => loader.parse(bytes, base, resolve, reject))
    // Three 可能在撤销下载后返回无纹理的场景；此时尚未移交给 map/vehicle owner。
    if (combined.signal.aborted) {
      disposeObject3D(gltf.scene)
      throw combined.signal.reason
    }
    return gltf
  } catch (error) {
    if (!combined.signal.aborted) failed.abort(error)
    throw combined.signal.reason ?? error
  } finally {
    // GLTF 中某条分支可以先失败；等并行的下载和不可取消的图片解码都结束才归还物理槽。
    while (draining) await draining
    activeSignal = owner
    combined.dispose()
  }
}
