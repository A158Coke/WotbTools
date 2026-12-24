import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { buildPack, buildRicochetGrid } from '../armorCollisionPack.js'
import { HE_SAMPLE_DIRECTIONS, sampleHeSplash } from '../heSplash.js'
import { createPrediction, predictionDirections } from './hePrediction.js'
import { HE_PREDICTION_FRAG, makeSurface } from './hePredictionSurface.js'
import { createHePredictionOverlay, createHePredictionView } from './hePredictionView.js'
import { visiblePoints } from './heVisiblePoints.js'
import { createHeatmapPasses } from './heatmapPasses.js'

function plate(section, thickness, z = 0) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2))
  mesh.userData = { armorSection: section, armorThickness: thickness }
  mesh.position.z = z
  mesh.updateMatrixWorld()
  return { mesh, section, thickness, variant: null }
}
const shell = { damage: 600, explosionRadius: 3, liningFactor: 1.04 }
afterEach(() => vi.unstubAllGlobals())

describe('HE first-contact field', () => {
  it('keeps the high-contrast splash stops and both legend gradients in sync', () => {
    const stops = ['#200600', '#902a00', '#f86e00', '#ffb334', '#fff1b8']
    const css = readFileSync(new URL('../../styles/tokens/color.css', import.meta.url), 'utf8')
    expect(css).toContain(`--armor-he-damage: linear-gradient(to right, ${stops.join(', ')});`)
    expect(css).toContain(`--armor-he-chance: linear-gradient(to right, ${stops[2]}, #ffffff);`)
    const ramp = HE_PREDICTION_FRAG.split('vec3 splashRamp(float s) {')[1].split('float t =')[0]
    const colors = [...ramp.matchAll(/vec3\(([^)]+)\)/g)].map(([, rgb]) =>
      '#' + rgb.split(',').map(channel => Number(channel).toString(16).padStart(2, '0')).join(''))
    expect(colors).toEqual(stops)
  })

  it.each([true, false])('retains the original black clear for model and thickness after heatmap (prediction=%s)', predicting => {
    const color = new THREE.Color(0xeef3f8)
    const clears = []
    let alpha = 1
    const renderer = {
      getClearColor: out => out.copy(color),
      getClearAlpha: () => alpha,
      setClearColor(c, a) { color.set(c); alpha = a },
      setRenderTarget: vi.fn(),
      render: vi.fn(() => expect([color.getHex(), alpha]).toEqual([0, 0])),
      clear: () => clears.push([color.getHex(), alpha]),
    }
    const { prepareHeatmapFrame } = createHeatmapPasses({
      getRenderer: () => renderer, getCamera: () => ({}), getSelectedShell: () => null,
      getPrimaryArmorScene: () => null, getSpacedArmorScene: () => ({}), getSpacedStateScene: () => ({}),
      ensureSpacedSecondTargets: () => null,
      syncPenetrationRT: () => ({}), ensureSpacedStateRT: () => ({}), syncCloneMatrices: vi.fn(),
      computeGunClipPlane: vi.fn(), getGunClipPlane: () => null, spacedRTFloatCapable: () => true,
      rcUniforms: { rcClipEnabled: { value: false } },
    })
    prepareHeatmapFrame(predicting)
    expect(renderer.render).toHaveBeenCalledTimes(predicting ? 0 : 2)
    expect(renderer.setRenderTarget).toHaveBeenLastCalledWith(null)
    expect(clears).toEqual([[0, 0]])
    // Model and thickness use autoClear with the state left by the previous frame.
    expect([color.getHex(), alpha]).toEqual([0, 0])
    prepareHeatmapFrame(!predicting)
    expect(clears).toEqual([[0, 0], [0, 0]])
    expect([color.getHex(), alpha]).toEqual([0, 0])
  })

  it('schedules the first visible face, respects two-sided plates and clips the barrel', () => {
    const points = new Float32Array([-.5,-.5,0, .5,-.5,0, 0,.5,0, -.5,-.5,-.3, .5,-.5,-.3, 0,.5,-.3])
    const triangles = new Uint32Array([0,1,2, 3,5,4])
    const schedule = (flag, plane = null) => [...visiblePoints(points, triangles,
      new Uint8Array([0,flag]), new THREE.Matrix4(), plane, 32)].sort()
    expect(schedule(0)).toEqual([0,1,2])
    expect(schedule(1)).toEqual([3,4,5])
    expect(schedule(3, [0,0,1,.1])).toEqual([0,1,2])
    const deferred = []
    visiblePoints(points, triangles, new Uint8Array([0,1]), new THREE.Matrix4(), null, 32, deferred)
    expect(deferred).toEqual([0,1,2])
  })

  it('progressively visits the exact fixed directions and converges to click avg, including clipping', () => {
    expect(new Set(predictionDirections)).toEqual(new Set(HE_SAMPLE_DIRECTIONS))
    const pack = buildPack([plate('gunBarrel', 35, .1), plate('spaced', 22), plate('hull', 105, -.2)])
    const grid = buildRicochetGrid(pack)
    expect(grid.ok).toBe(true)
    const points = new Float32Array([0, 0, .1, -.65, .3, .1, 10, 10, 0])
    const eye = new THREE.Vector3(-2, .2, 5)
    for (const clip of [null, [1,0,0,0]]) {
      const refine = createPrediction({ grid, points, clip, ...shell }, eye.toArray())
      for (let i = 0; i < points.length / 3; i++) {
        const point = new THREE.Vector3().fromArray(points, i * 3)
        const click = sampleHeSplash(pack, point, { ...shell, grid, originDir: eye.clone().sub(point),
          clipPlane: clip && new THREE.Plane(new THREE.Vector3(1,0,0),0) })
        const preview = refine(i, 32)
        const medium = refine(i, 200)
        const full = refine(i, 800)
        expect(preview).toBeLessThanOrEqual(medium)
        expect(medium).toBeLessThanOrEqual(full)
        expect(full * shell.damage / 2).toBeCloseTo(click.avg, 7)
        if (i === 2) expect(full).toBe(0)
        else expect(full).toBeGreaterThan(0)
      }
    }
  })

  it('walks deferred fallback points up the same refinement ladder as visible points', async () => {
    // 薄面/被遮挡点此前停在 12 方向粗值且相机不动就不再刷新：车体背板等位置
    // 实测 v12=0 vs v200=0.58 满刻度，加载后是深棕、轻转相机才跳成正确橙色。
    const posted = []
    class FakePort {
      constructor() { this.onmessage = null }
      postMessage(m) { queueMicrotask(() => this.onmessage?.({ data: m })) }
    }
    vi.stubGlobal('self', { postMessage: m => posted.push(m), onmessage: null })
    vi.stubGlobal('MessageChannel', class {
      constructor() {
        this.port1 = new FakePort()
        this.port2 = new FakePort()
        this.port2.postMessage = m => queueMicrotask(() => this.port1.onmessage?.({ data: m }))
      }
    })
    const worker = await import('./hePrediction.worker.js')
    void worker
    const pack = buildPack([
      plate('gunBarrel', 35, .1), plate('spaced', 22), plate('hull', 105, -.2),
      (() => {
        const box = new THREE.Mesh(new THREE.BoxGeometry(3.2, 1, 6))
        box.position.set(0, .9, 0)
        box.updateMatrixWorld()
        return { mesh: box, section: 'turret', thickness: 150, variant: null }
      })(),
    ])
    const grid = buildRicochetGrid(pack)
    expect(grid.ok).toBe(true)
    const input = {
      grid, clip: null, damage: 600, explosionRadius: 3, liningFactor: 1.04,
      points: new Float32Array([0, 2.26, -.6, 0, 1.2, -3.1]),
    }
    // id 0 = 首触命中点（order）；id 1 = 薄面 fallback 点（deferred）
    const work = { epoch: 1, input, eye: [-5, 3, 6], order: Uint32Array.from([0]),
      deferred: Uint32Array.from([1]), mobile: false }
    self.onmessage({ data: work })
    for (let i = 0; i < 200 && !posted.some(m => m.done); i++) {
      await new Promise(resolve => setTimeout(resolve, 1))
    }
    const done = posted.find(m => m.done)
    expect(done, 'worker ladder must finish').toBeTruthy()
    expect(done.epoch).toBe(1)
    const endsFor = id => posted.filter(m => m.ids.includes(id)).map(m => m.end)
    expect(Math.max(...endsFor(0))).toBe(800)
    // 回归锁：fallback 点必须精化到 ≥200 方向；旧实现只给 12 方向粗值。
    expect(Math.max(...endsFor(1))).toBeGreaterThanOrEqual(200)
  })

  it('keeps old display in coarse stages but converges to the current view at final ends', () => {
    const queue = []
    let worker
    vi.stubGlobal('Worker', class {
      constructor() { worker = this }
      postMessage(m) { queue.push(structuredClone(m)) }
      terminate = vi.fn()
    })
    const p = plate('hull', 110)
    const view = createHePredictionView([p.mesh], true)
    const camera = new THREE.PerspectiveCamera()
    camera.position.z = 5
    camera.updateMatrixWorld()
    const frame = { camera, ...shell, plane: null, grid: null, penetration: 60, caliber: 100, normalization: 0 }
    const attr = view.scene.children[0].geometry.getAttribute('heSample')
    frame.grid = buildRicochetGrid(buildPack([p]))
    frame.grid.textures = { nonCloneable: () => {} }
    view.update(frame)
    const first = queue[queue.length - 1]
    expect(first.input).not.toBeUndefined()
    const reply = (epoch, ids, value, end) => worker.onmessage({ data: { epoch, ids, values: ids.map(() => value), end, done: true } })
    // 旧视角终值（order 点终档 800）
    reply(first.epoch, [0], .8, 800)
    expect(attr.getX(0)).toBeCloseTo(.8)
    camera.position.x = 2
    camera.updateMatrixWorld()
    view.update(frame)
    const camSend = queue[queue.length - 1]
    expect(camSend.input).toBeUndefined()
    const orderIds = Array.from(camSend.order)
    const deferredIds = Array.from(camSend.deferred)
    const idOf = (clazz, n) => (clazz === 'order' ? orderIds : deferredIds)[n]
    // 评审场景：新视角粗估 0.1 不得覆盖旧终值 0.8
    reply(camSend.epoch, [0], .1, 12)
    expect(attr.getX(0)).toBeCloseTo(.8)
    // 新视角中档（200 < order 终档 800）同样保留旧显示
    reply(camSend.epoch, [0], .3, 200)
    expect(attr.getX(0)).toBeCloseTo(.8)
    // 新视角终档（800）即使更低也必须回写——收敛到当前视角，不累积历史最大值
    reply(camSend.epoch, [0], .4, 800)
    expect(attr.getX(0)).toBeCloseTo(.4)
    // 新视角终档更高时照常上移
    camera.position.y = 1
    camera.updateMatrixWorld()
    view.update(frame)
    const camSend2 = queue[queue.length - 1]
    reply(camSend2.epoch, [0], .6, 800)
    expect(attr.getX(0)).toBeCloseTo(.6)
    // deferred 点类：粗估档（12）跳过已值顶点、终档（200）双向回写
    const deferredId = deferredIds[0]
    if (deferredId !== undefined) {
      reply(camSend2.epoch, [deferredId], .2, 12)
      let sawCoarse = false
      const arr = attr.array
      for (let i = 0; i < arr.length; i += 2) if (Math.abs(arr[i] - .2) < 1e-6 && arr[i + 1] === 1) sawCoarse = true
      expect(sawCoarse).toBe(false)
      reply(camSend2.epoch, [deferredId], .15, 200)
      let sawFinal = false
      for (let i = 0; i < arr.length; i += 2) if (Math.abs(arr[i] - .15) < 1e-6 && arr[i + 1] === 1) sawFinal = true
      expect(sawFinal).toBe(true)
    }
    // 未采样顶点（y=0）接受首个负值估计（深棕），不落回透明
    reply(camSend2.epoch, [idOf('order', orderIds.length - 1)], -.2, 12)
    let found = false
    const arr2 = attr.array
    for (let i = 0; i < arr2.length; i += 2) if (Math.abs(arr2[i] + .2) < 1e-6 && arr2[i + 1] === 1) found = true
    expect(found).toBe(true)
    view.dispose()
  })

  it('keeps face boundaries, subdivides large plates and draws unbacked modules with depth', () => {
    for (const section of ['hull','spaced','gunBarrel','chassis']) {
      const { mesh } = plate(section, 80)
      const surface = makeSurface(mesh, .4)
      expect(surface.uniforms.primaryPlate.value).toBe(section === 'hull')
      expect(surface.depth.geometry).toBe(surface.mesh.geometry)
      expect(surface.depth.material.colorWrite).toBe(false)
      expect(surface.depth.material.depthWrite).toBe(true)
      expect(surface.depth.material.transparent).toBe(false)
      expect(surface.depth.material.side).toBe(surface.mesh.material.side)
      expect(surface.depth.material.uniforms.clipEquation).toBe(surface.uniforms.clipEquation)
      expect(surface.depth.material.uniforms.clipBarrel).toBe(surface.uniforms.clipBarrel)
      expect(surface.mesh.material.transparent).toBe(true)
      expect(surface.mesh.material.premultipliedAlpha).toBe(true)
      expect(surface.mesh.material.blending).toBe(THREE.NormalBlending)
      expect(surface.mesh.material.depthWrite).toBe(false)
      expect(surface.mesh.material.depthFunc).toBe(THREE.EqualDepth)
      expect(surface.mesh.material.forceSinglePass).toBe(true)
      expect(surface.mesh.material.side).toBe(section === 'spaced' ? THREE.DoubleSide : THREE.FrontSide)
      expect(surface.points.some(p => p.lengthSq() === 0)).toBe(true)
      expect(surface.mesh.geometry.getAttribute('normal').getZ(0)).toBeCloseTo(1)
      expect(mesh.geometry.getAttribute('heSample')).toBeUndefined()
    }
    expect(HE_PREDICTION_FRAG).toContain('effective <= .95 * penetration')
    expect(HE_PREDICTION_FRAG).toContain('effective < 1.05 * penetration')
    expect(HE_PREDICTION_FRAG).toContain('aiNormalCdf')
    expect(HE_PREDICTION_FRAG).toContain('vec4 splash = vec4(0.);')
    expect(HE_PREDICTION_FRAG).toContain('if (vSplash.y > 0.)')
    expect(HE_PREDICTION_FRAG).toContain('vec4(splashRamp(vSplash.x / vSplash.y), 1.) * 0.5')
    expect(HE_PREDICTION_FRAG).toContain('gl_FragColor = mix(splash, vec4(0.95), p);')
    expect(HE_PREDICTION_FRAG).not.toContain('181.,201.,222.')
    expect(HE_PREDICTION_FRAG).not.toContain('heCenter')
  })

  it('resamples the same impact with the shooter Equalizer multiplier and rejects stale damage', () => {
    const queue = []
    let worker
    vi.stubGlobal('window', {})
    vi.stubGlobal('document', { getElementById: () => null })
    vi.stubGlobal('Worker', class {
      constructor() { worker = this }
      postMessage(m) { queue.push(structuredClone(m)) }
      terminate() {}
    })
    const hull = plate('hull', 105)
    const pack = buildPack([hull])
    const grid = buildRicochetGrid(pack)
    const camera = new THREE.PerspectiveCamera()
    camera.position.z = 5
    camera.updateMatrixWorld()
    let multiplier = 1
    const overlay = createHePredictionOverlay({
      getSelectedShell: () => ({ type: 'he', damage: shell.damage, explosion_radius: shell.explosionRadius }),
      getPenetrationMode: () => true, hasPrimary: () => true, getCamera: () => camera,
      heatMeshes: () => ({ primary: [hull.mesh], spaced: [], external: [] }),
      getGrid: () => grid, prepareClipPlane: () => null, resolveCaliberFor: () => 100,
      equipmentCoeffs: () => ({ thickMul: shell.liningFactor, penMul: 1 }),
      equalizerDamageMul: () => multiplier,
    })
    const attr = overlay.preparePredictionScene().children[0].geometry.getAttribute('heSample')
    const reply = (epoch, value) => worker.onmessage({ data: { epoch, ids: [0], values: [value], done: true } })
    expect(queue[0].input.damage).toBe(shell.damage)
    multiplier = 1.25
    overlay.preparePredictionScene()
    reply(queue[0].epoch, .9)
    expect(attr.getY(0)).toBe(0)
    const { input, eye, epoch } = queue[1]
    const damage = shell.damage * multiplier
    expect(input.damage).toBe(damage)
    const point = new THREE.Vector3().fromArray(input.points)
    const click = sampleHeSplash(pack, point, { ...shell, damage, grid, originDir: camera.position.clone().sub(point) })
    const full = createPrediction(input, eye)(0, 800)
    expect(click.avg).toBeGreaterThan(0)
    expect(full * damage / 2).toBeCloseTo(click.avg, 7)
    reply(epoch, full)
    expect(attr.getX(0)).toBeCloseTo(full)
    expect(attr.getY(0)).toBe(1)
    overlay.releasePrediction()
  })

  it('invalidates on pose/gear changes, refuses stale writes and fills current results including zero', () => {
    const queue = []
    let worker
    vi.stubGlobal('Worker', class {
      constructor() { worker = this }
      postMessage(m) { queue.push(structuredClone(m)) }
      terminate = vi.fn()
    })
    const p = plate('hull', 110)
    const view = createHePredictionView([p.mesh], true)
    const camera = new THREE.PerspectiveCamera()
    camera.position.z = 5
    camera.updateMatrixWorld()
    const frame = { camera, ...shell, plane: null, grid: null, penetration: 60, caliber: 100, normalization: 0 }
    const surface = view.scene.children[0]
    const depth = view.scene.children[1]
    const disposeDepth = vi.spyOn(depth.material, 'dispose')
    const attr = surface.geometry.getAttribute('heSample')
    const reply = (epoch, value) => worker.onmessage({ data: { epoch, ids: [0], values: [value], end: 800, done: true } })
    view.update(frame)
    expect(surface.material.uniforms.unavailable.value).toBe(true)
    expect(queue).toHaveLength(0)
    frame.grid = buildRicochetGrid(buildPack([p]))
    frame.grid.textures = { nonCloneable: () => {} }
    view.update(frame)
    expect(surface.material.uniforms.unavailable.value).toBe(false)
    expect(queue).toHaveLength(1)
    frame.liningFactor = 1
    view.update(frame)
    reply(queue[0].epoch, .9)
    expect(attr.getY(0)).toBe(0)
    expect(queue[1].input.liningFactor).toBe(1)
    reply(queue[1].epoch, 0)
    expect(attr.getY(0)).toBe(1)
    expect(attr.getX(0)).toBe(0)
    frame.penetration = 90
    view.update(frame)
    expect(queue).toHaveLength(2)
    camera.position.x = 2
    camera.updateMatrixWorld()
    view.update(frame)
    expect(queue[2].input).toBeUndefined()
    const oldView = queue[2].epoch
    camera.position.y = 1
    camera.updateMatrixWorld()
    view.update(frame)
    worker.onmessage({ data: { epoch: oldView, ids: [0], values: [.2], initial: true, previewDone: true } })
    expect(queue[3].eye).toEqual([2,1,5])
    reply(oldView, .7)
    expect(attr.getX(0)).toBeCloseTo(.2)
    p.mesh.position.z = .2
    p.mesh.updateMatrixWorld()
    frame.grid = buildRicochetGrid(buildPack([p]))
    view.update(frame)
    expect(depth.matrix.equals(p.mesh.matrixWorld)).toBe(true)
    expect(depth.matrix.equals(surface.matrix)).toBe(true)
    reply(queue[3].epoch, .8)
    expect(attr.getY(0)).toBe(0)
    reply(queue[4].epoch, .5)
    expect(attr.getX(0)).toBe(.5)
    view.dispose()
    expect(disposeDepth).toHaveBeenCalledOnce()
    reply(queue[4].epoch, .2)
    expect(attr.getX(0)).toBe(.5)
    expect(worker.terminate).toHaveBeenCalledOnce()
  })
})
