import * as THREE from 'three'
import type { PerspectiveCamera } from 'three'
import { assetProvider } from '../assetProvider.js'
import { anyAbortSignal } from './abortSignal.js'
import { feedbackPrefs } from '../../composables/useFeedbackPrefs.js'
import { fetchTankData } from '../agentData.js'
import type { AgentPlaybackShot } from '../../api/agent-replay-facets.js'

export const GUN_CLASSES = Object.freeze([
  'small', 'mid', 'main', 'large', 'huge', 'huge_extra', 'auto',
] as const)
export type GunClass = (typeof GUN_CLASSES)[number]
export const GUN_LAYERS = Object.freeze(['close', 'mid', 'far'] as const)

const TAG_CLASS: Record<string, GunClass> = Object.freeze(Object.fromEntries(
  GUN_CLASSES.flatMap(c => [[`wpn_shot_${c}`, c] as const, [`wpn_shot_${c}_mb`, c] as const]),
))

export const GUN_MAX_ATTENUATION_M = 500
export function gainForDistance(distanceM: number): number {
  if (!(distanceM >= 0) || distanceM >= GUN_MAX_ATTENUATION_M) return 0
  return Math.max(0.05, 1 - distanceM / GUN_MAX_ATTENUATION_M)
}
export function panForCameraSpace(x: number): number {
  if (!Number.isFinite(x)) return 0
  return Math.max(-0.8, Math.min(0.8, x))
}
const MAX_VOICES = 12
const GAIN_SMOOTHING_SECS = 0.05
const GAIN_TARGET_EPSILON = 0.002
export const GUNFIRE_BUFFER_CACHE_LIMIT = 48

type SoundIndex = Partial<Record<GunClass, Partial<Record<string, string[]>>>>
type GunClassTable = Record<string, Record<string, string>>

export interface GunfireVehicleDef {
  tank_id?: number | null
  gun_local?: unknown
  config_idx?: unknown
}

export interface GunfireAudioDeps {
  getCamera(): PerspectiveCamera
  getVehicleDef(shot: AgentPlaybackShot): GunfireVehicleDef | null
  assetSignal?(): AbortSignal | undefined
}

export interface GunfireAudio {
  prepare(defs: readonly GunfireVehicleDef[], signal?: AbortSignal): void
  invalidatePending(): void
  dispose(): void
  onShot(shot: AgentPlaybackShot, muzzle: THREE.Vector3): void
  update(): void
}

interface Voice {
  src: AudioBufferSourceNode
  gain: GainNode
  panner: StereoPannerNode
  muzzle: THREE.Vector3
  target: number
}

let soundIndexPromise: Promise<SoundIndex> | null = null
let gunClassTablePromise: Promise<GunClassTable> | null = null
const bufferCache = new Map<string, Promise<AudioBuffer[]>>()
let disabled = false

function getCachedBuffers(key: string): Promise<AudioBuffer[]> | undefined {
  const hit = bufferCache.get(key)
  if (!hit) return undefined
  bufferCache.delete(key)
  bufferCache.set(key, hit)
  return hit
}

function setCachedBuffers(key: string, req: Promise<AudioBuffer[]>): void {
  if (bufferCache.has(key)) bufferCache.delete(key)
  bufferCache.set(key, req)
  while (bufferCache.size > GUNFIRE_BUFFER_CACHE_LIMIT) {
    const oldest = bufferCache.keys().next().value
    if (oldest === undefined) break
    bufferCache.delete(oldest)
  }
}

function isPermanentAssetMiss(e: unknown): boolean {
  const message = e instanceof Error ? e.message : String(e)
  return message.includes("HTTP 404")
}

async function loadMetadata<T>(
  load: () => Promise<T>,
  slot: () => Promise<T> | null,
  assign: (v: Promise<T> | null) => void,
  signal?: AbortSignal,
): Promise<T> {
  const cached = slot()
  if (cached) return cached
  if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
  const request = load()
  assign(request)
  try {
    return await request
  } catch (e) {
    if (slot() === request) assign(null)
    if (!signal?.aborted && isPermanentAssetMiss(e)) disabled = true
    throw e
  }
}

