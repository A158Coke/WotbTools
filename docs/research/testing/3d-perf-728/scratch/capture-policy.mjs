export function capturePolicy(args, seconds) {
  const scoring = args.includes('--no-perf')
  const hooks = ['--trace', '--profile', '--count-anchors'].filter(flag => args.includes(flag))
  if (scoring && hooks.length) throw new Error(`Scoring cannot enable diagnostic hooks: ${hooks.join(', ')}`)
  const runId = args.find(arg => arg.startsWith('--run-id='))?.slice('--run-id='.length)
  if (!runId || !/^[A-Za-z0-9_-]+$/.test(runId)) throw new Error('A safe --run-id is required for each capture')
  return { mode: scoring ? 'score' : 'diagnostic', seconds, runId, hooks: hooks.map(flag => flag.slice(2)) }
}

/**
 * Artifact identity: mode, window and run id are part of the file name, and diagnostic
 * hooks are recorded too, so a score run cannot share a path with a traced diagnostic run.
 */
export function captureName({ tag, fixture, scenario, rate, mode, seconds, runId, viewport, hooks = [] }) {
  const prefix = `${tag}${fixture.split('-')[0]}_${scenario}_x${rate}`
  if (!/^[A-Za-z0-9_-]+$/.test(prefix)) throw new Error('Capture name contains unsafe characters')
  if (!viewport || !(viewport.width > 0) || !(viewport.height > 0) || !(viewport.dpr > 0)) {
    throw new Error('Capture name requires the emulated viewport')
  }
  const flags = [...hooks].sort()
  if (flags.some(flag => !/^[A-Za-z0-9_-]+$/.test(flag))) throw new Error('Capture name contains unsafe characters')
  const hookPart = flags.length ? '_' + flags.join('-') : ''
  return `${prefix}_${mode}_${seconds}s_${runId}_${viewport.width}x${viewport.height}dpr${viewport.dpr}${hookPart}`
}

export function verifyScoredEntry(entry, expectedDigest) {
  if (!/^[0-9a-f]{64}$/.test(expectedDigest ?? '')) {
    throw new Error('Scoring requires the registered BENCH_ENTRY_SHA256')
  }
  if (!entry?.path?.startsWith('/assets/') || entry.sha256 !== expectedDigest) {
    throw new Error('Served production entry differs from the registered build')
  }
}

/**
 * Score-mode scene gate. It reads only what the production page exposes (URL, DOM,
 * the selected file's bytes, the live WebGL context) so scoring never enables ?perf
 * or native hooks. `inputSha256` must be the SHA-256 of the File bytes the page read,
 * not merely its file name or the path the harness typed into the picker.
 */
export function verifyScoredScene({ url, perfHandle, inputFiles, expectedInput, inputSha256, expectedInputSha256, camera, followed, expectedCamera, quality, expectedQuality, canvas }) {
  if (new URL(url).searchParams.has('perf') || perfHandle) {
    throw new Error('Scoring must not enable ?perf diagnostics')
  }
  const normalize = file => String(file).replace(/\\/g, '/').replace(/\/+$/, '')
  const inputOk = expectedInputSha256
    ? /^[a-f0-9]{64}$/i.test(inputSha256 ?? '') && inputSha256 === expectedInputSha256
    : !!expectedInput && Array.isArray(inputFiles) &&
      inputFiles.some(file => normalize(file) === normalize(expectedInput))
  if (!inputOk) {
    throw new Error('Scoring replay input differs from the fixture')
  }
  const observedCamera = expectedCamera === 'follow' ? (followed ? 'follow' : null) : camera
  if (observedCamera !== expectedCamera) {
    throw new Error(`Scoring camera differs: expected ${expectedCamera}, got ${observedCamera}`)
  }
  if (!expectedQuality || quality !== expectedQuality) {
    throw new Error(`Scoring quality differs: expected ${expectedQuality}, got ${quality}`)
  }
  if (!canvas?.webgl || !(canvas.width > 0) || !(canvas.height > 0)) {
    throw new Error('3D canvas has no live WebGL drawing buffer')
  }
  return { camera: observedCamera, quality, input: expectedInput ?? `sha256:${inputSha256}`, canvas }
}

