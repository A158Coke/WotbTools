import * as THREE from 'three'
import type { RicochetGrid } from '../armorCollisionPack.js'
import type { PredictionInput } from './hePrediction.js'
import type { Work, Result } from './hePrediction.worker.js'
import { makeSurface } from './hePredictionSurface.js'
import { visiblePoints } from './heVisiblePoints.js'
import { shellAngles, shellTypeOf } from './armorPlateModel.js'
import type { HeatmapDeps } from './heatmap.js'

type OverlayDeps = Pick<HeatmapDeps, 'getSelectedShell' | 'getPenetrationMode' | 'getCamera'
  | 'equipmentCoeffs' | 'equalizerDamageMul' | 'resolveCaliberFor'> & {
  hasPrimary: () => boolean
  heatMeshes: () => { primary: THREE.Mesh[]; spaced: THREE.Mesh[]; external: THREE.Mesh[] }
  getGrid: () => RicochetGrid | null
  prepareClipPlane: () => THREE.Plane | null
}

export function createHePredictionOverlay(deps: OverlayDeps) {
  let prediction: ReturnType<typeof createHePredictionView> | null = null
  function releasePrediction() {
    if (!prediction) return
    document.getElementById('armor-result-legend')?.classList.remove('is-he')
    prediction.dispose()
    prediction = null
  }

  function preparePredictionScene() {
    const sh = deps.getSelectedShell()
    if (!deps.getPenetrationMode() || !sh || shellTypeOf(sh) !== 'he' || !deps.hasPrimary()) {
      releasePrediction()
      return null
    }
    if (!prediction) {
      const { primary, spaced, external } = deps.heatMeshes()
      const meshes = [...primary, ...spaced, ...external].filter(mesh => !mesh.userData.armorStateHidden)
      prediction = createHePredictionView(meshes, window.matchMedia?.('(pointer: coarse)').matches ?? false)
      document.getElementById('armor-result-legend')?.classList.add('is-he')
    }
    const plane = deps.prepareClipPlane()
    const { thickMul, penMul } = deps.equipmentCoeffs()
    prediction.update({
      camera: deps.getCamera(), grid: deps.getGrid(), plane,
      damage: (sh.damage ?? 0) * deps.equalizerDamageMul(), explosionRadius: sh.explosion_radius ?? 0,
      penetration: (sh.penetration ?? 0) * penMul, liningFactor: thickMul,
      normalization: shellAngles(sh, true).norm, caliber: deps.resolveCaliberFor(sh),
    })
    return prediction.scene
  }
  return { preparePredictionScene, releasePrediction }
}

interface Frame {
  camera: THREE.Camera
  grid: RicochetGrid | null
  plane: THREE.Plane | null
  damage: number
  explosionRadius: number
  liningFactor: number
  penetration: number
  normalization: number
  caliber: number
}