function loadSoundIndex(signal?: AbortSignal): Promise<SoundIndex> {
  return loadMetadata(
    () => assetProvider.json<SoundIndex>('/sound/wpn/index.json', signal ? { signal } : undefined),
    () => soundIndexPromise,
    (v) => { soundIndexPromise = v },
    signal,
  )
}
function loadGunClassTable(signal?: AbortSignal): Promise<GunClassTable> {
  return loadMetadata(
    () => assetProvider.json<GunClassTable>('/sound/wpn/gun_class.json', signal ? { signal } : undefined),
    () => gunClassTablePromise,
    (v) => { gunClassTablePromise = v },
    signal,
  )
}

function loadBuffers(cls: string, layer: string, signal?: AbortSignal): Promise<AudioBuffer[]> {
  const key = `${cls}:${layer}`
  const pending = getCachedBuffers(key)
  if (pending) return pending
  if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
  const req = (async () => {
    const idx = await loadSoundIndex(signal)
    if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
    const files = idx[cls as GunClass]?.[layer] || []
    const audio = acquireContext()
    const buffers = await Promise.all(files.map(async f => {
      const bytes = await assetProvider.bytes(`/sound/wpn/${f}`, signal ? { signal } : undefined)
      if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
      const buffer = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? bytes.buffer as ArrayBuffer
        : bytes.slice().buffer
      return audio.decodeAudioData(buffer)
    }))
    return buffers.filter(b => !!b)
  })()
  setCachedBuffers(key, req)
  const evictIfCurrent = () => { if (bufferCache.get(key) === req) bufferCache.delete(key) }
  signal?.addEventListener('abort', evictIfCurrent, { once: true })
  req.then(
    () => { signal?.removeEventListener('abort', evictIfCurrent) },
    () => {
      signal?.removeEventListener('abort', evictIfCurrent)
      evictIfCurrent()
    },
  )
  return req
}

let ctx: AudioContext | null = null
function acquireContext(): AudioContext {
  if (!ctx) ctx = new window.AudioContext()
  if (ctx.state === 'suspended') ctx.resume().catch(() => { /* 无手势期拒绝：留待下次 */ })
  return ctx
}

