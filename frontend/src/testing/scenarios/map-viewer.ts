import { nextTick, watch } from 'vue'
import type { Mesh } from 'three'
import { readViewerAssets, type Assets } from './viewerAssets.js'
import type { PlaybackHost } from '../../scene/playback/sceneHost.js'
import type { MapWorldLoaderState } from '../../scene/playback/mapWorldLoader.js'
import { probe } from './canvas.js'
import type { Lab } from './lab.js'
import { observeMap, type MapCatalog, type MapStore, type MapTaskTarget, type Slots } from './mapObserver.js'

type Task = { assets: Assets; targets: MapTaskTarget[]; camera: 'top'; activityPolicy: string; staticMs: number; quality: string }

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const idle = () => ({ active: 0, waiting: 0, draining: 0 })

function selection(lab: Lab<Task>, target: MapTaskTarget, catalog: MapCatalog, store: MapStore,
  destroy: () => void, advance: () => void) {
  const handle = lab.begin(target.id)
  const { task } = lab
  const identity = catalog.selected()
  handle.emit('map.catalog', identity)
  let ended = false, submitted = false, sceneEpoch = 0
  let signal: AbortSignal | undefined, world: MapWorldLoaderState | undefined, slots: Slots = idle
  let resourcesValid = false
  let detach = () => {}
  const pending: Promise<unknown>[] = []
  const requests = new AbortController()
  lab.bind(handle, requests.signal)

  const stop = watch(() => store.loadError, error => {
    if (error) end('failed', error.code)
  })
  const assets = readViewerAssets(requests.signal).then(observed => {
    if (ended) return
    handle.emit('map.assets', observed)
    if (Object.keys(task.assets).some(key => observed[key as keyof Assets] !== task.assets[key as keyof Assets])) {
      end('failed', 'asset-mismatch')
    }
  }, () => end('failed', 'asset-unavailable'))
  pending.push(assets)

  function end(terminal: 'ready' | 'failed' | 'cancelled', reason?: string) {
    if (ended) return
    ended = true
    stop()
    detach()
    handle.end(terminal, reason)
    if (task.controlMode === 'automatic' && terminal !== 'cancelled' && !lab.signal.aborted) advance()
  }

  // Slots reject the consumer immediately on abort. The physical decoder can still be draining.
  async function release() {
    end('cancelled', 'map-released')
    requests.abort()
    handle.emit('map.released', { ...slots(), aborted: !signal || signal.aborted })
    await Promise.allSettled(pending)
    while (slots().active || slots().waiting || slots().draining) await delay(50)
    const disposed = !world?.terrainMesh && !world?.heightField && !world?.mapScenery
    handle.emit('map.settled', { ...slots(), aborted: !signal || signal.aborted, disposed })
  }

  function load(signalForWorld: AbortSignal, epoch: number, state: MapWorldLoaderState, counts: Slots) {
    world = state
    signal = signalForWorld
    sceneEpoch = epoch
    slots = counts
    lab.bind(handle, signal)
    let done!: () => void
    pending.push(new Promise<void>(resolve => { done = resolve }))
    let terrainValid = false
    return {
      done,
      track(...tasks: Promise<unknown>[]) { pending.push(...tasks) },
      terrain() {
        if (ended) return
        const meta = state.heightMeta as { key: string; mapId: number; size: number; terrainBinSha256?: string; meshes?: number } | null
        const samples = state.heightField?.length ?? 0
        handle.emit('map.terrain', { sceneEpoch, mapKey: meta?.key ?? null, mapId: meta?.mapId ?? null,
          size: meta?.size ?? null, samples, terrainSha256: meta?.terrainBinSha256 ?? null, declaredMeshes: meta?.meshes ?? null })
        terrainValid = !!meta && meta.key === target.mapKey && meta.mapId === target.mapId && samples > 0 &&
          samples === meta.size ** 2 && (!target.terrainSha256 || target.terrainSha256 === meta.terrainBinSha256)
      },
      scenery() {
        if (ended) return
        let meshes = 0
        state.mapScenery?.traverseVisible(node => {
          const mesh = node as Mesh
          if (mesh.isMesh && mesh.geometry.getAttribute('position')?.count > 0) meshes++
        })
        const mounted = !!state.mapScenery?.parent
        const groundLayers = state.groundLayers ? 'ready' : ['high', 'ultra'].includes(store.qualityKey) ? 'fallback' : 'skipped'
        handle.emit('map.scenery', { sceneEpoch, meshes, mounted, groundLayers })
        const declaredEmpty = (state.heightMeta as { meshes?: number } | null)?.meshes === 0
        resourcesValid = terrainValid && mounted && (meshes > 0 || declaredEmpty) &&
          (!target.requiredLayers.includes('groundLayers') || groundLayers === 'ready')
      },
    }
  }

  async function submit(scene: PlaybackHost) {
    if (ended || submitted || !scene.session.isReadySession() || scene.session.sessionMode() !== 'map' || !scene.renderer) return
    submitted = true
    const { renderer, mapWorld } = scene
    const canvas = renderer.domElement
    const matches = () => scene.session.sessionEpoch() === sceneEpoch && !signal?.aborted && !scene.destroyed &&
      scene.DATA?.meta.map_id === identity.variantId && mapWorld.mapKey() === target.mapKey &&
      scene.QKEY === task.quality && store.qualityKey === task.quality && store.cam === task.camera &&
      canvas.isConnected && !!canvas.clientWidth && !!canvas.clientHeight && !renderer.getContext().isContextLost()
    if (store.assetIssues.length || store.assetDegraded) {
      handle.emit('map.degraded', { issues: store.assetIssues.length, degraded: store.assetDegraded,
        variantIncomplete: store.assetIssues.some(issue => issue.status === 'variant-fail-closed') })
    }
    const terrain = mapWorld.terrainMesh()
    const terrainVertices = terrain?.visible && terrain.parent === scene.scene ? terrain.geometry.getAttribute('position')?.count : 0
    if (!resourcesValid || !terrainVertices || !renderer.info.render.triangles) return end('failed', 'required-layer-missing')
    if (!matches()) return end('failed', 'map-identity')
    handle.emit('map.frame', { sceneEpoch, mapKey: mapWorld.mapKey(), variantId: scene.DATA?.meta.map_id,
      camera: store.cam, quality: store.qualityKey, effectiveQuality: scene.QKEY, terrainVertices,
      triangles: renderer.info.render.triangles, ...renderer.info.memory, visibility: document.visibilityState })

    const contextLost = () => end('failed', 'context-lost')
    canvas.addEventListener('webglcontextlost', contextLost)
    let timer: ReturnType<typeof setTimeout>
    detach = () => { clearTimeout(timer); canvas.removeEventListener('webglcontextlost', contextLost) }
    const image = await probe(canvas)
    await assets
    if (ended) return
    handle.emit('map.visual', { sceneEpoch, ...image })
    const start = performance.now()
    function complete() {
      if (ended) return
      const elapsedMs = performance.now() - start
      if (elapsedMs < task.staticMs) { timer = setTimeout(complete, Math.ceil(task.staticMs - elapsedMs)); return }
      const counts = slots()
      handle.emit('map.window', { sceneEpoch, elapsedMs, ...counts, paused: scene.paused, visibility: document.visibilityState })
      if (!matches() || scene.paused || counts.active || counts.waiting || counts.draining) return end('failed', 'map-interrupted')
      end('ready')
    }
    timer = setTimeout(complete, task.staticMs)
  }

  return { store, destroy, release, load, submit(scene: PlaybackHost) {
    void submit(scene).catch(() => end('failed', 'map-probe'))
  } }
}

