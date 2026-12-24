import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { buildPack, buildRicochetGrid, raycastGridAll } from '../armorCollisionPack.js'
import { HE_SAMPLE, HE_SAMPLE_DIRECTIONS, computeHeSplash, heSampleFromHits } from '../heSplash.js'
import { HE_PREDICTION_FRAG, HE_PREDICTION_VERT } from './hePredictionSurface.js'
import {
  RC_HE_DIRS, HE_PREVIEW_DIRS, HE_FIELD_COMMON, HE_FIELD_RAY_FRAG, HE_FIELD_REDUCE_FRAG,
  HE_FIELD_QUAD_VERT, heFieldDirections,
} from './heSplashField.js'
import { createHePredictionView, createHePredictionOverlay } from './hePredictionView.js'
import { createHeatmapPasses } from './heatmapPasses.js'

function plate(section, thickness, z = 0) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2))
  mesh.userData = { armorSection: section, armorThickness: thickness }
  mesh.position.z = z
  mesh.updateMatrixWorld()
  return { mesh, section, thickness, variant: null }
}
const shell = { damage: 600, explosionRadius: 3, liningFactor: 1.04, penetration: 60 }
function sampleHeSplashCpu(grid, origin, dirs) {
  const layers = []
  const tMax = shell.explosionRadius + 1e-4
  for (const dir of dirs) {
    const hits = raycastGridAll(grid, origin, dir, 1e-4, tMax, true) || []
    const chain = []
    let prev = null
    for (const h of hits) {
      if (prev && Math.abs(h.t - prev.t) < 1e-6 && h.section === prev.section) continue
      chain.push({ armor: h.thickness, primary: ['hull', 'turret', 'gun'].includes(h.section), distance: h.t, section: h.section })
      prev = h
      if (chain[chain.length - 1].primary) break
    }
    layers.push(chain)
  }
  return computeHeSplash(layers, { damage: shell.damage, explosionRadius: shell.explosionRadius, liningFactor: shell.liningFactor })
}

function makeRenderer() {
  const clearColor = new THREE.Color()
  let current = null
  const renderer = {
    autoClear: true,
    calls: [],
    clear: vi.fn(),
    setClearColor: vi.fn(),
    getRenderTarget: () => current,
    setRenderTarget: target => { current = target },
    getClearColor: out => out.copy(clearColor),
    getClearAlpha: () => 1,
    render: vi.fn(scene => { renderer.calls.push({ scene, target: current }) }),
  }
  return renderer
}

function makeRc() {
  return {
    rcGridCells: { value: { id: 7 } }, rcGridEntries: { value: { id: 8 } }, rcWorldTris: { value: { id: 9 } },
    rcGridMin: { value: new THREE.Vector3(-1, -1, -1) }, rcGridDimsF: { value: new THREE.Vector3(1, 1, 1) },
    rcCell: { value: 0.45 }, rcThickMul: { value: 1 }, rcClipEnabled: { value: false },
    rcClipPlane: { value: new THREE.Vector4() },
  }
}

function frame(overrides = {}) {
  return {
    gridOk: true, plane: null, damage: shell.damage, explosionRadius: shell.explosionRadius,
    penetration: shell.penetration, liningFactor: shell.liningFactor, normalization: 0, caliber: 100,
    cameraPos: new THREE.Vector3(2, 1, 5), originOutDir: null,
    ...overrides,
  }
}