export function createHePredictionView(sources: THREE.Mesh[], mobile: boolean) {
  const scene = new THREE.Scene()
  const surfaces = sources.map(src => makeSurface(src, mobile ? .44 : .29))
  const pointCount = surfaces.reduce((n, s) => n + s.points.length, 0)
  const world = new Float32Array(pointCount * 3)
  const faces: number[] = [], flags: number[] = []
  const targets: { surface: typeof surfaces[number]; offsets: number[] }[] = []
  for (const surface of surfaces) {
    scene.add(surface.mesh, surface.depth)
    const start = targets.length
    for (const _ of surface.points) targets.push({ surface, offsets: [] })
    surface.ids.forEach((id, vertex) => targets[start + id].offsets.push(vertex))
    const side = (surface.mesh.material.side === THREE.DoubleSide ? 1 : 0) |
      (surface.src.userData.armorSection === 'gunBarrel' ? 2 : 0)
    for (let i = 0; i < surface.ids.length; i += 3) {
      faces.push(start + surface.ids[i], start + surface.ids[i+1], start + surface.ids[i+2])
      flags.push(side)
    }
  }
  const triangles = Uint32Array.from(faces), sides = Uint8Array.from(flags)
  let worker: Worker | undefined
  let busy = false, failed = false, disposed = false
  let epoch = 0, sentEpoch = -1
  let latestClip: number[] | null = null
  const submittedProjection = new THREE.Matrix4(), projection = new THREE.Matrix4()
  let previousGrid: RicochetGrid | null = null
  let signature = ''
  let nextInput: PredictionInput | undefined
  let nextCamera: THREE.Camera | undefined
  const submitted = new THREE.Vector3(Infinity, Infinity, Infinity)
  const eye = new THREE.Vector3()

  function fail(error: unknown) {
    console.error('[HE] splash preview unavailable', error)
    failed = true
    worker?.terminate()
    worker = undefined
    for (const s of surfaces) s.uniforms.unavailable.value = true
  }

  // 在途发送的回写是否走单调上移：携带新输入的发送对应 changed 后的零填充
  // 首轮（直接写入，负值也要落盘）；仅相机变化的重启不携带输入，其 12/200 方向
  // 粗值绝不能覆盖已收敛的高方向值——否则每次轻转相机都会把场打暗数秒再慢慢
  // 恢复（实测 15° 后 1.5–4s 均值 −24%、零值顶点 +1.8k）。
  // 仅相机变化的重启（不携带新输入）在**粗估档**保留旧显示：采样起点依赖 eye
  //（0.1m 外移），跨视角真值可升可降，单调性只在同一视角同一梯子内成立。
  // 旧视角已收敛顶点在粗估档（order<800、deferred<200）不回写，避免转动瞬间
  // 整场打暗；当前视角到达该点类的终档（order=800 / deferred=200）后必须
  // 无条件回写，否则场会累积历史最大值、偏离当前视角结果（评审 2026-12-24）。
  let monotoneReplies = false
  let finalEndById: Map<number, number> | null = null

  function send() {
    if (!nextCamera || failed || disposed) return
    submitted.setFromMatrixPosition(nextCamera.matrixWorld)
    submittedProjection.copy(projection)
    const deferred: number[] = []
    const order = visiblePoints(world, triangles, sides, projection, latestClip, mobile ? 144 : 224, deferred)
    const carriesInput = nextInput !== undefined
    const work: Work = { epoch: ++epoch, mobile, order, deferred: Uint32Array.from(deferred),
      eye: submitted.toArray(), input: nextInput }
    monotoneReplies = !carriesInput
    if (monotoneReplies) {
      // 每点类的终档：deferred 点 200、order 点 800；低于终档的回写按单调处理。
      finalEndById = new Map<number, number>()
      for (const id of work.deferred) finalEndById.set(id, 200)
      for (const id of order) if (!finalEndById.has(id)) finalEndById.set(id, 800)
    } else {
      finalEndById = null
    }
    sentEpoch = epoch
    nextInput = undefined
    nextCamera = undefined
    try {
      if (!worker) {
        worker = new Worker(new URL('./hePrediction.worker.ts', import.meta.url), { type: 'module' })
        worker.onerror = fail
        worker.onmessageerror = fail
        worker.onmessage = ({ data }: MessageEvent<Result>) => {
          if (disposed || failed || data.epoch !== sentEpoch) return
          busy = !data.done && !data.previewDone && data.initial
          if (data.epoch !== epoch) { busy = false; send(); return }
          data.ids.forEach((id, i) => {
            const { surface, offsets } = targets[id]
            const values = surface.splash.array as Float32Array
            // 粗估档对已有值顶点单调；终档无条件回写当前视角结果（可升可降）。
            const atFinal = !monotoneReplies || data.end >= (finalEndById?.get(id) ?? 800)
            for (const vertex of offsets) {
              const v = data.values[i]
              if (!atFinal && values[vertex * 2 + 1] > 0 && values[vertex * 2] > v) continue
              surface.splash.setXY(vertex, v, 1)
            }
            surface.splash.needsUpdate = true
          })
          // Finish a coherent coarse view during orbit. Interrupt expensive
          // refinements at a batch boundary when the eye moves.
          if (nextCamera && !busy) send()
        }
      }
      busy = true
      worker.postMessage(work)
    } catch (error) { fail(error) }
  }

  function update(frame: Frame) {
    const { grid, damage, explosionRadius, liningFactor, penetration, camera, plane } = frame
    const clip = plane ? [...plane.normal.toArray(), plane.constant] : null
    latestClip = clip
    const key = [damage, explosionRadius, liningFactor, ...(clip ?? [])].join('/')
    const changed = previousGrid !== grid || signature !== key
    const valid = !!grid && [damage, explosionRadius, liningFactor].every(x => Number.isFinite(x) && x > 0)
    let cursor = 0
    const point = new THREE.Vector3()
    for (const s of surfaces) {
      const { src, uniforms, mesh, depth } = s
      depth.visible = mesh.visible = src.userData.armorStateHidden !== true && !src.userData.configHidden
      mesh.matrix.copy(src.matrixWorld)
      depth.matrix.copy(mesh.matrix)
      depth.matrixWorldNeedsUpdate = mesh.matrixWorldNeedsUpdate = true
      uniforms.thickness.value = src.userData.armorThickness * liningFactor
      uniforms.penetration.value = penetration
      uniforms.normalization.value = frame.normalization
      uniforms.caliber.value = frame.caliber
      uniforms.unavailable.value = !valid || failed
      uniforms.clipBarrel.value = !!clip && src.userData.armorSection === 'gunBarrel'
      if (clip) uniforms.clipEquation.value.fromArray(clip)
      if (changed) {
        s.splash.array.fill(0)
        s.splash.needsUpdate = true
        for (const local of s.points) {
          point.copy(local).applyMatrix4(mesh.matrix).toArray(world, cursor)
          cursor += 3
        }
      }
    }
    if (changed) {
      epoch++
      previousGrid = grid
      signature = key
      nextCamera = undefined
      nextInput = undefined
      submitted.setScalar(Infinity)
      if (grid && valid) {
        // Explicit allow-list: the live grid also owns non-cloneable GPU textures.
        const { ok, dims, cellSize, gridMin, cellTotal, entryTotal, triRows, cellsData, entriesData, worldTrisData } = grid
        nextInput = { grid: { ok, dims, cellSize, gridMin, cellTotal, entryTotal, triRows, cellsData, entriesData, worldTrisData },
          points: world, clip, damage, explosionRadius, liningFactor }
      }
    }
    if (!valid || failed || disposed || !pointCount) return
    eye.setFromMatrixPosition(camera.matrixWorld)
    projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    nextCamera = eye.equals(submitted) && submittedProjection.equals(projection) ? undefined : camera
    if (nextCamera && !busy) send()
  }

  function dispose() {
    disposed = true
    worker?.terminate()
    for (const { mesh, depth } of surfaces) {
      depth.material.dispose()
      mesh.material.dispose()
      mesh.geometry.dispose()
    }
    scene.clear()
  }
  return { scene, update, dispose }
}