export function install(lab: Lab<Task>) {
  let catalog: MapCatalog
  let active: ReturnType<typeof selection> | undefined
  let index = 0
  const settling = new Set<Promise<void>>()
  function release(store: MapStore) {
    if (store !== active?.store) return
    const pending = active.release()
    active = undefined
    settling.add(pending)
    void pending.finally(() => settling.delete(pending))
  }

  async function next() {
    if (index > 0) {
      await catalog.navigate()
      await nextTick()
      await Promise.all(settling)
    }
    if (lab.signal.aborted) return
    const target = lab.task.targets[index++]
    if (!target) return lab.finish()
    if (await catalog.navigate(target)) lab.fail('map-navigation')
  }
  const advance = () => { void next().catch(() => lab.fail('map-navigation')) }

  observeMap({
    continuous: lab.task.activityPolicy === 'continuous-test',
    catalog(page) {
      catalog = page
      if (!lab.task.targets.every(target => page.available(target))) return lab.fail('unsupported-map')
      if (lab.task.controlMode === 'automatic') advance()
    },
    load(store, destroy) {
      release(store)
      const selected = catalog.selected()
      const target = lab.task.targets.find(t => t.mapKey === selected.mapKey && selected.mapId === t.mapId &&
        (t.variantId ?? t.mapId) === selected.variantId)
      if (!target || selected.mode !== '3d' || (lab.task.controlMode === 'automatic' && target !== lab.task.targets[index - 1])) {
        return lab.fail('map-mismatch')
      }
      active = selection(lab, target, catalog, store, destroy, advance)
    },
    world(store, signal, epoch, state, slots) {
      return store === active?.store ? active.load(signal, epoch, state, slots) : undefined
    },
    submit(scene) { if (scene.store === active?.store) active.submit(scene) },
    release,
  })

  return async () => {
    active?.destroy()
    await Promise.all(settling)
    observeMap()
  }
}
