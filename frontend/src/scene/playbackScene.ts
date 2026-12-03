import { createSceneHost, type PlaybackHost, type PlaybackOptions, type SceneHostOptions } from './playback/sceneHost.js'
import { installSceneState } from './playback/sceneState.js'
import { installSceneAssembly } from './playback/sceneAssembly.js'
import { installRenderLoop, installPerfProbe } from './playback/renderLoop.js'
import { installTransport } from './playback/transport.js'
import { installSessionRuntime, createPlaybackSession } from './playback/sessionRuntime.js'
import { createPlaybackApi } from './playback/publicApi.js'
import { QUALITY_PRESETS } from './playback/quality.js'
import { tracerSpanSecs, occlusionCells, occlusionFootprintCells } from './playback/pure.js'
import { COLOR_FRIENDLY, COLOR_ENEMY, COLOR_UNKNOWN, TRACER_FRIENDLY, TRACER_ENEMY } from './playback/palette.ts'

export { QUALITY_PRESETS, tracerSpanSecs, occlusionCells, occlusionFootprintCells }
export { COLOR_FRIENDLY, COLOR_ENEMY, COLOR_UNKNOWN, TRACER_FRIENDLY, TRACER_ENEMY }

export function createPlaybackHost(options: SceneHostOptions, contactShadowOverride?: boolean) {
  const host = (): PlaybackHost => ready
  const base = createSceneHost(options)
  const state = installSceneState(base, host, contactShadowOverride)
  const loop = installRenderLoop(state, host)
  const transport = installTransport(loop, host)
  const runtime = installSessionRuntime(transport, host)
  const assembly = installSceneAssembly(runtime, host)
  const probe = installPerfProbe(assembly, host)
  const ready = createPlaybackSession(probe)
  return ready
}

export function initPlayback(
  container: HTMLElement,
  store: SceneHostOptions['store'],
  labelOverlay: SceneHostOptions['labelOverlay'] = null,
  { contactShadowOverride, recorderReticle = null, ...options }: PlaybackOptions = {},
) {
  const ready = createPlaybackHost({ ...options, container, store, labelOverlay, recorderReticle }, contactShadowOverride)
  ready.animate()
  ready.applyGlbGate()
  return createPlaybackApi(ready)
}