export function createGunfireAudio(deps: GunfireAudioDeps): GunfireAudio {
  const voices = new Set<Voice>()
  const classCache = new Map<string, GunClass | null>()
  let generation = 0
  let prepareController = new AbortController()

  function resolveClass(
    tankId: number | null | undefined,
    gunLocal: unknown,
    configIdx: unknown,
    signal?: AbortSignal,
  ): Promise<GunClass | null> {
    if (tankId == null) return Promise.resolve(null)
    const gunKey = gunLocal != null ? String(Number(gunLocal)) : null
    const key = `${tankId}:${gunKey ?? 'cfg:' + String(configIdx)}`
    const hit = classCache.get(key)
    if (hit !== undefined) return Promise.resolve(hit)
    return (async (): Promise<GunClass | null> => {
      const table = await loadGunClassTable(signal)
      if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
      const perTank = table[String(tankId)]
      let tag: string | undefined
      if (gunKey != null && perTank) tag = perTank[gunKey]
      if (!tag && configIdx != null && perTank) {
        try {
          const tank = await fetchTankData(tankId)
          if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
          const cfg = (tank?.configs || [])[Number(configIdx)]
          const gl = cfg?.gun_local != null ? String(Number(cfg.gun_local)) : null
          if (gl) tag = perTank[gl]
        } catch (err) {
          if (signal?.aborted) throw err
          /* tank 数据缺失 → 不播 */
        }
      }
      const cls = tag != null ? (TAG_CLASS[tag] ?? null) : null
      classCache.set(key, cls)
      return cls
    })()
  }

  function releaseVoiceNodes(v: Voice): void {
    v.src.onended = null
    try { v.src.disconnect?.() } catch { /* already disconnected */ }
    try { v.gain.disconnect?.() } catch { /* already disconnected */ }
    try { v.panner.disconnect?.() } catch { /* already disconnected */ }
  }

  async function play(cls: GunClass, muzzle: THREE.Vector3, gen: number): Promise<void> {
    if (disabled || gen !== generation) return
    const camera = deps.getCamera()
    const distance = muzzle.distanceTo(camera.position)
    if (distance >= GUN_MAX_ATTENUATION_M) return
    const signal = deps.assetSignal?.()
    const buffers = await loadBuffers(cls, 'close', signal)
    if (gen !== generation || disabled || !feedbackPrefs.value.battleSound) return
    if (!buffers.length || voices.size >= MAX_VOICES) return
    const nowCamera = deps.getCamera()
    const nowDistance = muzzle.distanceTo(nowCamera.position)
    if (nowDistance >= GUN_MAX_ATTENUATION_M) return
    const audio = acquireContext()
    if (audio.state !== 'running') return
    const local = muzzle.clone().applyMatrix4(nowCamera.matrixWorldInverse)
    const horiz = Math.hypot(local.x, local.z)
    const pan = panForCameraSpace(horiz > 1e-6 ? local.x / horiz : 0)
    const src = audio.createBufferSource()
    src.buffer = buffers[Math.floor(Math.random() * buffers.length)]
    const gain = audio.createGain()
    const panner = audio.createStereoPanner()
    const voice: Voice = { src, gain, panner, muzzle: muzzle.clone(), target: gainForDistance(nowDistance) }
    gain.gain.value = voice.target
    panner.pan.value = pan
    src.connect(gain).connect(panner).connect(audio.destination)
    src.onended = () => {
      voices.delete(voice)
      releaseVoiceNodes(voice)
    }
    voices.add(voice)
    src.start()
  }

  function stopVoices(): void {
    for (const v of voices) {
      v.src.onended = null
      try { v.src.stop() } catch { /* already stopped */ }
      releaseVoiceNodes(v)
    }
    voices.clear()
  }

  function update(): void {
    if (!voices.size || !ctx || ctx.state !== 'running') return
    const camera = deps.getCamera()
    const now = ctx.currentTime
    for (const voice of voices) {
      const target = gainForDistance(voice.muzzle.distanceTo(camera.position))
      if (Math.abs(target - voice.target) < GAIN_TARGET_EPSILON) continue
      voice.target = target
      voice.gain.gain.setTargetAtTime(target, now, GAIN_SMOOTHING_SECS)
    }
  }

  return {
    prepare(defs, signal) {
      generation++
      const gen = generation
      prepareController.abort()
      prepareController = new AbortController()
      if (disabled || !feedbackPrefs.value.battleSound) return
      const linked = anyAbortSignal([prepareController.signal, deps.assetSignal?.(), signal])
      const activeSignal = linked.signal
      if (activeSignal.aborted) {
        linked.dispose()
        return
      }
      void (async () => {
        try {
          const classes = new Set<GunClass>()
          await Promise.all(defs.map(d => resolveClass(d.tank_id, d.gun_local, d.config_idx, activeSignal)
            .then(c => { if (c !== null) classes.add(c) })))
          if (gen !== generation || activeSignal.aborted) return
          await Promise.all([...classes].map(c => loadBuffers(c, 'close', activeSignal)))
        } catch (e) {
          if (activeSignal.aborted) return
          console.warn('[gunfire] 预热失败（资产源缺 sound/wpn？）:', e)
        } finally {
          linked.dispose()
        }
      })()
    },
    update,
    onShot(shot, muzzle) {
      if (disabled || !feedbackPrefs.value.battleSound) return
      const def = deps.getVehicleDef(shot)
      if (!def) return
      const gen = generation
      const signal = deps.assetSignal?.()
      void resolveClass(def.tank_id, def.gun_local, def.config_idx, signal)
        .then(c => {
          if (c === null) return undefined
          if (gen !== generation || disabled || !feedbackPrefs.value.battleSound) return undefined
          return play(c, muzzle, gen)
        })
        .catch(() => { /* resolveClass 内已置缓存，静默 */ })
    },
    invalidatePending() {
      generation++
      stopVoices()
    },
    dispose() {
      generation++
      prepareController.abort()
      prepareController = new AbortController()
      stopVoices()
    },
  }
}

export function __resetGunfireAudioForTest(): void {
  soundIndexPromise = null
  gunClassTablePromise = null
  bufferCache.clear()
  disabled = false
  ctx = null
}

export function __touchBufferCacheForTest(key: string, value: Promise<AudioBuffer[]> = Promise.resolve([])): string[] {
  const hit = getCachedBuffers(key)
  if (!hit) setCachedBuffers(key, value)
  return [...bufferCache.keys()]
}
