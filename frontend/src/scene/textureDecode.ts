import * as THREE from 'three'
import { readAssetBuffer } from './loadProgress.js'

type DecodableImageFrame = ImageBitmapSource & {
  close(): void
}

interface WebImageDecoderInstance {
  decode(): Promise<{ image: DecodableImageFrame }>
  close(): void
}

interface WebImageDecoderCtor {
  new (init: { type: string; data: BufferSource }): WebImageDecoderInstance
  isTypeSupported?(type: string): Promise<boolean>
}

export interface DecodeImageOptions {
  flipY?: boolean
  signal?: AbortSignal
  onBytes?: (loaded: number, total: number) => void
}

export function closeDecodedImage(image: unknown): void {
  if (!image || typeof image !== 'object') return
  const bmp = image as { close?: unknown }
  if (typeof bmp.close === 'function') {
    try { bmp.close() } catch { /* ignore already-closed bitmap */ }
    return
  }
  if (typeof HTMLImageElement !== 'undefined' && image instanceof HTMLImageElement) {
    image.onload = null
    image.onerror = null
    image.src = ''
  }
}

export function inferImageMime(urlOrType?: string | null): string {
  const raw = (urlOrType ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
  if (raw.startsWith('image/')) return raw
  if (/\.webp(?:$|\?)/i.test(raw)) return 'image/webp'
  if (/\.png(?:$|\?)/i.test(raw)) return 'image/png'
  if (/\.jpe?g(?:$|\?)/i.test(raw)) return 'image/jpeg'
  if (/\.avif(?:$|\?)/i.test(raw)) return 'image/avif'
  return 'image/png'
}

function getImageDecoderCtor(): WebImageDecoderCtor | null {
  const g = globalThis as { ImageDecoder?: WebImageDecoderCtor }
  return typeof g.ImageDecoder === 'function' ? g.ImageDecoder : null
}

async function decodeViaWebCodecs(
  bytes: Uint8Array,
  mime: string,
  flipY: boolean,
  signal?: AbortSignal,
): Promise<ImageBitmap | null> {
  const Ctor = getImageDecoderCtor()
  if (!Ctor || typeof createImageBitmap !== 'function') return null
  if (typeof Ctor.isTypeSupported === 'function') {
    const supported = await Ctor.isTypeSupported(mime).catch(() => false)
    if (!supported) return null
  }
  signal?.throwIfAborted()
  const decoder = new Ctor({ type: mime, data: bytes as BufferSource })
  let frame: DecodableImageFrame | null = null
  try {
    const result = await decoder.decode()
    frame = result.image
    signal?.throwIfAborted()
    const bitmap = await createImageBitmap(frame, {
      imageOrientation: flipY ? 'flipY' : 'from-image',
      premultiplyAlpha: 'none',
      colorSpaceConversion: 'none',
    })
    if (signal?.aborted) {
      closeDecodedImage(bitmap)
      signal.throwIfAborted()
    }
    return bitmap
  } finally {
    try { frame?.close() } catch { /* ignore */ }
    try { decoder.close() } catch { /* ignore */ }
  }
}

async function decodeViaImageBitmap(
  bytes: Uint8Array,
  mime: string,
  flipY: boolean,
  signal?: AbortSignal,
): Promise<ImageBitmap | null> {
  if (typeof createImageBitmap !== 'function' || typeof Blob === 'undefined') return null
  signal?.throwIfAborted()
  const blob = new Blob([bytes as BlobPart], { type: mime })
  const bitmap = await createImageBitmap(blob, {
    imageOrientation: flipY ? 'flipY' : 'from-image',
    premultiplyAlpha: 'none',
    colorSpaceConversion: 'none',
  })
  if (signal?.aborted) {
    closeDecodedImage(bitmap)
    signal.throwIfAborted()
  }
  return bitmap
}

async function decodeViaTextureLoaderFallback(
  bytes: Uint8Array,
  mime: string,
  flipY: boolean,
  signal?: AbortSignal,
): Promise<THREE.Texture> {
  signal?.throwIfAborted()
  const blob = new Blob([bytes as BlobPart], { type: mime })
  const url = URL.createObjectURL(blob)
  try {
    const tex = await new THREE.TextureLoader().loadAsync(url)
    tex.flipY = flipY
    if (signal?.aborted) {
      closeDecodedImage(tex.source?.data ?? tex.image)
      if (tex.source) (tex.source as { data: unknown }).data = null
      tex.dispose()
      signal.throwIfAborted()
    }
    return tex
  } finally {
    URL.revokeObjectURL(url)
  }
}

/**
 * Decode compressed image bytes into an ImageBitmap without creating `blob:` URLs or
 * bouncing through Chromium's browser-process BlobStorageContext when ImageDecoder is available.
 */
export async function decodeImageFromBytes(
  bytes: Uint8Array,
  mime: string,
  opts: DecodeImageOptions = {},
): Promise<ImageBitmap | THREE.Texture> {
  const { flipY = false, signal } = opts
  signal?.throwIfAborted()
  const normalizedMime = inferImageMime(mime)
  try {
    const webCodecs = await decodeViaWebCodecs(bytes, normalizedMime, flipY, signal)
    if (webCodecs) return webCodecs
  } catch (err) {
    if (signal?.aborted) throw signal.reason ?? err
    // Fall through to createImageBitmap(blob) if ImageDecoder rejects an edge-case image header.
  }
  try {
    const bmp = await decodeViaImageBitmap(bytes, normalizedMime, flipY, signal)
    if (bmp) return bmp
  } catch (err) {
    if (signal?.aborted) throw signal.reason ?? err
  }
  return decodeViaTextureLoaderFallback(bytes, normalizedMime, flipY, signal)
}

export async function decodeTextureFromBytes(
  bytes: Uint8Array,
  mime: string,
  opts: DecodeImageOptions = {},
): Promise<THREE.Texture> {
  const { flipY = true, signal } = opts
  const decoded = await decodeImageFromBytes(bytes, mime, { flipY, signal })
  if (decoded instanceof THREE.Texture) return decoded
  const tex = new THREE.Texture(decoded)
  // Three.js skips UNPACK_FLIP_Y_WEBGL for ImageBitmap (orientation is already baked via imageOrientation).
  tex.flipY = false
  tex.needsUpdate = true
  return tex
}

export async function decodeTextureFromResponse(
  response: Response,
  urlHint: string,
  opts: DecodeImageOptions = {},
): Promise<THREE.Texture> {
  const { flipY = true, signal, onBytes } = opts
  signal?.throwIfAborted()
  const buffer = await readAssetBuffer(response, onBytes, signal)
  signal?.throwIfAborted()
  const mime = response.headers?.get('content-type') || inferImageMime(urlHint)
  return decodeTextureFromBytes(new Uint8Array(buffer), mime, { flipY, signal })
}
