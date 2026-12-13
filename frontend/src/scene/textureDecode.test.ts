import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import {
  closeDecodedImage,
  decodeImageFromBytes,
  decodeTextureFromBytes,
  decodeTextureFromResponse,
  inferImageMime,
} from './textureDecode.js'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('inferImageMime & closeDecodedImage', () => {
  it('从 MIME 与 URL 后缀推断图片类型', () => {
    expect(inferImageMime('image/webp; charset=binary')).toBe('image/webp')
    expect(inferImageMime('/maps/holland/ground.webp?v=1')).toBe('image/webp')
    expect(inferImageMime('albedo.PNG')).toBe('image/png')
    expect(inferImageMime('sky.jpg')).toBe('image/jpeg')
    expect(inferImageMime('sky.jpeg?t=2')).toBe('image/jpeg')
    expect(inferImageMime('tex.avif')).toBe('image/avif')
    expect(inferImageMime('')).toBe('image/png')
    expect(inferImageMime(null)).toBe('image/png')
  })

  it('closeDecodedImage 安全关闭 ImageBitmap 并清理 HTMLImageElement', () => {
    const bmp = { close: vi.fn() }
    closeDecodedImage(bmp)
    expect(bmp.close).toHaveBeenCalledOnce()

    const alreadyClosed = { close: vi.fn(() => { throw new Error('closed') }) }
    expect(() => closeDecodedImage(alreadyClosed)).not.toThrow()

    class FakeHTMLImageElement {
      onload: (() => void) | null = () => {}
      onerror: (() => void) | null = () => {}
      src = 'https://assets.test/a.png'
    }
    vi.stubGlobal('HTMLImageElement', FakeHTMLImageElement)
    const img = new FakeHTMLImageElement()
    closeDecodedImage(img)
    expect(img.onload).toBeNull()
    expect(img.onerror).toBeNull()
    expect(img.src).toBe('')
  })
})

describe('decodeImageFromBytes / decodeTextureFromBytes / decodeTextureFromResponse', () => {
  it('优先使用 WebCodecs ImageDecoder（零 createObjectURL），并在 finally 关闭 frame 与 decoder', async () => {
    const frameClose = vi.fn()
    const decoderClose = vi.fn()
    const bitmap = { close: vi.fn(), width: 4, height: 4 }
    const frame = { close: frameClose }
    const isTypeSupported = vi.fn(async () => true)
    const decode = vi.fn(async () => ({ image: frame }))
    class FakeImageDecoder {
      static isTypeSupported = isTypeSupported
      constructor(public init: { type: string; data: BufferSource }) {}
      decode = decode
      close = decoderClose
    }
    const createBitmap = vi.fn(async (src: unknown, opts: ImageBitmapOptions) => {
      expect(src).toBe(frame)
      expect(opts).toEqual({
        imageOrientation: 'flipY',
        premultiplyAlpha: 'none',
        colorSpaceConversion: 'none',
      })
      return bitmap
    })
    const createObjectURL = vi.spyOn(URL, 'createObjectURL')
    vi.stubGlobal('ImageDecoder', FakeImageDecoder)
    vi.stubGlobal('createImageBitmap', createBitmap)

    const bytes = new Uint8Array([1, 2, 3, 4])
    const tex = await decodeTextureFromBytes(bytes, 'image/webp', { flipY: true })
    expect(tex.image).toBe(bitmap)
    expect(tex.flipY).toBe(false)
    expect(isTypeSupported).toHaveBeenCalledWith('image/webp')
    expect(frameClose).toHaveBeenCalledOnce()
    expect(decoderClose).toHaveBeenCalledOnce()
    expect(createObjectURL).not.toHaveBeenCalled()
  })

  it('ImageDecoder 不支持或抛错时降级到 createImageBitmap(blob) 且零 createObjectURL', async () => {
    const decoderClose = vi.fn()
    class FailingImageDecoder {
      static isTypeSupported = vi.fn(async () => true)
      decode = vi.fn(async () => { throw new Error('corrupt header') })
      close = decoderClose
    }
    const bitmap = { close: vi.fn() }
    const createBitmap = vi.fn(async (src: Blob, opts: ImageBitmapOptions) => {
      expect(src).toBeInstanceOf(Blob)
      expect(src.type).toBe('image/png')
      expect(opts.imageOrientation).toBe('from-image')
      return bitmap
    })
    const createObjectURL = vi.spyOn(URL, 'createObjectURL')
    vi.stubGlobal('ImageDecoder', FailingImageDecoder)
    vi.stubGlobal('createImageBitmap', createBitmap)

    const out = await decodeImageFromBytes(new Uint8Array([9, 8, 7]), 'image/png', { flipY: false })
    expect(out).toBe(bitmap)
    expect(decoderClose).toHaveBeenCalledOnce()
    expect(createBitmap).toHaveBeenCalledOnce()
    expect(createObjectURL).not.toHaveBeenCalled()
  })

  it('解码期间 signal 中止时立即 close 已解出的 ImageBitmap 并抛 AbortError', async () => {
    let finish!: (bmp: { close(): void }) => void
    const bitmap = { close: vi.fn() }
    vi.stubGlobal('ImageDecoder', undefined)
    vi.stubGlobal('createImageBitmap', vi.fn(() => new Promise((resolve) => { finish = resolve })))

    const ac = new AbortController()
    const pending = decodeImageFromBytes(new Uint8Array([1, 2]), 'image/png', { signal: ac.signal })
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    ac.abort()
    finish(bitmap)
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(bitmap.close).toHaveBeenCalledOnce()
  })

  it('无 createImageBitmap 时降级到 TextureLoader 并在 finally 撤销 objectURL', async () => {
    vi.stubGlobal('ImageDecoder', undefined)
    vi.stubGlobal('createImageBitmap', undefined)
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL')
    class FakeImg extends EventTarget {
      set src(url: string) {
        expect(url.startsWith('blob:')).toBe(true)
        queueMicrotask(() => this.dispatchEvent(new Event('load')))
      }
    }
    vi.stubGlobal('document', { createElementNS: () => new FakeImg() })

    const tex = await decodeTextureFromBytes(new Uint8Array([1, 2, 3]), 'image/png', { flipY: true })
    expect(tex).toBeInstanceOf(THREE.Texture)
    expect(tex.flipY).toBe(true)
    expect(revokeSpy).toHaveBeenCalledOnce()
  })

  it('decodeTextureFromResponse 按响应头与 URL 推断 MIME 并解码', async () => {
    const bitmap = { close: vi.fn() }
    vi.stubGlobal('ImageDecoder', undefined)
    vi.stubGlobal('createImageBitmap', vi.fn(async (blob: Blob) => {
      expect(blob.type).toBe('image/webp')
      expect(blob.size).toBe(3)
      return bitmap
    }))
    const resp = new Response(new Uint8Array([5, 6, 7]))
    const tex = await decodeTextureFromResponse(resp, 'https://assets.test/map/ground.webp', { flipY: true })
    expect(tex.image).toBe(bitmap)
    expect(tex.flipY).toBe(false)
  })
})