/**
 * Continuous-draw gate for score mode. Frames come from the 3D canvas capture stream
 * (not the page compositor): each hash covers only the WebGL canvas, so HUD/UI updates
 * cannot make a frozen 3D scene look alive. Gaps are bounded to catch a probe that
 * only sampled at the ends of a 30 s window.
 */
export function verifyScoredFrames(frames, { durationMs, minFrames = 4, minSpanRatio = 0.5, maxGapMs = 1500, edgeSlackMs = maxGapMs }) {
  // 只看计时窗口内的帧：窗口结束后的一次变化不能掩盖窗口末段冻结。采样时间相对
  // 窗口起点；非法时间戳同样丢弃。
  const inWindow = Array.isArray(frames)
    ? frames.filter(frame => Number.isFinite(frame?.at) && frame.at >= 0 && frame.at <= durationMs)
    : []
  if (inWindow.length < minFrames) {
    throw new Error(`Scoring saw too few canvas frames: ${inWindow.length}`)
  }
  const first = inWindow[0]
  const last = inWindow[inWindow.length - 1]
  const span = last.at - first.at
  if (!(span >= durationMs * minSpanRatio)) {
    throw new Error(`Scoring frames only span ${Math.round(span)} of ${durationMs} ms`)
  }
  // 只覆盖窗口前半段或后半段同样不能证明整个计时窗口在绘制：首帧必须接近
  // 窗口起点，末帧必须接近窗口终点。采样间隔上限就是允许的边缘空隙。
  const slack = Math.max(0, Number(edgeSlackMs) || 0)
  if (!(first.at <= slack)) {
    throw new Error(`Scoring frames start ${Math.round(first.at)} ms into the window (limit ${slack} ms)`)
  }
  if (!(last.at >= durationMs - slack)) {
    throw new Error(`Scoring frames stopped ${Math.round(durationMs - last.at)} ms before the window ended (limit ${slack} ms)`)
  }
  for (let i = 1; i < inWindow.length; i++) {
    const gap = inWindow[i].at - inWindow[i - 1].at
    if (gap < 0 || gap > maxGapMs) {
      throw new Error(`Scoring canvas sampling gap ${Math.round(gap)} ms exceeds ${maxGapMs} ms`)
    }
  }
  const blank = inWindow.find(frame => typeof frame.colors === 'number' && frame.colors < 2)
  if (blank) throw new Error('Scoring sampled a blank 3D canvas')
  if (inWindow.some(frame => typeof frame.hash !== 'string' || !frame.hash)) throw new Error('Missing canvas hash')
  const distinct = new Set(inWindow.map(frame => frame.hash)).size
  if (distinct < 2) throw new Error('Scoring saw a frozen 3D canvas')
  // 尾段按实际时间区间取：最后 25% 的窗口内至少有两帧不同。不能按样本数量取尾，
  // 否则窗口外补采的帧可以把窗口末段的冻结稀释掉。
  const tail = inWindow.filter(frame => frame.at >= durationMs * 0.75)
  if (tail.length < 2) {
    throw new Error('Scoring canvas stopped drawing before the window ended')
  }
  const tailDistinct = new Set(tail.map(frame => frame.hash)).size
  if (tailDistinct < 2) throw new Error('Scoring canvas stopped drawing before the window ended')
  // 一次重复采样可以是静止画面；超过两个允许的采样间隔仍无变化，就不能用 rAF 给这一窗评分。
  // 同哈希样本首尾之差是实测跨度；变化之间的间隔连同首尾边界另计。
  let runStart = first.at, lastChange = 0, maxSameHashMs = 0, maxChangeGapMs = 0
  for (let i = 1; i < inWindow.length; i++) {
    const frame = inWindow[i]
    if (frame.hash === inWindow[i - 1].hash) {
      maxSameHashMs = Math.max(maxSameHashMs, frame.at - runStart)
    } else {
      maxChangeGapMs = Math.max(maxChangeGapMs, frame.at - lastChange)
      lastChange = runStart = frame.at
    }
  }
  maxChangeGapMs = Math.max(maxChangeGapMs, durationMs - lastChange)
  if (maxChangeGapMs > 2 * maxGapMs) {
    throw new Error(`Scoring canvas stopped drawing: no hash change for ${Math.round(maxChangeGapMs)} ms`)
  }
  return { frames: inWindow.length, distinct, tailDistinct, spanMs: span, firstAt: first.at, lastAt: last.at,
    maxSameHashMs, maxChangeGapMs, ignored: frames.length - inWindow.length }
}

