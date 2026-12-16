import type { Mesh, Object3D } from 'three'
import type { TankHost } from '../../scene/tankViewer/sceneHost.js'
import type { Lab } from './lab.js'
import { probe } from './canvas.js'
import { observeArmor } from './armorObserver.js'
import { readViewerAssets, type Assets } from './viewerAssets.js'

type Target = { id: string; tankId: number; config: number; turretNode: number; gunNode: number; upgrade: 'top' }
type Task = { assets: Assets; targets: Target[]; staticMs: number }

function vertices(root: Object3D) {
  let total = 0
  root.traverse(node => {
    const mesh = node as Mesh
    if (mesh.isMesh) total += mesh.geometry.getAttribute('position')?.count ?? 0
  })
  return total
}

// The viewer also draws a stage, lighting and UI. Require actual visual geometry in this submission.
function visibleMeshes(viewer: TankHost, visual: Object3D) {
  const list = viewer.renderer!.renderLists.get(viewer.scene!, 0)
  const visible = new Set<Object3D>()
  visual.traverseVisible(node => visible.add(node))
  return [...list.opaque, ...list.transparent, ...list.transmissive].filter(item =>
    visible.has(item.object) && item.material.visible && item.material.opacity > 0 &&
    (item.geometry?.getAttribute('position')?.count ?? 0) > 0).length
}

function selection(lab: Lab<Task>, viewer: TankHost, target: Target, advance: () => void) {
  const handle = lab.begin(target.id)
  const controller = new AbortController()
  const pending = new Set<Promise<unknown>>()
  let ended = false, submitted = false, released = false
  let timer: number | undefined
  let targetSignal: AbortSignal | undefined
  let modelSignal: AbortSignal | undefined
  let dataRecorded = false, degraded = false
  const layers = new Set<string>()
  lab.bind(handle, controller.signal)

  function track(request: Promise<unknown>) {
    pending.add(request)
    const done = () => pending.delete(request)
    void request.then(done, done)
  }

  function end(result: 'ready' | 'failed' | 'cancelled', reason?: string) {
    if (ended) return
    ended = true
    clearTimeout(timer)
    handle.end(result, reason)
    if (lab.task.controlMode === 'automatic' && !lab.signal.aborted) {
      if (result === 'ready') advance()
      else lab.finish()
    }
  }

  const fail = (reason: string) => end('failed', reason)
  track(readViewerAssets(controller.signal).then(actual => {
    if (ended) return
    handle.emit('armor.assets', actual)
    if (Object.keys(lab.task.assets).some(k => actual[k as keyof Assets] !== lab.task.assets[k as keyof Assets])) {
      fail('asset-mismatch')
    }
  }, () => fail('asset-unavailable')))

  function recordData() {
    if (dataRecorded) return
    dataRecorded = true
    const data = viewer.tankData
    handle.emit('armor.data', { tankId: data?.tank_id, tier: data?.tier, targetLoadGen: viewer.targetLoadGen })
    if (data?.tank_id !== target.tankId || !data.tier || data.tier > 10 ||
        data.model_url !== '/glb/' + target.tankId + '/collision.glb' ||
        data.visual_model_url !== '/glb/' + target.tankId + '/model.glb') fail('armor-identity')
  }

  function layer(kind: 'collision' | 'visual', loadGen: number, reused: boolean) {
    if (ended || loadGen !== viewer.loadGen) return
    const root = kind === 'collision' ? viewer.ml.models.armorModel : viewer.ml.models.tankModel
    if (!root || root.parent !== viewer.scene) return fail('armor-model')
    const count = vertices(root)
    if (!count) return fail('empty-model')
    layers.add(kind)
    handle.emit('armor.model', { tankId: viewer.tankData?.tank_id, loadGen, kind, vertices: count, reused })
  }

  function submit(revision: number) {
    if (ended || submitted || layers.size !== 2 || pending.size || !viewer.renderer || !viewer.camera) return
    const { loadGen, renderer, camera } = viewer
    const visual = viewer.ml.models.tankModel
    const config = viewer.dl.getCurrentConfigIdx()
    if (config !== target.config) {
      if (lab.task.controlMode === 'ui') return fail('armor-config')
      try { viewer.dl.applyConfig(target.config) } catch { fail('armor-config') }
      return // Only a subsequent render can prove the newly applied configuration.
    }
    const cfg = viewer.tankData?.configs?.[config]
    const mode = viewer.penetrationMode ? 'penetration' : viewer.collisionMode ? 'collision' : 'model'
    const upgrade = viewer.upgradeOptions('target').upgrade
    const stamp = { loadGen, revision }
    handle.emit('armor.config', { ...stamp, tankId: viewer.tankData?.tank_id, config, mode, upgrade,
      turretNode: cfg?.turret_node, gunNode: cfg?.gun_node })
    if (!visual || viewer.dl.getCurrentTargetId() !== target.tankId || cfg?.turret_node !== target.turretNode ||
        cfg.gun_node !== target.gunNode || mode !== 'model' || upgrade !== target.upgrade) return fail('armor-config')
    const meshes = visibleMeshes(viewer, visual)
    if (!meshes) return fail('model-hidden')
    submitted = true
    handle.emit('armor.submitted', { ...stamp, visibleMeshes: meshes, ...renderer.info.memory,
      cameraX: camera.position.x, cameraY: camera.position.y, cameraZ: camera.position.z })
    track(probe(renderer.domElement).then(picture => {
      if (ended) return
      handle.emit('armor.frame', { ...stamp, ...picture })
      const start = performance.now()
      function check() {
        if (ended) return
        if (viewer.contextLost || viewer.loadGen !== loadGen || viewer.ml.models.tankModel !== visual ||
            viewer.dl.getCurrentConfigIdx() !== config || viewer.collisionMode || viewer.penetrationMode ||
            viewer.destroyed || pending.size) return fail('armor-interrupted')
        const elapsedMs = performance.now() - start
        if (elapsedMs < lab.task.staticMs) {
          timer = window.setTimeout(check, Math.ceil(lab.task.staticMs - elapsedMs))
          return
        }
        handle.emit('armor.window', { ...stamp, elapsedMs, pending: pending.size, visibility: document.visibilityState })
        end('ready')
      }
      timer = window.setTimeout(check, lab.task.staticMs)
    }).catch(() => fail('canvas-unavailable')))
  }

  return {
    target, submit, fail, track,
    warn() {
      if (ended || degraded) return
      degraded = true
      handle.emit('armor.degraded', { reason: 'optional-appearance' })
    },
    ended: () => ended,
    bindTarget(signal: AbortSignal) {
      targetSignal = signal
      lab.bind(handle, signal)
      return track
    },
    model(key: 'armor' | 'visual', gen: number, signal: AbortSignal, request: Promise<void>) {
      recordData()
      modelSignal = signal
      lab.bind(handle, signal)
      track(request.then(() => layer(key === 'armor' ? 'collision' : 'visual', gen, false)))
    },
    reuse() {
      recordData()
      layer('collision', viewer.loadGen, true)
      layer('visual', viewer.loadGen, true)
    },
    async release(scope: 'tank' | 'config' | 'viewer', disposed: boolean | Promise<boolean>) {
      if (released) return
      released = true
      end('cancelled', 'selection-released')
      controller.abort()
      const aborted = (!targetSignal || targetSignal.aborted) && (!modelSignal || modelSignal.aborted)
      handle.emit('armor.released', { scope, pending: pending.size, aborted })
      await Promise.allSettled(pending)
      handle.emit('armor.settled', { scope, pending: pending.size, disposed: await disposed })
    },
  }
}

