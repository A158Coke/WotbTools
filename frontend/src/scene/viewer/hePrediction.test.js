import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { RC, buildPack, buildRicochetGrid, raycastGridAll } from '../armorCollisionPack.js'
import { HE_SAMPLE, HE_SAMPLE_DIRECTIONS, computeHeSplash, heLayersFromHits, heSampleFromHits } from '../heSplash.js'
import { HE_PREDICTION_FRAG, HE_PREDICTION_VERT } from './hePredictionSurface.js'
import {
  RC_HE_DIRS, HE_PREVIEW_DIRS, HE_FIELD_COMMON, HE_FIELD_RAY_FRAG, HE_FIELD_REDUCE_FRAG,
  HE_FIELD_QUAD_VERT, heFieldDirections,
} from './heSplashField.js'
import { createHePredictionView } from './hePredictionView.js'
import { createHePredictionOverlay } from './hePredictionOverlay.js'
import { createHeatmapPasses } from './heatmapPasses.js'

function plate(section, thickness, z = 0, facingNegZ = false) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2))
  mesh.userData = { armorSection: section, armorThickness: thickness }
  mesh.position.z = z
  if (facingNegZ) mesh.rotation.y = Math.PI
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
    extensions: { has: () => true },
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
    expect(HE_FIELD_COMMON).toContain('tEnd = min(tEnd, radius + RC_ADV_EPS);')
    // 网格入口/区间边界：全局严格跳过 t <= RC_TSKIP；cell 区间严格下界、包含上界
    expect(HE_FIELD_COMMON).toContain('if (t <= RC_TSKIP || t <= tLo || t > tHi) return false;')
    expect(HE_FIELD_COMMON).toContain('heCubeHit(slot, sec, ro, rd, cellLow, cellHi, tHit)')
    // 每 cell 独立收集本区间命中后按最终 t 顺序消费：无全局固定命中容量/提前压缩
    expect(HE_FIELD_COMMON).not.toContain('HE_HIT_CAP')
    expect(HE_FIELD_COMMON).not.toContain('compacted')
    expect(HE_FIELD_COMMON).not.toContain('primaryT')
    expect(HE_FIELD_COMMON).not.toContain('tFloor =')
    expect(HE_FIELD_COMMON).toContain('vec2 hit[RC_MAX_CELL];')
    expect(HE_FIELD_COMMON).toContain('float cellLow = RC_TSKIP;')
    expect(HE_FIELD_COMMON).toContain('cellLow = tExit;')
    expect(HE_FIELD_COMMON).toContain('if (tHit < hit[j].x) { ins = j; break; }')
    expect(HE_FIELD_COMMON).toContain('for (int i = 0; i < hitCount; i++) {')
    // CPU computeHeSplash 半径守卫、首主装甲终止、同 section 1e-6 去重
    expect(HE_FIELD_COMMON).toContain('if (!(lastDist < radius)) return;')
    expect(HE_FIELD_COMMON).toContain('sec == RC_SEC_GUN_BARREL')
    expect(HE_FIELD_COMMON).toContain('if (sec == prevSec && abs(tHit - prevT) < 1e-6) continue;')
    expect(HE_FIELD_COMMON).toContain('if (sec <= 2) {')
    expect(HE_FIELD_COMMON).toContain('int budget = RC_BUDGET;')
    expect(HE_FIELD_COMMON).toContain('s < RC_MAX_STEPS; s++')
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
        rtFloatCapable: opts.rtFloatCapable,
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

    // 缺少浮点颜色附件能力 → 不可用灰斜纹降级，不分配/渲染场 pass
    const renderer4 = makeRenderer()
    renderer4.extensions = { has: () => false }
    const o4 = makeOverlay(renderer4, makeRc())
    const noFloat = o4.overlay.preparePredictionScene()
    const m4 = noFloat.children.find(child => child.material.depthFunc === THREE.EqualDepth)
    expect(m4.material.uniforms.unavailable.value).toBe(true)
    expect(renderer4.render).not.toHaveBeenCalled()
    o4.overlay.releasePrediction()
    // 显式 rtFloatCapable=false 与 renderer.extensions 缺失同样降级
    const renderer5 = makeRenderer()
    const o5 = makeOverlay(renderer5, makeRc(), { rtFloatCapable: () => false })
    const noFloat2 = o5.overlay.preparePredictionScene()
    expect(noFloat2.children.find(child => child.material.depthFunc === THREE.EqualDepth)
      .material.uniforms.unavailable.value).toBe(true)
    expect(renderer5.render).not.toHaveBeenCalled()
    o5.overlay.releasePrediction()
  })

  it('keeps GPU walk parity with click chain across entry plane, same-distance/close layers, cells and non-distance-order entries', () => {
    // 参考实现：按 heSplashField.ts heSampleDir 的新算法（JS 镜像）在 grid 数据上单射线采样，
    // 与 CPU raycastGridAll → heLayersFromHits → computeHeSplash 对齐。
    const triHit = (grid, slot, sec, ro, rd, tLo, tHi, clip) => {
      const { worldTrisData } = grid
      const b = slot * 12
      const ax = worldTrisData[b], ay = worldTrisData[b + 1], az = worldTrisData[b + 2]
      const bx = worldTrisData[b + 4], by = worldTrisData[b + 5], bz = worldTrisData[b + 6]
      const cx = worldTrisData[b + 8], cy = worldTrisData[b + 9], cz = worldTrisData[b + 10]
      const e1x = bx - ax, e1y = by - ay, e1z = bz - az
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az
      const side = (e1y * e2z - e1z * e2y) * rd.x + (e1z * e2x - e1x * e2z) * rd.y + (e1x * e2y - e1y * e2x) * rd.z
      if (sec !== RC.SECTION.spaced && side >= 0) return null
      const pvx = rd.y * e2z - rd.z * e2y
      const pvy = rd.z * e2x - rd.x * e2z
      const pvz = rd.x * e2y - rd.y * e2x
      const det = e1x * pvx + e1y * pvy + e1z * pvz
      if (Math.abs(det) < 1e-9) return null
      const inv = 1 / det
      const tvx = ro.x - ax, tvy = ro.y - ay, tvz = ro.z - az
      const u = (tvx * pvx + tvy * pvy + tvz * pvz) * inv
      if (u < 0 || u > 1) return null
      const qvx = tvy * e1z - tvz * e1y
      const qvy = tvz * e1x - tvx * e1z
      const qvz = tvx * e1y - tvy * e1x
      const v = (rd.x * qvx + rd.y * qvy + rd.z * qvz) * inv
      if (v < 0 || u + v > 1) return null
      const t = (e2x * qvx + e2y * qvy + e2z * qvz) * inv
      if (t <= RC.MIN_CONTINUATION_T || t <= tLo || t > tHi) return null
      if (clip && sec === RC.SECTION.gunBarrel) {
        const cp = { x: ro.x + rd.x * t, y: ro.y + rd.y * t, z: ro.z + rd.z * t }
        if (clip.normal.x * cp.x + clip.normal.y * cp.y + clip.normal.z * cp.z + clip.constant < 0) return null
      }
      return t
    }
    const gpuWalk = (grid, ro, rd, radius, thickMul = 1, clip = null) => {
      // 镜像 heSplashField.ts heSampleDir：DDA cell 区间拥有命中，每 cell 收齐排序后消费
      const { dims, cellSize, gridMin, cellsData, entriesData } = grid
      let armorSum = 0, distOut = radius, hitPrimary = 0
      const gMax = gridMin.map((v, i) => v + dims[i] * cellSize)
      const ginv = [1 / rd.x, 1 / rd.y, 1 / rd.z]
      const ga = gridMin.map((v, i) => (v - [ro.x, ro.y, ro.z][i]) * ginv[i])
      const gb = gMax.map((v, i) => (v - [ro.x, ro.y, ro.z][i]) * ginv[i])
      const gsm = ga.map((v, i) => Math.min(v, gb[i]))
      const gbg = ga.map((v, i) => Math.max(v, gb[i]))
      const tEnd = Math.min(gbg[0], gbg[1], gbg[2], radius + RC.ADVANCE_EPSILON)
      const tStart = Math.max(Math.max(gsm[0], gsm[1], gsm[2]), RC.MIN_CONTINUATION_T)
      if (tEnd <= RC.MIN_CONTINUATION_T || tStart >= tEnd) return { armorSum, distOut, hitPrimary }
      const p0d = tStart + Math.min(1e-7, (tEnd - tStart) * 0.5)
      const p0 = [ro.x + rd.x * p0d, ro.y + rd.y * p0d, ro.z + rd.z * p0d]
      const cell = [0, 1, 2].map(i => Math.min(dims[i] - 1, Math.max(0, Math.floor((p0[i] - gridMin[i]) / cellSize))))
      const rdA = [rd.x, rd.y, rd.z]
      const stp = rdA.map(v => v > 0 ? 1 : v < 0 ? -1 : 0)
      const nb = [0, 1, 2].map(i => gridMin[i] + (cell[i] + Math.max(stp[i], 0)) * cellSize)
      const tMax = [0, 1, 2].map(i => stp[i] !== 0 ? (nb[i] - [ro.x, ro.y, ro.z][i]) / rdA[i] : 1e30)
      const tDelta = rdA.map(v => Math.abs(cellSize / v))
      const entAt = ei => ({ slot: entriesData[ei * 4] | 0, sec: entriesData[ei * 4 + 1] | 0, th: entriesData[ei * 4 + 2] })
      let prevSec = -1, prevT = -1, lastDist = 0
      let budget = RC.FETCH_BUDGET
      let cellLow = RC.MIN_CONTINUATION_T
      for (let step = 0; step < RC.MAX_STEPS; step++) {
        const tExit = Math.min(tMax[0], tMax[1], tMax[2])
        const cellHi = Math.min(tExit, tEnd)
        const ci = cell[0] + dims[0] * (cell[1] + dims[1] * cell[2])
        const off = cellsData[ci * 4] | 0, cnt = cellsData[ci * 4 + 1] | 0
        const hits = []
        for (let e = 0; e < cnt; e++) {
          if (--budget < 0) return { armorSum, distOut, hitPrimary }
          const ei = off + e
          const { slot, sec } = entAt(ei)
          const tHit = triHit(grid, slot, sec, ro, rd, cellLow, cellHi, clip)
          if (tHit == null) continue
          let ins = hits.length
          for (let j = 0; j < hits.length; j++) if (tHit < hits[j].t) { ins = j; break }
          hits.splice(ins, 0, { t: tHit, ei })
        }
        for (const h of hits) {
          const { sec, th } = entAt(h.ei)
          if (sec === prevSec && Math.abs(h.t - prevT) < 1e-6) continue
          if (!(lastDist < radius)) return { armorSum, distOut, hitPrimary }
          armorSum += th * thickMul
          prevSec = sec; prevT = h.t; lastDist = h.t
          if (sec <= RC.SECTION.gun) { distOut = h.t; hitPrimary = 1; return { armorSum, distOut, hitPrimary } }
        }
        if (!(lastDist < radius)) return { armorSum, distOut, hitPrimary }
        if (!(tExit <= tEnd)) break
        if (tMax[0] <= tMax[1] && tMax[0] <= tMax[2]) { if (!stp[0]) break; cell[0] += stp[0]; tMax[0] += tDelta[0] }
        else if (tMax[1] <= tMax[2]) { if (!stp[1]) break; cell[1] += stp[1]; tMax[1] += tDelta[1] }
        else { if (!stp[2]) break; cell[2] += stp[2]; tMax[2] += tDelta[2] }
        if (cell[0] < 0 || cell[0] >= dims[0] || cell[1] < 0 || cell[1] >= dims[1] || cell[2] < 0 || cell[2] >= dims[2]) break
        cellLow = tExit
      }
      return { armorSum, distOut, hitPrimary }
    }
    const cpuWalk = (grid, ro, rd, radius, thickMul = 1) => {
      const hits = raycastGridAll(grid, ro, rd, RC.MIN_CONTINUATION_T, radius + 1e-4, true) || []
      const layers = heLayersFromHits(hits)
      const splash = computeHeSplash([layers], { damage: shell.damage, explosionRadius: radius, liningFactor: 1 })
      const best = splash && splash.best
      if (!best) return { armorSum: 0, distOut: radius, hitPrimary: 0 }
      // 与 GPU 一致：按 liningFactor 乘子缩放名义厚度后再累计
      return { armorSum: best.armor * thickMul, distOut: best.distance, hitPrimary: 1 }
    }
    const roPoint = (x, y, z) => new THREE.Vector3(x, y, z)

    // 1) 网格入口平面：网格 min z=0 的朝 -Z 板，起点在网格外 z=-0.1，沿 +Z 命中 t=0.1=tStart
    const entryGrid = buildRicochetGrid(buildPack([plate('hull', 100, 0, true)]))
    expect(entryGrid.ok).toBe(true)
    expect(entryGrid.gridMin[2]).toBeCloseTo(0)
    const entryRo = roPoint(0, 0, -0.1)
    const entryRd = new THREE.Vector3(0, 0, 1)
    const entryCpu = raycastGridAll(entryGrid, entryRo, entryRd, RC.MIN_CONTINUATION_T, 3, true)
    expect(entryCpu.length).toBeGreaterThan(0)
    expect(entryCpu[0].t).toBeCloseTo(0.1, 6)
    const entryGpu = gpuWalk(entryGrid, entryRo, entryRd, 3)
    expect(entryGpu).toMatchObject({ hitPrimary: 1 })
    expect(entryGpu.distOut).toBeCloseTo(entryCpu[0].t, 6)
    expect(entryGpu.armorSum).toBeCloseTo(100, 6)
    expect(entryGpu).toEqual(cpuWalk(entryGrid, entryRo, entryRd, 3))

    // 2) 同距离不同装甲层：spaced + chassis 在 z=0.2 重合（hull 在其后 z=0.5）
    const tieGrid = buildRicochetGrid(buildPack([
      plate('spaced', 20, 0.2, true), plate('chassis', 30, 0.2, true), plate('hull', 100, 0.5, true),
    ]))
    expect(tieGrid.ok).toBe(true)
    const tieRo = roPoint(0, 0, -0.3)
    const tieGpu = gpuWalk(tieGrid, tieRo, entryRd, 3)
    const tieCpu = cpuWalk(tieGrid, tieRo, entryRd, 3)
    expect(tieGpu.hitPrimary).toBe(1)
    expect(tieGpu.armorSum).toBeCloseTo(150, 6) // 20 + 30 + 100 三层都计入
    expect(tieGpu).toEqual(tieCpu)

    // 3) 相距 <0.1mm 的不同 section 层（0.05mm）同样不得被跳过
    const closeGrid = buildRicochetGrid(buildPack([
      plate('spaced', 20, 0.2, true), plate('chassis', 30, 0.20005, true), plate('hull', 100, 0.5, true),
    ]))
    expect(closeGrid.ok).toBe(true)
    const closeGpu = gpuWalk(closeGrid, tieRo, entryRd, 3)
    const closeCpu = cpuWalk(closeGrid, tieRo, entryRd, 3)
    expect(closeGpu.hitPrimary).toBe(1)
    expect(closeGpu.armorSum).toBeCloseTo(150, 6)
    expect(closeGpu).toEqual(closeCpu)

    // 4) 跨 cell 近距层：cell 0.45m 边界 z=0.45 两侧各一层（相距约 0.6µm），
    //    旧实现只扫当前 cell 后推进局部下界会把下一 cell 的 chassis 跳过；
    //    网格入口收集排序后应与 CPU 一致累计 20 + 30 + 100 = 150
    const dummy = plate('hull', 10, 0, true)
    dummy.mesh.position.x = 5
    dummy.mesh.updateMatrixWorld()
    const crossGrid = buildRicochetGrid(buildPack([
      dummy, plate('hull', 100, 0.7, true),
      plate('spaced', 20, 0.4499997, true), plate('chassis', 30, 0.4500003, true),
    ]))
    expect(crossGrid.ok).toBe(true)
    expect(crossGrid.cellSize).toBeCloseTo(0.45, 6)
    expect(crossGrid.gridMin[2]).toBeCloseTo(0)
    expect(crossGrid.dims[2]).toBe(2)
    const crossRo = roPoint(0, 0, 0.35)
    const crossGpu = gpuWalk(crossGrid, crossRo, entryRd, 3)
    const crossCpu = cpuWalk(crossGrid, crossRo, entryRd, 3)
    expect(crossGpu.hitPrimary).toBe(1)
    expect(crossGpu.armorSum).toBeCloseTo(150, 6)
    expect(crossGpu).toEqual(crossCpu)
    expect(crossGpu.distOut).toBeCloseTo(crossCpu.distOut, 6)

    // 5) 满 256 条目单 cell（两个 spaced 四边形 + hull + 250 条离射线三角形）：
    //    单次扫描收集（不再为同距/组扫描重复消耗 256 条预算）仍能到达 hull 并匹配 CPU
    const quad = (section, thickness, z, x = 0, y = 0, facingNegZ = false, size = 0.2) => {
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(size, size))
      mesh.userData = { armorSection: section, armorThickness: thickness }
      mesh.position.set(x, y, z)
      if (facingNegZ) mesh.rotation.y = Math.PI
      mesh.updateMatrixWorld()
      return { mesh, section, thickness, variant: null }
    }
    const budgetUnits = [
      quad('spaced', 20, 0.1), quad('spaced', 20, 0.2), quad('hull', 100, 0.3, 0, 0, true),
    ]
    for (let i = 0; i < 125; i++) budgetUnits.push(quad('chassis', 10, 0.15, 0.18, 0.18, false, 0.05))
    const budgetGrid = buildRicochetGrid(buildPack(budgetUnits))
    expect(budgetGrid.ok).toBe(true)
    expect(budgetGrid.dims).toEqual([1, 1, 1])
    expect(budgetGrid.cellsData[1]).toBe(256)
    const budgetRo = roPoint(0, 0, -0.1)
    const budgetGpu = gpuWalk(budgetGrid, budgetRo, entryRd, 3)
    const budgetCpu = cpuWalk(budgetGrid, budgetRo, entryRd, 3)
    expect(budgetGpu.hitPrimary).toBe(1)
    expect(budgetGpu.armorSum).toBeCloseTo(140, 6)
    expect(budgetGpu).toEqual(budgetCpu)

    // 6) 12 个 spaced 四边形沿对角线命中（每层双三角 24 条原始命中）+ hull 第 25 条：
    //    满表时先压缩等价重合层，不能把主装甲挤出表外
    const denseUnits = []
    for (let i = 0; i < 12; i++) denseUnits.push(quad('spaced', 5, 0.1 + i * 0.01))
    denseUnits.push(quad('hull', 100, 0.3, 0, 0, true))
    const denseGrid = buildRicochetGrid(buildPack(denseUnits))
    expect(denseGrid.ok).toBe(true)
    const denseGpu = gpuWalk(denseGrid, budgetRo, entryRd, 3)
    const denseCpu = cpuWalk(denseGrid, budgetRo, entryRd, 3)
    expect(denseGpu.hitPrimary).toBe(1)
    expect(denseGpu.armorSum).toBeCloseTo(160, 6) // 12 × 5 + 100
    expect(denseGpu).toEqual(denseCpu)

    // 7) 16 个不同距离非主装甲层后才遇到 hull：不得在第 16 层提前终止丢弃主装甲
    const manyUnits = []
    for (let i = 0; i < 16; i++) manyUnits.push(quad('spaced', 5, 0.1 + i * 0.01))
    manyUnits.push(quad('hull', 100, 0.3, 0, 0, true))
    const manyGrid = buildRicochetGrid(buildPack(manyUnits))
    expect(manyGrid.ok).toBe(true)
    const manyGpu = gpuWalk(manyGrid, budgetRo, entryRd, 3)
    const manyCpu = cpuWalk(manyGrid, budgetRo, entryRd, 3)
    expect(manyGpu.hitPrimary).toBe(1)
    expect(manyGpu.armorSum).toBeCloseTo(180, 6) // 16 × 5 + 100
    expect(manyGpu).toEqual(manyCpu)

    // 8) 非距离序条目交错：A(spaced z=0.1)、A'(spaced z=0.1000008) 先于 B(chassis
    //    z=0.1000004) 与 11 个 spaced quad 入表；最终排序 A,B,A' 应保留两条 A 层
    //    （CPU 195），不得在收集完成前压缩掉 A'
    const interUnits = [
      quad('spaced', 5, 0.1), quad('spaced', 5, 0.1000008),
    ]
    for (let i = 0; i < 11; i++) interUnits.push(quad('spaced', 5, 0.2 + i * 0.005))
    interUnits.push(quad('chassis', 30, 0.1000004, 0, 0, true), quad('hull', 100, 0.3, 0, 0, true))
    const interDummy = quad('hull', 10, 0, 5, 0, true, 0.2)
    interUnits.push(interDummy)
    const interGrid = buildRicochetGrid(buildPack(interUnits))
    expect(interGrid.ok).toBe(true)
    expect(interGrid.gridMin[2]).toBeCloseTo(0)
    const interRo = roPoint(0, 0, -0.2)
    const interGpu = gpuWalk(interGrid, interRo, entryRd, 3)
    const interCpu = cpuWalk(interGrid, interRo, entryRd, 3)
    expect(interCpu.hitPrimary).toBe(1)
    expect(interCpu.armorSum).toBeCloseTo(195, 6)
    expect(interGpu).toEqual(interCpu)

    // 9) 近处 hull 后跟 24 个更远层：消费按排序在首个主装甲处终止，远端命中不挤出 hull
    const farUnits = [quad('hull', 100, 0.1, 0, 0, true)]
    for (let i = 0; i < 24; i++) farUnits.push(quad('chassis', 10, 0.15 + i * 0.003, 0, 0, true))
    const farGrid = buildRicochetGrid(buildPack(farUnits))
    expect(farGrid.ok).toBe(true)
    const farRo = roPoint(0, 0, -0.1)
    const farGpu = gpuWalk(farGrid, farRo, entryRd, 3)
    const farCpu = cpuWalk(farGrid, farRo, entryRd, 3)
    expect(farCpu.hitPrimary).toBe(1)
    expect(farCpu.armorSum).toBeCloseTo(100, 6)
    expect(farGpu).toEqual(farCpu)

    // 10) 负向穿过 cell 边界的边界平面：cellSize=0.5、gridMin z=0，z=0.5 平面归属
    //     z-cell1；起点 z=0.65 方向 -Z，命中 t=0.15=tExit 不得被高界排除
    const bigDummy = quad('hull', 10, 0, 12, 0, true, 23.8)
    const negBoundaryUnits = [quad('hull', 100, 0.5, 0, 0, false, 0.2), bigDummy]
    const negGrid = buildRicochetGrid(buildPack(negBoundaryUnits))
    expect(negGrid.ok).toBe(true)
    expect(negGrid.cellSize).toBeCloseTo(0.5, 6)
    expect(negGrid.gridMin[2]).toBeCloseTo(0)
    const negRo = roPoint(0, 0, 0.65)
    const negRd = new THREE.Vector3(0, 0, -1)
    const negGpu = gpuWalk(negGrid, negRo, negRd, 3)
    const negCpu = cpuWalk(negGrid, negRo, negRd, 3)
    expect(negCpu.hitPrimary).toBe(1)
    expect(negCpu.distOut).toBeCloseTo(0.15, 6)
    expect(negCpu.armorSum).toBeCloseTo(100, 6)
    expect(negGpu).toEqual(negCpu)

    // 11) 浮点 cell 边界误差：gridMin z=Float32(0.05)、cellSize=0.45（24m/48），
    //     z=0.5 平面在 double 建网格边界 0.5000000007 的下方（cell0），float 边界
    //     可能舍入为 0.5；+Z 射线从 z=0.25 出发命中 t=0.25 不得漏掉
    const precDummy = quad('hull', 10, 0.05, 0, 0, false, 21.4)
    const precUnits = [quad('hull', 100, 0.5, 0, 0, true, 0.2), precDummy]
    const precGrid = buildRicochetGrid(buildPack(precUnits))
    expect(precGrid.ok).toBe(true)
    expect(precGrid.cellSize).toBeCloseTo(0.45, 6)
    expect(precGrid.gridMin[2]).toBeCloseTo(0.05, 6)
    const precRo = roPoint(0, 0, 0.25)
    const precGpu = gpuWalk(precGrid, precRo, entryRd, 3)
    const precCpu = cpuWalk(precGrid, precRo, entryRd, 3)
    expect(precCpu.hitPrimary).toBe(1)
    expect(precCpu.distOut).toBeCloseTo(0.25, 6)
    expect(precCpu.armorSum).toBeCloseTo(100, 6)
    expect(precGpu).toEqual(precCpu)

    // 12) 跨格斜三角 + 同距不同 section：三角形同时注册于 z-cell0/1，射线 -Z
    //     在边界 z=0.5 命中 t=0.15；边界命中只应由先到的 cell1 消费一次，
    //     cell0 严格下界排除重复，累计 spaced20+chassis30+hull100=150（非 200）
    const makeTri = (section, thickness, pts) => {
      const geom = new THREE.BufferGeometry()
      geom.setAttribute('position', new THREE.Float32BufferAttribute(pts.flat(), 3))
      geom.computeVertexNormals()
      const mesh = new THREE.Mesh(geom)
      mesh.userData = { armorSection: section, armorThickness: thickness }
      mesh.updateMatrixWorld()
      return { mesh, section, thickness, variant: null }
    }
    const slant = [[0, 0, 0.375], [0.5, 0, 0.625], [0, 0.5, 0.375]]
    const slantUnits = [
      makeTri('spaced', 20, slant), makeTri('chassis', 30, slant),
      quad('hull', 100, 0.25, 0.25, 0.1, false, 0.5),
      quad('hull', 10, 0, 12, 0, true, 24),
    ]
    const slantGrid = buildRicochetGrid(buildPack(slantUnits))
    expect(slantGrid.ok).toBe(true)
    expect(slantGrid.cellSize).toBeCloseTo(0.5, 6)
    expect(slantGrid.gridMin[2]).toBeCloseTo(0)
    const slantRo = roPoint(0.25, 0.1, 0.65)
    const slantRd = new THREE.Vector3(0, 0, -1)
    const slantGpu = gpuWalk(slantGrid, slantRo, slantRd, 3)
    const slantCpu = cpuWalk(slantGrid, slantRo, slantRd, 3)
    expect(slantCpu.hitPrimary).toBe(1)
    expect(slantCpu.armorSum).toBeCloseTo(150, 6)
    expect(slantCpu.distOut).toBeCloseTo(0.4, 6)
    expect(slantGpu).toEqual(slantCpu)

    // 13) 跨 cell 同 t tie-break：slot0 hull(z=.75, 仅 cell1) 与 slot1 spaced
    //     斜三角(z=.375/1.125) 在 t=.625 同距；CPU 与 GPU 均按 (t, slot) 升序
    //     确定性处理，hull 先到终止累计 100，不因 CPU 先扫 cell0 收集 slant 而变 120
    const tieHull = makeTri('hull', 100, [[0, 0, 0.75], [0, 0.5, 0.75], [0.5, 0, 0.75]])
    const tieSlant = makeTri('spaced', 20, [[0, 0, 0.375], [0.5, 0, 1.125], [0, 0.5, 0.375]])
    const tieCellDummy = quad('hull', 10, 0, 12, 0, true, 24)
    const tieCellGrid = buildRicochetGrid(buildPack([tieHull, tieSlant, tieCellDummy]))
    expect(tieCellGrid.ok).toBe(true)
    expect(tieCellGrid.cellSize).toBeCloseTo(0.5, 6)
    expect(tieCellGrid.gridMin[2]).toBeCloseTo(0)
    const tieCellRo = roPoint(0.25, 0.1, 0.125)
    const tieCellHits = raycastGridAll(tieCellGrid, tieCellRo, entryRd, RC.MIN_CONTINUATION_T, 3, true)
    const tie625 = tieCellHits.filter(h => Math.abs(h.t - 0.625) < 1e-6)
    expect(tie625.map(h => h.slot)).toEqual([0, 1])
    const tieCellGpu = gpuWalk(tieCellGrid, tieCellRo, entryRd, 3)
    const tieCellCpu = cpuWalk(tieCellGrid, tieCellRo, entryRd, 3)
    expect(tieCellCpu.hitPrimary).toBe(1)
    expect(tieCellCpu.armorSum).toBeCloseTo(100, 6)
    expect(tieCellCpu.distOut).toBeCloseTo(0.625, 6)
    expect(tieCellGpu).toEqual(tieCellCpu)

    // 14) 随机方向/起点扫描：跨 cell 排序收集实现整体与 CPU 点击链保持逐字段一致
    for (const origin of [crossRo, roPoint(0.3, -0.2, 0.3)]) {
      for (const dir of heFieldDirections.slice(0, 64)) {
        const g = gpuWalk(crossGrid, origin, dir, 3)
        const c = cpuWalk(crossGrid, origin, dir, 3)
        expect(g.hitPrimary).toBe(c.hitPrimary)
        if (g.hitPrimary) expect(g).toEqual(c)
      }
    }
  })
})