export function verifySceneResources(urls, expectedRoot, version, expectedDataset, requireVehicle) {
  if (!expectedRoot) throw new Error('BENCH_ASSET_ROOT is required to verify the served dataset')
  const root = new URL(expectedRoot)
  const base = root.pathname.replace(/\/$/, '')
  if (!expectedDataset || version.dataset_id !== expectedDataset ||
      !/^sha256:[a-f0-9]{64}$/i.test(version.content_digest)) throw new Error('Invalid dataset identity')
  const sources = { terrain: [], scenery: [], vehicles: [] }
  const maps = new Set()
  for (const raw of new Set(urls)) {
    const url = new URL(raw)
    const suffix = url.pathname.match(/(\/map\/([^/]+)\/(terrain\.u16\.bin|scenery\.glb)|\/glb\/\d+\/model\.glb)$/)
    if (!suffix) continue
    if (url.origin !== root.origin || url.pathname !== base + suffix[0]) {
      throw new Error('Mixed scene resource: ' + url.href)
    }
    if (suffix[1]?.includes('/map/')) maps.add(suffix[2])
    const group = suffix[3] === 'terrain.u16.bin' ? 'terrain' : suffix[3] === 'scenery.glb' ? 'scenery' : 'vehicles'
    sources[group].push(url.href)
  }
  if (maps.size > 1) throw new Error('Mixed map scene resources: ' + JSON.stringify([...maps]))
  if (!sources.terrain.length || !sources.scenery.length || (requireVehicle && !sources.vehicles.length)) {
    throw new Error('Missing required scene resources: ' + JSON.stringify({ sources, observed: urls.filter(raw => /terrain|scenery|model\.glb/.test(raw)).map(raw => new URL(raw).pathname).slice(-12) }))
  }
  return sources
}

export const soakCanvasCheck = 'stage-rgba32x24-sha256-v1'

// Sample only the replay canvas. HUD and page compositor changes do not enter the digest.
export async function sampleRenderedStage() {
  const stage = document.querySelector('[data-testid=replay3d-stage] canvas')
  if (!stage || !stage.width || !stage.height) throw new Error('Missing 3D canvas')
  const stream = stage.captureStream(0)
  const track = stream.getVideoTracks()[0]
  const reader = new MediaStreamTrackProcessor({ track }).readable.getReader()
  let timeout
  let frame
  try {
    track.requestFrame()
    const sample = await Promise.race([
      reader.read(),
      new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('No canvas frame')), 4000) }),
    ])
    frame = sample.value
    if (!frame) throw new Error('Missing canvas frame')
    const pageMs = performance.now()
    const ctx = new OffscreenCanvas(32, 24).getContext('2d')
    ctx.drawImage(frame, 0, 0, 32, 24)
    const pixels = ctx.getImageData(0, 0, 32, 24).data
    const colors = new Set()
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3]) colors.add((pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2])
    }
    if (colors.size < 2) throw new Error('Empty or uniform 3D canvas')
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', pixels))
    const hash = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
    return { width: frame.displayWidth, height: frame.displayHeight, colors: colors.size, pageMs, hash }
  } finally {
    clearTimeout(timeout)
    frame?.close()
    track.stop()
    await reader.cancel()
    reader.releaseLock()
  }
}


export const soakForegroundCheck = 'continuous-focus-visibility-v1'
