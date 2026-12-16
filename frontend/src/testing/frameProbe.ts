import type { PlaybackHost } from '../scene/playback/sceneHost.js'
import type { Emit, Owner } from './bridge.js'

function heapUsed() {
  const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory
  return memory?.usedJSHeapSize ?? null
}

export function hex(bytes: ArrayBuffer) {
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('')
}

export function signature(context: OffscreenCanvasRenderingContext2D, canvas: HTMLCanvasElement, left = 0, right = 1) {
  if (left === 0 && right === 1) context.drawImage(canvas, 0, 0, 32, 24)
  else context.drawImage(canvas, left * canvas.width, 0, (right - left) * canvas.width, canvas.height, 0, 0, 32, 24)
  const pixels = context.getImageData(0, 0, 32, 24).data
  const colors = new Set<number>()
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3]) colors.add((pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2])
  }
  return { pixels, colors }
}

// Same 32×24 RGBA signature as capture-policy. Read the WebGL canvas immediately after submission,
// before the browser discards its drawing buffer. No renderer redraw, HUD, video track or retained frame.
export function frameProbe(owner: Owner, send: Emit) {
  const emit = (event: string, payload: object) => send(event, payload, owner)
  const context = new OffscreenCanvas(32, 24).getContext('2d', { willReadFrequently: true })
  let renderSequence = 0, lastRenderAt = 0, lastSample = -Infinity, lastInterval: number | null = null
  let valid = 0, changed = false, fingerprint: string | undefined, reading = false
  let samples: Array<Array<number | null>> = []
  let issueCount = 0, reportedDegradation = false, profiling = false, captured = false

  function profile(s: PlaybackHost, stop = false) {
    if (!s.perf || captured) return
    const elapsed = s.T - s.START
    if (!profiling && !stop && elapsed >= 5 && elapsed < 15) {
      s.perf.startCapture({ scenarioId: 'stable', durationMs: 60000 })
      profiling = true
      emit('profile.started', { elapsed, renderBehaviorModified: true })
    }
    if (!profiling || (!stop && elapsed < 15)) return
    captured = true
    s.gpu?.poll()
    const capture = s.perf.stopCapture()
    const frames = capture?.frames ?? []
    for (let i = 0; i < frames.length; i += 128) {
      const samples = frames.slice(i, i + 128).map(f => [
        f.sequence, f.at, Number(f.t) - s.START, f.cpuFrameMs, f.tickMs, f.cameraMs, f.mainSubmitMs,
        f.bufferDataBytes, f.bufferSubDataBytes, f.gpuFrameId, f.gpuStatus, f.gpu_total_ms,
      ])
      emit('profile.samples', { samples })
    }
    emit('profile.finished', { elapsed, frames: frames.length, reason: capture?.reason ?? 'unavailable',
      interrupted: capture?.interrupted ?? true, truncated: stop && elapsed < 15 })
  }

  function sample(canvas: HTMLCanvasElement, now: number) {
    if (reading || now - lastSample < 950) return
    lastSample = now
    const submission = renderSequence
    const unavailable = () => emit('frame.observed', { valid: false, reason: 'canvas-unavailable', renderSequence: submission })
    try {
      if (!context || !canvas.width || !canvas.height) return unavailable()
      const { pixels, colors } = signature(context, canvas)
      if (colors.size < 2) return unavailable()
      reading = true
      void crypto.subtle.digest('SHA-256', pixels).then(bytes => {
        valid++
        const hash = hex(bytes)
        changed ||= !!fingerprint && fingerprint !== hash
        fingerprint = hash
        emit('frame.observed', { valid: true, renderSequence: submission, colors: colors.size, fingerprint,
          changed, capturedAt: now, probeMs: performance.now() - now })
      }).catch(unavailable).finally(() => { reading = false })
    } catch { unavailable() }
  }

  function flush() {
    if (!samples.length) return
    emit('render.samples', { samples })
    samples = []
  }
  function progress(s: PlaybackHost, pauseReason: string | null = null) {
    return {
      startRawSec: s.START, endRawSec: s.END, rawTimeSec: s.T, elapsedReplaySec: s.T - s.START,
      speed: s.SPEED, playing: s.PLAYING, renderSequence, lastRenderAt, pauseReason, sceneActive: !s.paused,
      jsHeapUsedBytes: heapUsed(), textures: s.renderer?.info.memory.textures ?? null,
      geometries: s.renderer?.info.memory.geometries ?? null, quality: s.store.qualityKey, camera: s.store.cam,
      visualSamples: valid, visualChanged: changed, visibility: document.visibilityState,
    }
  }
  function record(s: PlaybackHost, playing: boolean, natural: boolean) {
    if (!s.renderer) return
    const now = performance.now()
    const gl = s.renderer.getContext()
    lastRenderAt = now
    renderSequence++
    if (renderSequence === 1) {
      const debug = gl.getExtension('WEBGL_debug_renderer_info')
      const renderer: string | null = debug && gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)
      const vendor: string | null = debug && gl.getParameter(debug.UNMASKED_VENDOR_WEBGL)
      emit('frame.firstSubmitted', { renderSequence, sceneEpoch: s.session.sessionEpoch(), lastRenderAt })
      emit('scene.environment', {
        renderer, vendor, hardware: hardwareAdapter(renderer),
        width: innerWidth, height: innerHeight, dpr: devicePixelRatio, pixelRatio: s.renderer.getPixelRatio(),
        bufferWidth: gl.drawingBufferWidth, bufferHeight: gl.drawingBufferHeight,
        quality: s.store.qualityKey, effectiveQuality: s.QKEY, maxDpr: s.Q.maxDpr,
        camera: s.store.cam, position: s.camera?.position.toArray(),
        mapKey: s.store.mapKey, sceneEpoch: s.session.sessionEpoch(),
      })
    }
    // Optional assets can fail without activating the product's degraded state.
    const { assetIssues, assetDegraded } = s.store
    if (assetIssues.length > issueCount || (assetDegraded && !reportedDegradation)) {
      issueCount = assetIssues.length
      reportedDegradation ||= assetDegraded
      emit(assetDegraded ? 'scene.degraded' : 'scene.assetWarning', {
        count: issueCount || 1, issues: assetIssues.slice(0, 40).map(({ key, status }) => ({ key, status })),
      })
    }
    if (playing && (s.PLAYING || natural)) {
      samples.push([renderSequence, now, s.T - s.START, lastInterval === null ? null : now - lastInterval])
      lastInterval = now
      if (samples.length >= 256) flush()
    } else lastInterval = null
    if (playing && s.PERF) profile(s)
    sample(s.renderer.domElement, now)
  }
  return { record, flush, progress, profile, interrupt() { lastInterval = null }, observed: () => valid > 0 }
}

function hardwareAdapter(renderer: string | null) {
  if (!renderer) return null
  if (/swiftshader|llvmpipe|software|basic render|warp/i.test(renderer)) return false
  return /NVIDIA|AMD|Radeon|Intel|Adreno/i.test(renderer) ? true : null
}
