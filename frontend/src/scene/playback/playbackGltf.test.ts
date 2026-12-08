import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Mesh, MeshStandardMaterial } from 'three'
import { assetProvider } from '../assetProvider.js'
import { disposeObject3D } from '../materialDispose.js'
import { parsePlaybackGltf } from './playbackGltf.js'
import { createAssetSlots } from './util.js'

const base = 'https://assets.test/v/unit/map/'
function model(options: { buffer?: boolean; unused?: boolean } = {}) {
  return new TextEncoder().encode(JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    accessors: [{ bufferView: options.buffer ? 0 : undefined, componentType: 5126, count: 3, type: 'VEC3', min: [0,0,0], max: [1,1,0] }],
    buffers: options.buffer ? [{ uri: 'coords.bin', byteLength: 36 }] : [],
    bufferViews: options.buffer ? [{ buffer: 0, byteLength: 36 }] : [],
    materials: [options.unused ? {} : { pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    textures: [{ source: 0 }], images: [{ uri: 'paint.png' }],
  })).buffer
}

beforeEach(() => { vi.stubGlobal('self', globalThis) })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('GLTF 外部资源生命周期', () => {
  it.each(['bitmap', 'html'])('%s 外部图片请求可撤销，同 URL 再次加载通过 Three 原有解码器', async decoder => {
    const decoded = vi.fn()
    if (decoder === 'bitmap') {
      vi.stubGlobal('createImageBitmap', async (blob: Blob) => { decoded(blob.size); return { close: vi.fn() } })
    } else {
      vi.stubGlobal('createImageBitmap', undefined)
      class Image extends EventTarget {
        set src(url: string) {
          expect(url.startsWith('blob:')).toBe(true)
          decoded(url)
          queueMicrotask(() => this.dispatchEvent(new Event('load')))
        }
      }
      vi.stubGlobal('document', { createElementNS: () => new Image() })
    }
    const fetch = vi.spyOn(assetProvider, 'fetch').mockImplementationOnce((_url, init) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))))
      .mockResolvedValueOnce(new Response(new Uint8Array([42])))
    const old = new AbortController()
    const a = parsePlaybackGltf(model(), base, old.signal)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    old.abort()
    const b = parsePlaybackGltf(model(), base, new AbortController().signal)
    await expect(a).rejects.toMatchObject({ name: 'AbortError' })
    const result = await b
    const mesh = result.scene.children[0] as Mesh
    expect((mesh.material as MeshStandardMaterial).map?.isTexture).toBe(true)
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([base + 'paint.png', base + 'paint.png'])
    expect(decoded).toHaveBeenCalledTimes(1)
  })

  it.each(['buffer', 'image'])('%s 分块下载在响应结束前报告进展，并保留原始内容', async kind => {
    const isBuffer = kind === 'buffer'
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
    const payload = isBuffer ? new Uint8Array(positions.buffer) : new Uint8Array([1, 2, 3, 4])
    const decode = vi.fn(async (blob: Blob) => {
      expect(blob.type).toBe('image/png')
      expect(new Uint8Array(await blob.arrayBuffer())).toEqual(payload)
      return { close: vi.fn() }
    })
    vi.stubGlobal('createImageBitmap', decode)
    const body = new TransformStream<Uint8Array, Uint8Array>()
    const writer = body.writable.getWriter()
    vi.spyOn(assetProvider, 'fetch').mockResolvedValue(new Response(body.readable, {
      headers: {
        'Content-Type': isBuffer ? 'application/octet-stream' : 'image/png',
        'Content-Length': String(payload.byteLength),
      },
    }))
    const progress = vi.fn()
    const loading = parsePlaybackGltf(model({ buffer: isBuffer, unused: isBuffer }), base, new AbortController().signal, progress)
    await writer.write(payload.subarray(0, 2))
    await vi.waitFor(() => expect(progress).toHaveBeenCalledTimes(1))
    await writer.write(payload.subarray(2))
    await vi.waitFor(() => expect(progress).toHaveBeenCalledTimes(2))
    expect(decode).not.toHaveBeenCalled()
    await writer.close()
    const mesh = (await loading).scene.children[0] as Mesh
    if (isBuffer) expect(mesh.geometry.getAttribute('position').array).toEqual(positions)
    else expect(decode).toHaveBeenCalledOnce()
  })

  it('并行 buffer 失败时等待已启动的 bitmap 解码和释放，再归还物理槽', async () => {
    let finish!: (image: { close(): void }) => void
    const bitmap = { close: vi.fn() }
    const decode = vi.fn(() => new Promise(resolve => { finish = resolve }))
    vi.stubGlobal('createImageBitmap', decode)
    let fail!: (response: Response) => void
    vi.spyOn(assetProvider, 'fetch').mockImplementation(url => url.endsWith('.bin')
      ? new Promise(resolve => { fail = resolve }) : Promise.resolve(new Response(new Uint8Array([42]))))
    const slots = createAssetSlots(1)
    const owner = new AbortController()
    const loading = slots.run(owner.signal, () => parsePlaybackGltf(model({ buffer: true }), base, owner.signal))
    await vi.waitFor(() => expect(decode).toHaveBeenCalledTimes(1))
    fail(new Response(null, { status: 404 }))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(slots.counts().active).toBe(1)
    finish(bitmap)
    await expect(loading).rejects.toThrow('coords.bin')
    expect(bitmap.close).toHaveBeenCalledOnce()
    expect(slots.counts().active).toBe(0)
  })

  it('外部纹理 404 时保留 Three 的无贴图材质，后续独立纹理仍能加载', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ close: vi.fn() })))
    vi.spyOn(assetProvider, 'fetch').mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([42])))
    const doc = JSON.parse(new TextDecoder().decode(model()))
    doc.images.push({ uri: 'detail.png' })
    doc.textures.push({ source: 1 })
    const gltf = await parsePlaybackGltf(new TextEncoder().encode(JSON.stringify(doc)).buffer, base, new AbortController().signal)
    expect(((gltf.scene.children[0] as Mesh).material as MeshStandardMaterial).map).toBeNull()
    await expect(gltf.parser.getDependency('texture', 1)).resolves.toMatchObject({ isTexture: true })
  })

  it('未使用的图片不预取，解析完成后的地图 extras 请求仍跟随 owner 取消', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn())
    const fetch = vi.spyOn(assetProvider, 'fetch').mockImplementation((_url, init) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))))
    const owner = new AbortController()
    const gltf = await parsePlaybackGltf(model({ unused: true }), base, owner.signal)
    expect(fetch).not.toHaveBeenCalled()
    const extra = gltf.parser.getDependency('texture', 0)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    owner.abort()
    expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true)
    await expect(extra).resolves.toBeNull()
  })

  function buildGlbWithEmbeddedImage(imageBytes: Uint8Array, mimeType = 'image/webp'): ArrayBuffer {
    const posBytes = new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer)
    const binPad = (4 - ((posBytes.byteLength + imageBytes.byteLength) % 4)) % 4
    const bin = new Uint8Array(posBytes.byteLength + imageBytes.byteLength + binPad)
    bin.set(posBytes, 0)
    bin.set(imageBytes, posBytes.byteLength)
    const jsonText = JSON.stringify({
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
      buffers: [{ byteLength: bin.byteLength }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: posBytes.byteLength },
        { buffer: 0, byteOffset: posBytes.byteLength, byteLength: imageBytes.byteLength },
      ],
      materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
      textures: [{ source: 0 }],
      images: [{ bufferView: 1, mimeType }],
    })
    const jsonRaw = new TextEncoder().encode(jsonText)
    const jsonPad = (4 - (jsonRaw.byteLength % 4)) % 4
    const jsonChunk = new Uint8Array(jsonRaw.byteLength + jsonPad)
    jsonChunk.set(jsonRaw)
    jsonChunk.fill(0x20, jsonRaw.byteLength)
    const total = 12 + 8 + jsonChunk.byteLength + 8 + bin.byteLength
    const glb = new ArrayBuffer(total)
    const dv = new DataView(glb)
    const out = new Uint8Array(glb)
    dv.setUint32(0, 0x46546c67, true)
    dv.setUint32(4, 2, true)
    dv.setUint32(8, total, true)
    dv.setUint32(12, jsonChunk.byteLength, true)
    dv.setUint32(16, 0x4e4f534a, true)
    out.set(jsonChunk, 20)
    const binOff = 20 + jsonChunk.byteLength
    dv.setUint32(binOff, bin.byteLength, true)
    dv.setUint32(binOff + 4, 0x004e4942, true)
    out.set(bin, binOff + 8)
    return glb
  }

  it('内嵌 GLB bufferView 图片走 ImageDecoder 零 createObjectURL 解码，触发心跳并在释放时 close bitmap', async () => {
    const frameClose = vi.fn()
    const decoderClose = vi.fn()
    const bitmap = { close: vi.fn(), width: 2, height: 2 }
    class FakeImageDecoder {
      static isTypeSupported = vi.fn(async () => true)
      decode = vi.fn(async () => ({ image: { close: frameClose } }))
      close = decoderClose
    }
    vi.stubGlobal('ImageDecoder', FakeImageDecoder)
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap))
    const createObjectURL = vi.spyOn(URL, 'createObjectURL')

    const progress = vi.fn()
    const glb = buildGlbWithEmbeddedImage(new Uint8Array([10, 20, 30, 40]), 'image/webp')
    const result = await parsePlaybackGltf(glb, base, new AbortController().signal, progress)
    const mesh = result.scene.children[0] as Mesh
    const map = (mesh.material as MeshStandardMaterial).map
    expect(map?.isTexture).toBe(true)
    expect(map?.image).toBe(bitmap)
    expect(createObjectURL).not.toHaveBeenCalled()
    expect(progress).toHaveBeenCalledTimes(1)
    expect(frameClose).toHaveBeenCalledOnce()
    expect(decoderClose).toHaveBeenCalledOnce()

    disposeObject3D(result.scene)
    expect(bitmap.close).toHaveBeenCalledOnce()
  })

  it('内嵌 GLB 图片解码中途 owner 取消时关闭已解出 bitmap 且不泄漏', async () => {
    let finish!: (bmp: { close(): void }) => void
    const bitmap = { close: vi.fn() }
    vi.stubGlobal('ImageDecoder', undefined)
    vi.stubGlobal('createImageBitmap', vi.fn(() => new Promise(resolve => { finish = resolve })))

    const owner = new AbortController()
    const glb = buildGlbWithEmbeddedImage(new Uint8Array([1, 2, 3, 4]), 'image/png')
    const loading = parsePlaybackGltf(glb, base, owner.signal)
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    owner.abort()
    finish(bitmap)
    await expect(loading).rejects.toMatchObject({ name: 'AbortError' })
    expect(bitmap.close).toHaveBeenCalledOnce()
  })

  it('外部依赖 HTTP 非 2xx 时取消响应体以释放连接', async () => {
    const cancel = vi.fn(async () => {})
    const badResp = { ok: false, status: 404, body: { cancel } } as unknown as Response
    vi.spyOn(assetProvider, 'fetch').mockResolvedValueOnce(badResp)
    const gltf = await parsePlaybackGltf(model(), base, new AbortController().signal)
    expect(cancel).toHaveBeenCalledOnce()
    expect(((gltf.scene.children[0] as Mesh).material as MeshStandardMaterial).map).toBeNull()
  })

  it('旧 Safari 缺少 AbortSignal.any 时，正常解析完成即释放 owner 监听且后续 extras 仍可随 owner 取消', async () => {
    const originalAny = AbortSignal.any
    Object.defineProperty(AbortSignal, 'any', { value: undefined, configurable: true, writable: true })
    try {
      vi.stubGlobal('createImageBitmap', vi.fn())
      const fetch = vi.spyOn(assetProvider, 'fetch').mockImplementation((_url, init) =>
        new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))))
      const owner = new AbortController()
      const removeSpy = vi.spyOn(owner.signal, 'removeEventListener')
      const gltf = await parsePlaybackGltf(model({ unused: true }), base, owner.signal)
      expect(removeSpy).toHaveBeenCalledTimes(1)
      const extra = gltf.parser.getDependency('texture', 0)
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
      owner.abort('late-cancel')
      expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true)
      expect(fetch.mock.calls[0][1]?.signal?.reason).toBe('late-cancel')
      await expect(extra).resolves.toBeNull()
    } finally {
      Object.defineProperty(AbortSignal, 'any', { value: originalAny, configurable: true, writable: true })
    }
  })
})