export function install(lab: Lab<Task>) {
  let host: TankHost | undefined
  let index = 0, revision = 0
  let current: ReturnType<typeof selection> | undefined
  const draining: Promise<void>[] = []
  const previousModels: Array<(cleared: boolean) => void> = []
  const { targets } = lab.task

  function begin(viewer: TankHost) {
    const target = targets[index]!
    current = selection(lab, viewer, target, () => {
      const next = targets[index + 1]
      if (!next) return lab.finish()
      if (next.tankId !== target.tankId) {
        if (!viewer.dl.selectTank('target', next.tankId)) lab.fail('selection-denied')
      } else {
        try { viewer.dl.applyConfig(next.config) } catch { lab.fail('armor-config') }
      }
    })
  }

  observeArmor({
    mount(viewer) {
      if (host || current) return lab.fail('unexpected-viewer')
      host = viewer
      begin(viewer)
    },
    target(id, signal) {
      if (!host || !current) return
      if (id !== current.target.tankId) {
        if (id !== targets[index + 1]?.tankId) {
          lab.fail('unexpected-tank')
          return
        }
        // The old models stay mounted until the next JSON resolves or the viewer is destroyed.
        const cleared = new Promise<boolean>(resolve => previousModels.push(resolve))
        draining.push(current.release('tank', cleared))
        index++
        begin(host)
      }
      return current.bindTarget(signal)
    },
    model(key, gen, signal, request) { current?.model(key, gen, signal, request) },
    cleared() {
      if (!host) return
      const cleared = !host.ml.models.armorModel && !host.ml.models.tankModel && !window.__DBG__
      for (const release of previousModels.splice(0)) release(cleared)
    },
    appearance(request) {
      const owner = current
      if (owner) owner.track(request.then(result => {
        if (result && Object.keys(result).length) owner.warn()
      }, owner.warn))
    },
    applied() {
      revision++
      if (!host || !current?.ended()) return
      const next = targets[index + 1]
      if (next?.tankId !== current.target.tankId || next.config !== host.dl.getCurrentConfigIdx()) return
      draining.push(current.release('config', true))
      index++
      begin(host)
      current.reuse()
    },
    submit(viewer) {
      if (viewer === host) current?.submit(revision)
    },
    error(lost) { current?.fail(lost ? 'context-lost' : 'viewer-load') },
    destroyed(viewer) {
      if (viewer !== host || !current) return
      const disposed = viewer.controlEvents.signal.aborted && !viewer.ml.models.tankModel &&
        !viewer.ml.models.armorModel && !window.__DBG__ &&
        !viewer.renderer?.domElement.isConnected && !viewer.rafId && !viewer.pendingTimers.size && !viewer.cleanups.length
      draining.push(current.release('viewer', disposed))
      host = undefined
    },
  })
  return async () => {
    host?.destroy()
    observeArmor()
    await Promise.all(draining)
  }
}