const renderUniforms = call => call.scene.children[0].material.uniforms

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

  it('samples the full click-judgment direction sphere (unique directions after pole dedup)', () => {
    // 800 个采样方向中极点有 39 个重复；去重后方向集合覆盖全部 800 方向（误差 1e-12 内），
    // 重复方向不改变 max/min，因此场与点击判定判定同集合。
    expect(RC_HE_DIRS).toBe(761)
    expect(HE_PREVIEW_DIRS).toBe(32)
    expect(heFieldDirections).toHaveLength(RC_HE_DIRS)
    for (const dir of HE_SAMPLE_DIRECTIONS) {
      expect(heFieldDirections.some(d => d.distanceToSquared(dir) < 1e-12)).toBe(true)
    }
    const keys = new Set(heFieldDirections.map(d =>
      [d.x, d.y, d.z].map(v => Math.round(v * 1e5)).join(',')))
    expect(keys.size).toBe(RC_HE_DIRS)
  })

  it('matches the click-judgment splash damage formula on tank-like geometry', () => {
    // 点击判定：min=max(maxLower,0)、max=max(maxUpper,0)、avg=(min+max)/2；
    // 热力图值归一到 ½×标伤 = avg/(0.5*damage) = (maxLower+ + maxUpper+)/damage。
    const grid = buildRicochetGrid(buildPack([
      plate('hull', 120, 0), plate('turret', 150, -0.4), plate('gun', 60, 0.1),
      plate('spaced', 22, 0.05),
    ]))
    expect(grid.ok).toBe(true)
    const probes = [
      new THREE.Vector3(0.5, 0.5, 0), new THREE.Vector3(-0.6, -0.4, 0.02),
      new THREE.Vector3(0.3, 0.8, -0.4), new THREE.Vector3(0, -0.9, 0.04),
    ]
    const normals = [new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, -1)]
    for (const normal of normals) {
      for (const p of probes) {
        const origin = p.clone().addScaledVector(normal, HE_SAMPLE.ORIGIN_OFFSET)
        let lower = -Infinity, upper = -Infinity
        for (const dir of heFieldDirections) {
          const hits = raycastGridAll(grid, origin, dir, 1e-4, shell.explosionRadius + 1e-4, true)
          const sample = heSampleFromHits(hits, shell)
          if (!sample.valid) continue
          lower = Math.max(lower, sample.lower)
          upper = Math.max(upper, sample.upper)
        }
        // 与点击判定同口径的归一化 avg
        const clickAvg = (Math.max(lower, 0) + Math.max(upper, 0)) / 2
        const fieldValue = (Math.max(lower, 0) + Math.max(upper, 0)) / shell.damage
        expect(fieldValue).toBeCloseTo(clickAvg / (0.5 * shell.damage), 12)
        // 手写 maxLower/maxUpper 与 computeHeSplash 结果（同方向集）一致
        const splash = sampleHeSplashCpu(grid, origin, heFieldDirections)
        expect(fieldValue).toBeCloseTo(splash.avg / (0.5 * shell.damage), 9)
        // 去重后的方向集与点击判定完整 800 方向（含重复极点）结果一致
        const full = sampleHeSplashCpu(grid, origin, HE_SAMPLE_DIRECTIONS)
        expect(splash.avg).toBeCloseTo(full.avg, 9)
      }
    }
  })

  it('locks the ray/reduce shader semantics to click judgment', () => {
    // 单方向步行（名义厚度累加，无转正/CDF）与点击链一致
    expect(HE_FIELD_COMMON).not.toContain('aiNormalCdf((')
    expect(HE_FIELD_COMMON).not.toContain('acos(')
    expect(HE_FIELD_COMMON).toContain('tEnd = min(tEnd, radius);')
    expect(HE_FIELD_COMMON).toContain('if (sec <= 2) {')
    expect(HE_FIELD_COMMON).toContain('heTriHit(slot, ro, rd, tCur, hi, sec == RC_SEC_SPACED, tHit)')
    expect(HE_FIELD_COMMON).toContain('sec == RC_SEC_GUN_BARREL')
    expect(HE_FIELD_COMMON).toContain('abs(bestT - prevT)')
    expect(HE_FIELD_COMMON).toContain('int budget = RC_BUDGET;')
    expect(HE_FIELD_COMMON).toContain('RC_MAX_STEPS; s++')
    expect(HE_FIELD_COMMON).toContain('#define HE_ORIGIN_OFFSET 0.100000')
    expect(HE_FIELD_COMMON).toContain('#define HE_UPPER 1.250')
    expect(HE_FIELD_COMMON).toContain('#define HE_LOWER 0.750')
    // 单射线片元：方向表来自 DataTexture；起测方向与点击判定同口径
    // （相机点击 = 顶点→相机；弹道/分段射线 = -射线方向）
    expect(HE_FIELD_RAY_FRAG).toContain('uniform highp sampler2D heDirTex;')
    expect(HE_FIELD_RAY_FRAG).toContain("texelFetch(heDirTex, ivec2(di, 0), 0).xyz")
    expect(HE_FIELD_RAY_FRAG).toContain('heOriginFromCamera > 0.5')
    expect(HE_FIELD_RAY_FRAG).toContain('vec3 rel = heCamPos - wp;')
    expect(HE_FIELD_RAY_FRAG).toContain('od = rel / rl;')
    expect(HE_FIELD_RAY_FRAG).toContain('od = heRayOutDir;')
    expect(HE_FIELD_RAY_FRAG).toContain('vec3 origin = wp + od * HE_ORIGIN_OFFSET;')
    expect(HE_FIELD_RAY_FRAG).toContain('0.5 * damage * HE_UPPER * falloff - armor')
    expect(HE_FIELD_RAY_FRAG).toContain('0.5 * damage * HE_LOWER * falloff - armor')
    expect(HE_FIELD_RAY_FRAG).not.toContain('worldPos + normalize(worldNormal)')
    // 顶点表/矩阵表取数
    expect(HE_FIELD_RAY_FRAG).toContain('uniform highp sampler2D hePointPos;')
    expect(HE_FIELD_RAY_FRAG).toContain('uniform highp sampler2D hePointNormal;')
    expect(HE_FIELD_RAY_FRAG).toContain('uniform highp sampler2D heMatrixTex;')
    expect(HE_FIELD_RAY_FRAG).toContain('texelFetch(heMatrixTex, ivec2(0, si), 0)')
    expect(HE_FIELD_RAY_FRAG).toContain('(mm * vec4(pt.xyz, 1.0)).xyz')
    expect(HE_FIELD_RAY_FRAG).toContain('normalize(mat3(mm) * ln)')
    // 可见顶点压紧（仅 FrontSide 背面剔除；DoubleSide 由掩码全保留）
    expect(HE_FIELD_RAY_FRAG).toContain('uniform highp sampler2D heVisibleTex;')
    expect(HE_FIELD_RAY_FRAG).toContain('heUseVisibleMap > 0.5')
    expect(HE_FIELD_RAY_FRAG).toContain('texelFetch(heVisibleTex, ivec2(s % heVisibleW, s / heVisibleW), 0).r')
    // 归约：每顶点全部方向 maxUpper/maxLower 各自截零后相加归一到 damage；
    // 精确 pass 按 slot 映射写回场 RT，不可见顶点保留预览值（不覆盖）。
    expect(HE_FIELD_REDUCE_FRAG).toContain('uniform highp sampler2D heSlotTex;')
    expect(HE_FIELD_REDUCE_FRAG).toContain('heUseSlotMap > 0.5')
    expect(HE_FIELD_REDUCE_FRAG).toContain('int raw = int(texelFetch(heSlotTex, c, 0).r + 0.5);')
    expect(HE_FIELD_REDUCE_FRAG).toContain('if (raw <= 0) discard;')
    expect(HE_FIELD_REDUCE_FRAG).toContain(`for (int i = 0; i < ${RC_HE_DIRS}; i++)`)
    expect(HE_FIELD_REDUCE_FRAG).toContain('if (i >= heDirCount) break;')
    expect(HE_FIELD_REDUCE_FRAG).toContain('(max(maxL, 0.0) + max(maxU, 0.0)) / max(damage, 1e-3)')
    expect(HE_FIELD_REDUCE_FRAG).toContain('valid > 0.5 ? value : 0.0')
    // 颜色 pass 顶点按 aFieldUv 采样场 RT；片元只按 vSplash 插值值着色
    expect(HE_PREDICTION_VERT).toContain('attribute vec2 aFieldUv;')
    expect(HE_PREDICTION_VERT).toContain('uniform highp sampler2D heFieldTex;')
    expect(HE_PREDICTION_VERT).toContain('texture2D(heFieldTex, aFieldUv).rg')
    expect(HE_PREDICTION_FRAG).toContain('else if (vSplash.y > 0.)')
    expect(HE_PREDICTION_FRAG).toContain('splashRamp(vSplash.x / vSplash.y)')
    expect(HE_PREDICTION_FRAG).not.toContain('heFieldBuffer')
    expect(HE_PREDICTION_FRAG).not.toContain('heFieldRect')
    expect(HE_FIELD_QUAD_VERT).toContain('gl_Position = vec4(position.xy, 0.0, 1.0);')
  })

  it('previews all vertices, then refines visible vertices in chunks; refreshes on pose/camera/clip changes', () => {
    vi.stubGlobal('window', { matchMedia: undefined })
    const renderer = makeRenderer()
    const rc = makeRc()
    const hull = plate('hull', 110)
    hull.mesh.position.set(0.5, -0.25, 0.2)
    hull.mesh.updateMatrixWorld()
    let clock = 0
    const view = createHePredictionView([hull.mesh], false, renderer, rc, () => clock)
    const camPos = new THREE.Vector3(2, 1, 5)
    const f = frame({ cameraPos: camPos })

    // 首次 update：立即预览（前 HE_PREVIEW_DIRS 个远点序方向，全顶点）
    view.update(f)
    expect(renderer.render).toHaveBeenCalledTimes(2)
    const [rayCall, reduceCall] = renderer.calls
    const previewTarget = rayCall.target
    const fieldTarget = reduceCall.target
    expect(previewTarget.isWebGLRenderTarget).toBe(true)
    expect(previewTarget.height).toBe(HE_PREVIEW_DIRS)
    expect(previewTarget.texture.type).toBe(THREE.HalfFloatType)
    expect(previewTarget.texture.minFilter).toBe(THREE.NearestFilter)
    expect(previewTarget.texture.magFilter).toBe(THREE.NearestFilter)
    expect(previewTarget.depthBuffer).toBe(false)
    expect(fieldTarget.isWebGLRenderTarget).toBe(true)
    expect(fieldTarget.width).toBe(256)
    expect(fieldTarget.texture.type).toBe(THREE.HalfFloatType)
    expect(fieldTarget.depthBuffer).toBe(false)
    // 单射线材质：全局顶点/法线/矩阵/方向 DataTexture + 起测方向 + 预览方向数
    const ru = renderUniforms(rayCall)
    expect(ru.rcGridCells).toBe(rc.rcGridCells)
    expect(ru.hePointPos.value.isDataTexture).toBe(true)
    expect(ru.hePointPos.value.image.width).toBe(256)
    expect(ru.hePointNormal.value.isDataTexture).toBe(true)
    expect(ru.heMatrixTex.value.image.height).toBe(1)
    expect(ru.heDirTex.value.image.width).toBe(RC_HE_DIRS)
    expect(ru.heDirTex.value.image.height).toBe(1)
    expect(ru.heDirCount.value).toBe(HE_PREVIEW_DIRS)
    expect(ru.heUseVisibleMap.value).toBe(0)
    expect(ru.heOriginFromCamera.value).toBe(1)
    expect(ru.heCamPos.value.toArray()).toEqual(camPos.toArray())
    expect(ru.heVisibleTex.value.isDataTexture).toBe(true)
    expect(ru.damage.value).toBeCloseTo(shell.damage)
    expect(ru.explosionRadius.value).toBeCloseTo(shell.explosionRadius)
    const pointCount = ru.hePointCount.value
    expect(previewTarget.width).toBe(Math.min(4096, pointCount))
    // 归约材质：预览读全顶点映射
    const mu = renderUniforms(reduceCall)
    expect(mu.heUseSlotMap.value).toBe(0)
    expect(mu.heDirCount.value).toBe(HE_PREVIEW_DIRS)
    expect(mu.heRayTex.value).toBe(previewTarget.texture)
    expect(mu.heSlotTex.value.isDataTexture).toBe(true)
    expect(mu.damage.value).toBeCloseTo(shell.damage)
    // 颜色 pass 采样同一场 RT；细分几何归预测面所有
    const mesh = view.scene.children.find(child => child.material.depthFunc === THREE.EqualDepth)
    const depth = view.scene.children.find(child => child.material.colorWrite === false)
    expect(mesh.material.uniforms.heFieldTex.value).toBe(fieldTarget.texture)
    expect(mesh.geometry).not.toBe(hull.mesh.geometry)
    const posCount = mesh.geometry.getAttribute('position').count
    expect(mesh.geometry.getAttribute('aFieldUv').count).toBe(posCount)
    expect(depth.matrix.elements).toEqual(mesh.matrix.elements)
    for (let i = 0; i < 16; i++) expect(mesh.matrix.elements[i]).toBeCloseTo(hull.mesh.matrixWorld.elements[i], 6)

    // 预览帧不立刻做精确块；下一帧稳定后：可见顶点掩码 + 完整方向集分块
    clock = 10
    view.update(f)
    expect(renderer.render).toHaveBeenCalledTimes(4)
    const [exactRay, exactReduce] = renderer.calls.slice(2)
    expect(exactRay.target.isWebGLRenderTarget).toBe(true)
    expect(exactRay.target.width).toBe(Math.min(1024, pointCount))
    expect(exactRay.target.height).toBe(RC_HE_DIRS)
    expect(exactRay.target.texture.type).toBe(THREE.HalfFloatType)
    const eru = renderUniforms(exactRay)
    expect(eru.heDirCount.value).toBe(RC_HE_DIRS)
    expect(eru.heUseVisibleMap.value).toBe(1)
    const visibleCount = eru.heVisibleCount.value
    expect(visibleCount).toBeGreaterThan(0)
    expect(visibleCount).toBeLessThanOrEqual(eru.hePointCount.value)
    // 可见列表纹理前 visibleCount 项都是有效全局顶点索引
    const visData = eru.heVisibleTex.value.image.data
    for (let s = 0; s < Math.min(8, visibleCount); s++) {
      expect(visData[s * 4]).toBeGreaterThanOrEqual(0)
      expect(visData[s * 4]).toBeLessThan(pointCount)
    }
    const emu = renderUniforms(exactReduce)
    expect(emu.heUseSlotMap.value).toBe(1)
    expect(emu.heDirCount.value).toBe(RC_HE_DIRS)
    expect(emu.heRayTex.value).toBe(exactRay.target.texture)
    expect(emu.heChunkStart.value).toBe(0)
    expect(emu.heChunkSize.value).toBe(Math.min(1024, visibleCount))
    // 小平面可见顶点 < 1024 → 一次精确块即完成，不再重算
    clock = 100
    view.update(f)
    expect(renderer.render).toHaveBeenCalledTimes(4)

    // 相机位置变化（相机点击起测方向 = 顶点→相机）→ 节流窗口外立刻流式预览
    const cam2 = new THREE.Vector3(3, 1, 5)
    const f2 = frame({ cameraPos: cam2 })
    clock = 300
    view.update(f2)
    expect(renderer.render).toHaveBeenCalledTimes(6)
    expect(renderer.calls[4].target.height).toBe(HE_PREVIEW_DIRS)
    expect(renderUniforms(renderer.calls[4]).heCamPos.value.toArray()).toEqual(cam2.toArray())
    clock = 310
    view.update(f2)
    expect(renderer.render).toHaveBeenCalledTimes(6)
    clock = 380
    view.update(f2)
    expect(renderer.render).toHaveBeenCalledTimes(8)
    expect(renderUniforms(renderer.calls[6]).heDirCount.value).toBe(RC_HE_DIRS)

    // 快速连续位姿变化（节流窗口内）不立刻重算；稳定 80ms 后补预览再精确
    hull.mesh.position.set(1, 0, 0)
    hull.mesh.updateMatrixWorld()
    clock = 400
    view.update(f2)
    expect(renderer.render).toHaveBeenCalledTimes(8)
    hull.mesh.position.set(1.2, 0, 0)
    hull.mesh.updateMatrixWorld()
    clock = 410
    view.update(f2)
    expect(renderer.render).toHaveBeenCalledTimes(8)
    clock = 490
    view.update(f2)
    expect(renderer.render).toHaveBeenCalledTimes(10)
    expect(renderer.calls[8].target.height).toBe(HE_PREVIEW_DIRS)
    clock = 500
    view.update(f2)
    expect(renderer.render).toHaveBeenCalledTimes(12)
    expect(renderUniforms(renderer.calls[10]).heUseVisibleMap.value).toBe(1)

    // gun_mask 裁切面变化 → 同步 rcUniforms 并在稳定后重算
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -0.5)
    const f3 = frame({ cameraPos: cam2, plane })
    clock = 600
    view.update(f3)
    expect(rc.rcClipEnabled.value).toBe(true)
    expect(rc.rcClipPlane.value.toArray()).toEqual([0, 0, 1, -0.5])
    expect(mesh.material.uniforms.clipBarrel.value).toBe(false)
    expect(renderer.render).toHaveBeenCalledTimes(12)
    clock = 680
    view.update(f3)
    expect(renderer.render).toHaveBeenCalledTimes(14)
    expect(renderer.calls[12].target.height).toBe(HE_PREVIEW_DIRS)
    clock = 690
    view.update(f3)
    expect(renderer.render).toHaveBeenCalledTimes(16)

    // 弹道/分段射线口径：起测方向用 -射线方向（heOriginFromCamera=0）
    const f4 = frame({ cameraPos: cam2, originOutDir: new THREE.Vector3(0, 0, -1) })
    clock = 800
    view.update(f4)
    expect(renderer.render).toHaveBeenCalledTimes(16)
    clock = 880
    view.update(f4)
    expect(renderer.render).toHaveBeenCalledTimes(18)
    const rayU = renderUniforms(renderer.calls[16])
    expect(rayU.heOriginFromCamera.value).toBe(0)
    expect(rayU.heRayOutDir.value.toArray()).toEqual([0, 0, -1])

    // 可见性逐帧同步（armorStateHidden 通道）
    hull.mesh.userData.armorStateHidden = true
    view.update(f4)
    expect(mesh.visible).toBe(false)
    expect(depth.visible).toBe(false)
    expect(mesh.userData._src).toBe(hull.mesh)
    view.dispose()
  })

  it('skips exact refinement for back-facing FrontSide elements and keeps double-sided ones', () => {
    vi.stubGlobal('window', { matchMedia: undefined })
    const renderer = makeRenderer()
    const rc = makeRc()
    const back = plate('hull', 100)
    back.mesh.rotation.y = Math.PI // 正面背对相机（相机在 +z）
    back.mesh.updateMatrixWorld()
    let clock = 0
    const viewFront = createHePredictionView([back.mesh], false, renderer, rc, () => clock)
    viewFront.update(frame({ cameraPos: new THREE.Vector3(0, 0, 5) }))
    expect(renderer.render).toHaveBeenCalledTimes(2)
    clock = 200
    viewFront.update(frame({ cameraPos: new THREE.Vector3(0, 0, 5) }))
    // 背面：预览已覆盖；精确 pass 无可见顶点可算（不渲染精确块）
    expect(renderer.render).toHaveBeenCalledTimes(2)
    viewFront.dispose()

    // spaced = DoubleSide → 全部顶点保留进精确块
    const spaced = plate('spaced', 30)
    spaced.mesh.rotation.y = Math.PI
    spaced.mesh.updateMatrixWorld()
    const renderer2 = makeRenderer()
    let clock2 = 0
    const viewDouble = createHePredictionView([spaced.mesh], false, renderer2, rc, () => clock2)
    viewDouble.update(frame({ cameraPos: new THREE.Vector3(0, 0, 5) }))
    expect(renderer2.render).toHaveBeenCalledTimes(2)
    clock2 = 200
    viewDouble.update(frame({ cameraPos: new THREE.Vector3(0, 0, 5) }))
    expect(renderer2.render).toHaveBeenCalledTimes(4)
    const exactU = renderUniforms(renderer2.calls[2])
    expect(exactU.heUseVisibleMap.value).toBe(1)
    expect(exactU.heVisibleCount.value).toBe(exactU.hePointCount.value)
    viewDouble.dispose()
  })

  it('wires overlay fields, gun_mask clip uniforms and missing-grid unavailable state', () => {
    vi.stubGlobal('window', { matchMedia: undefined })
    vi.stubGlobal('document', { getElementById: () => null })
    const makeOverlay = (renderer, rc, opts = {}) => {
      const hull = plate('hull', 110)
      hull.mesh.position.set(0.5, -0.25, 0.2)
      hull.mesh.updateMatrixWorld()
      let clipPlane = null
      const overlay = createHePredictionOverlay({
        getSelectedShell: () => ({ type: 'he', damage: shell.damage, explosion_radius: shell.explosionRadius, penetration: shell.penetration }),
        getPenetrationMode: () => true, hasPrimary: () => true,
        getRenderer: () => renderer, getCamera: () => ({ position: new THREE.Vector3(0, 0, 5) }),
        heatMeshes: () => ({ primary: [hull.mesh], spaced: [], external: [] }),
        getGrid: opts.getGrid ?? (() => ({ ok: true })), prepareClipPlane: () => clipPlane,
        resolveCaliberFor: () => 100, rcUniforms: rc,
        equipmentCoeffs: () => ({ thickMul: shell.liningFactor, penMul: 1 }),
        equalizerDamageMul: () => 1,
        getFieldOriginDir: opts.getFieldOriginDir,
      })
      return { overlay, hull, setClipPlane: v => { clipPlane = v } }
    }
    const renderer = makeRenderer()
    const rc = makeRc()
    const { overlay, hull } = makeOverlay(renderer, rc)
    const scene = overlay.preparePredictionScene()
    expect(scene).toBeTruthy()
    expect(renderer.render).toHaveBeenCalledTimes(2)
    const mesh = scene.children.find(child => child.material.depthFunc === THREE.EqualDepth)
    const depth = scene.children.find(child => child.material.colorWrite === false)
    expect(mesh).toBeTruthy()
    expect(depth).toBeTruthy()
    const u = mesh.material.uniforms
    expect(u.thickness.value).toBeCloseTo(110 * shell.liningFactor)
    expect(u.penetration.value).toBeCloseTo(60)
    expect(u.unavailable.value).toBe(false)
    expect(u.clipBarrel.value).toBe(false)
    expect(mesh.material.vertexShader).toBe(HE_PREDICTION_VERT)
    expect(mesh.material.fragmentShader).toBe(HE_PREDICTION_FRAG)
    expect(mesh.geometry.getAttribute('aFieldUv').count).toBe(mesh.geometry.getAttribute('position').count)
    overlay.releasePrediction()

    // 弹道射线方向 getter 透传为 originOutDir
    const renderer2 = makeRenderer()
    const shotDir = new THREE.Vector3(0, 0, -1)
    const o2 = makeOverlay(renderer2, makeRc(), { getFieldOriginDir: () => shotDir })
    o2.overlay.preparePredictionScene()
    expect(renderUniforms(renderer2.calls[0]).heOriginFromCamera.value).toBe(0)
    expect(renderUniforms(renderer2.calls[0]).heRayOutDir.value.toArray()).toEqual(shotDir.toArray())
    o2.overlay.releasePrediction()

    // 网格缺失 → unavailable=true（顶点采样跳过、片元走灰斜纹）且不渲染场 pass
    const renderer3 = makeRenderer()
    const o3 = makeOverlay(renderer3, {}, { getGrid: () => null })
    const missing = o3.overlay.preparePredictionScene()
    const m3 = missing.children.find(child => child.material.depthFunc === THREE.EqualDepth)
    expect(m3.material.uniforms.unavailable.value).toBe(true)
    expect(renderer3.render).not.toHaveBeenCalled()
    expect(HE_PREDICTION_VERT).toContain('unavailable ? vec2(0.0) : texture2D(heFieldTex, aFieldUv).rg')
    o3.overlay.releasePrediction()
  })
})
