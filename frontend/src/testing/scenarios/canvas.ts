import { hex, signature } from '../frameProbe.js'

// Snapshot the submitted buffer synchronously, before WebGL discards it.
export async function probe(canvas: HTMLCanvasElement, left = 0, right = 1) {
  const at = performance.now()
  const { width, height } = canvas
  const gl = canvas.getContext('webgl2')
  const ctx = new OffscreenCanvas(32, 24).getContext('2d', { willReadFrequently: true })
  if (!ctx || !gl || gl.isContextLost() || !width || !height || left < 0 || left >= right || right > 1) {
    throw new Error('canvas-unavailable')
  }
  const { pixels, colors } = signature(ctx, canvas, left, right)
  if (colors.size < 2) throw new Error('blank-frame')
  const debug = gl.getExtension('WEBGL_debug_renderer_info')
  const renderer: string | null = debug && gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)
  const fingerprint = hex(await crypto.subtle.digest('SHA-256', pixels))
  return { fingerprint, colors: colors.size, width, height, renderer, probeMs: performance.now() - at }
}
