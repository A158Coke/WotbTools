import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { buildPack, buildRicochetGrid, raycastGridAll } from '../armorCollisionPack.js'
import { HE_SAMPLE, HE_SAMPLE_DIRECTIONS, heSampleFromHits } from '../heSplash.js'
import { HE_PREDICTION_FRAG, HE_PREDICTION_VERT } from './hePredictionSurface.js'
import { RC_HE_DIRS, HE_FIELD_DIR_GLSL, HE_FIELD_FRAG, HE_FIELD_COMPUTE_FRAG, HE_FIELD_QUAD_VERT, heFieldDirections } from './heSplashField.js'
import { createHePredictionOverlay } from './hePredictionView.js'
import { createHeatmapPasses } from './heatmapPasses.js'

function plate(section, thickness, z = 0) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2))
  mesh.userData = { armorSection: section, armorThickness: thickness }
  mesh.position.z = z
  mesh.updateMatrixWorld()
  return { mesh, section, thickness, variant: null }
}
const shell = { damage: 600, explosionRadius: 3, liningFactor: 1.04, penetration: 60 }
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

  it('walks a fixed 32-direction farthest subset of the 800-direction sphere', () => {
    expect(heFieldDirections).toHaveLength(RC_HE_DIRS)
    expect(RC_HE_DIRS).toBe(32)
    // 远点子集必须与 800 全量方向集同源（同一方向的引用/数值等价）
    for (const dir of heFieldDirections) {
      expect(HE_SAMPLE_DIRECTIONS.some(d => d.distanceToSquared(dir) < 1e-12)).toBe(true)
    }
    expect(new Set(heFieldDirections.map(d => d.toArray().join()))).toHaveLength(RC_HE_DIRS)
  })

  it('bounds the K-subset max against the full 800-direction max on tank-like geometry', () => {
    // GPU 场用前 K=32 个方向近似 800 全量最大值；本测试用 CPU 逐方向采样锁定
    // 该近似的误差上界（≤5% 满刻度）。起测点 = 表面法向外移 0.1m（与着色器同口径），
    // 直接用 raycastGridAll + heSampleFromHits（与 GLSL heSampleDir 同口径的 CPU 权威）。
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
    let worst = 0
    for (const normal of normals) {
      for (const p of probes) {
        const origin = p.clone().addScaledVector(normal, HE_SAMPLE.ORIGIN_OFFSET)
        const maxAt = dirs => {
          let lower = 0, upper = 0
          for (const dir of dirs) {
            const hits = raycastGridAll(grid, origin, dir, 1e-4, shell.explosionRadius + 1e-4, true)
            const sample = heSampleFromHits(hits, shell)
            if (!sample.valid) continue
            lower = Math.max(lower, sample.lower)
            upper = Math.max(upper, sample.upper)
          }
          return (lower + upper) / shell.damage
        }
        const v800 = maxAt(HE_SAMPLE_DIRECTIONS)
        const vK = maxAt(heFieldDirections)
        worst = Math.max(worst, Math.abs(v800 - vK))
      }
    }
    expect(worst).toBeLessThanOrEqual(0.05)
  })

  it('keeps the per-vertex walk semantics locked in the splash field shader', () => {
    // 名义厚度累加（无转正/CDF）：不得出现 aiNormalCdf 调用或 angle 归一化
    expect(HE_FIELD_FRAG).not.toContain('aiNormalCdf((')
    expect(HE_FIELD_FRAG).not.toContain('acos(')
    // 溅射半径硬截断 + 首个主装甲终止
    expect(HE_FIELD_FRAG).toContain('tEnd = min(tEnd, radius);')
    expect(HE_FIELD_FRAG).toContain('if (sec <= 2) {')
    // spaced 双面计入（点击链 twoSidedSpaced=true 口径）
    expect(HE_FIELD_FRAG).toContain('heTriHit(slot, ro, rd, tCur, hi, sec == RC_SEC_SPACED, tHit)')
    // gun_mask 裁切只作用于 gunBarrel
    expect(HE_FIELD_FRAG).toContain('sec == RC_SEC_GUN_BARREL')
    // 同板重合去重（quad 对角线口径）
    expect(HE_FIELD_FRAG).toContain('abs(bestT - prevT)')
    // 取数预算/步数沿用 RC 网格权威上限（与 CPU raycastGridAll 无截断同口径）
    expect(HE_FIELD_FRAG).toContain('int budget = RC_BUDGET;')
    expect(HE_FIELD_FRAG).toContain('RC_MAX_STEPS; s++')
    // 表面法向外移起测（与相机/eye 无关）+ 双 roll 系数
    expect(HE_FIELD_DIR_GLSL).toContain('#define RC_HE_DIRS 32')
    expect(HE_FIELD_FRAG).toContain('#define HE_ORIGIN_OFFSET 0.100000')
    expect(HE_FIELD_FRAG).toContain('#define HE_UPPER 1.250')
    expect(HE_FIELD_FRAG).toContain('#define HE_LOWER 0.750')
    expect(HE_FIELD_FRAG).toContain('worldPos + normalize(worldNormal) * HE_ORIGIN_OFFSET')
    // 场计算在片元 pass 完成（唯一顶点表经 DataTexture 传入），颜色 pass 顶点按
    // aFieldUv 采样场 RT；片元只按 vSplash 插值值着色（无屏幕空间采样）
    expect(HE_FIELD_COMPUTE_FRAG).toContain('vec4 heFieldSample(')
    expect(HE_FIELD_COMPUTE_FRAG).toContain('#define RC_FAR')
    expect(HE_FIELD_COMPUTE_FRAG).toContain('texelFetch(hePointPos, c, 0)')
    expect(HE_FIELD_COMPUTE_FRAG).toContain('texelFetch(hePointNormal, c, 0)')
    expect(HE_FIELD_COMPUTE_FRAG).toContain('uniform highp sampler2D heMatrixTex;')
    expect(HE_FIELD_COMPUTE_FRAG).toContain('heSurfaceMatrix(int(pt.w + 0.5))')
    expect(HE_FIELD_COMPUTE_FRAG).toContain('texelFetch(heMatrixTex, ivec2(0, si), 0)')
    expect(HE_FIELD_COMPUTE_FRAG).toContain('(mm * vec4(pt.xyz, 1.0)).xyz')
    expect(HE_FIELD_COMPUTE_FRAG).toContain('normalize(mat3(mm) * ln)')
    expect(HE_FIELD_COMPUTE_FRAG).toContain('gl_FragColor = vec4(f.x * f.y, f.y, 0.0, 1.0);')
    expect(HE_PREDICTION_VERT).toContain('attribute vec2 aFieldUv;')
    expect(HE_PREDICTION_VERT).toContain('uniform highp sampler2D heFieldTex;')
    expect(HE_PREDICTION_VERT).toContain('texture2D(heFieldTex, aFieldUv).rg')
    expect(HE_PREDICTION_FRAG).toContain('else if (vSplash.y > 0.)')
    expect(HE_PREDICTION_FRAG).toContain('splashRamp(vSplash.x / vSplash.y)')
    expect(HE_PREDICTION_FRAG).not.toContain('heFieldBuffer')
    expect(HE_PREDICTION_FRAG).not.toContain('heFieldRect')
    expect(HE_FIELD_QUAD_VERT).toContain('gl_Position = vec4(position.xy, 0.0, 1.0);')
  })

  it('computes the field per subdivided vertex on demand and samples it in the color pass', () => {
    vi.stubGlobal('window', { matchMedia: undefined })
    vi.stubGlobal('document', { getElementById: () => null })
    const clear = new THREE.Color()
    const renderer = {
      autoClear: true,
      getRenderTarget: () => null, setRenderTarget: vi.fn(),
      getClearColor: out => out.copy(clear), getClearAlpha: () => 1, setClearColor: vi.fn(),
      render: vi.fn(),
    }
    const hull = plate('hull', 110)
    hull.mesh.position.set(0.5, -0.25, 0.2)
    hull.mesh.updateMatrixWorld()
    const rc = {
      rcGridCells: { value: { id: 7 } }, rcGridEntries: { value: { id: 8 } }, rcWorldTris: { value: { id: 9 } },
      rcGridMin: { value: new THREE.Vector3(-1, -1, -1) }, rcGridDimsF: { value: new THREE.Vector3(1, 1, 1) },
      rcCell: { value: 0.45 }, rcThickMul: { value: 1 }, rcClipEnabled: { value: false },
      rcClipPlane: { value: new THREE.Vector4() },
    }
    const overlay = createHePredictionOverlay({
      getSelectedShell: () => ({ type: 'he', damage: shell.damage, explosion_radius: shell.explosionRadius, penetration: shell.penetration }),
      getPenetrationMode: () => true, hasPrimary: () => true,
      getRenderer: () => renderer,
      heatMeshes: () => ({ primary: [hull.mesh], spaced: [], external: [] }),
      getGrid: () => ({ ok: true }), prepareClipPlane: () => null, resolveCaliberFor: () => 100,
      rcUniforms: rc,
      equipmentCoeffs: () => ({ thickMul: shell.liningFactor, penMul: 1 }),
      equalizerDamageMul: () => 1,
    })
    const scene = overlay.preparePredictionScene()
    expect(scene).toBeTruthy()
    const mesh = scene.children.find(child => child.material.depthFunc === THREE.EqualDepth)
    const depth = scene.children.find(child => child.material.colorWrite === false)
    expect(mesh).toBeTruthy()
    expect(depth).toBeTruthy()
    // 首次 update：按签名渲染一次场计算 pass 到该面的场 RT（HalfFloat、Nearest、无深度）
    expect(renderer.render).toHaveBeenCalledTimes(1)
    const target = renderer.setRenderTarget.mock.calls[0][0]
    expect(target?.isWebGLRenderTarget).toBe(true)
    expect(target.texture.type).toBe(THREE.HalfFloatType)
    expect(target.texture.minFilter).toBe(THREE.NearestFilter)
    expect(target.texture.magFilter).toBe(THREE.NearestFilter)
    expect(target.depthBuffer).toBe(false)
    expect(renderer.setRenderTarget).toHaveBeenLastCalledWith(null)
    // 细分几何归预测面所有（不与装甲模型共享）；唯一顶点表 + aFieldUv 属性
    expect(mesh.geometry).not.toBe(hull.mesh.geometry)
    const posCount = mesh.geometry.getAttribute('position').count
    expect(posCount).toBeGreaterThan(0)
    expect(mesh.geometry.getAttribute('normal').count).toBe(posCount)
    expect(mesh.geometry.getAttribute('aFieldUv').count).toBe(posCount)
    // 位姿同步：matrix 复制源世界矩阵（下一帧由渲染器更新 matrixWorld）
    for (let i = 0; i < 16; i++) expect(mesh.matrix.elements[i]).toBeCloseTo(hull.mesh.matrixWorld.elements[i], 6)
    expect(depth.matrix.elements).toEqual(mesh.matrix.elements)
    // 颜色 pass 采样场 RT + 共享 uniforms
    expect(mesh.material.uniforms.heFieldTex.value).toBe(target.texture)
    const u = mesh.material.uniforms
    expect(u.thickness.value).toBeCloseTo(110 * shell.liningFactor)
    expect(u.penetration.value).toBeCloseTo(60)
    expect(u.unavailable.value).toBe(false)
    expect(u.clipBarrel.value).toBe(false)
    expect(mesh.material.vertexShader).toBe(HE_PREDICTION_VERT)
    expect(mesh.material.fragmentShader).toBe(HE_PREDICTION_FRAG)
    // 场计算材质：全局顶点/矩阵 DataTexture + 共享 rc uniforms + 与颜色 pass 同源弹种参数
    const cu = renderer.render.mock.calls[0][0].children[0].material.uniforms
    expect(cu.rcGridCells).toBe(rc.rcGridCells)
    expect(cu.hePointPos.value.isDataTexture).toBe(true)
    expect(cu.hePointNormal.value.isDataTexture).toBe(true)
    expect(cu.heMatrixTex.value.isDataTexture).toBe(true)
    expect(cu.damage.value).toBeCloseTo(shell.damage)
    expect(cu.explosionRadius.value).toBeCloseTo(shell.explosionRadius)
    expect(cu.hePointPos.value.image.width).toBe(256)
    expect(cu.heMatrixTex.value.image.height).toBe(1)
    // 唯一顶点表按面索引写入 4 通道位置表 + 颜色 pass 顶点 uv 落在此 texel 网格内
    const uv = mesh.geometry.getAttribute('aFieldUv')
    for (let i = 0; i < Math.min(uv.count, 12); i++) {
      expect(uv.getX(i)).toBeGreaterThan(0); expect(uv.getX(i)).toBeLessThan(1)
      expect(uv.getY(i)).toBeGreaterThan(0); expect(uv.getY(i)).toBeLessThan(1)
    }
    // 相机无关：相同位姿再次 update 不重算场
    overlay.preparePredictionScene()
    expect(renderer.render).toHaveBeenCalledTimes(1)
    // 位姿变化 → 重算该面场
    hull.mesh.position.set(1, 0, 0)
    hull.mesh.updateMatrixWorld()
    overlay.preparePredictionScene()
    expect(renderer.render).toHaveBeenCalledTimes(2)
    // 可见性逐帧同步（armorStateHidden 通道）
    hull.mesh.userData.armorStateHidden = true
    overlay.preparePredictionScene()
    expect(mesh.visible).toBe(false)
    expect(depth.visible).toBe(false)
    expect(mesh.userData._src).toBe(hull.mesh)
    overlay.releasePrediction()
  })

  it('marks the field unavailable when the collision grid is missing', () => {
    vi.stubGlobal('window', { matchMedia: undefined })
    vi.stubGlobal('document', { getElementById: () => null })
    const renderer = {
      autoClear: true, getRenderTarget: () => null, setRenderTarget: vi.fn(),
      getClearColor: out => out, getClearAlpha: () => 1, setClearColor: vi.fn(), render: vi.fn(),
    }
    const hull = plate('hull', 110)
    const overlay = createHePredictionOverlay({
      getSelectedShell: () => ({ type: 'he', damage: shell.damage, explosion_radius: shell.explosionRadius, penetration: shell.penetration }),
      getPenetrationMode: () => true, hasPrimary: () => true,
      getRenderer: () => renderer,
      heatMeshes: () => ({ primary: [hull.mesh], spaced: [], external: [] }),
      getGrid: () => null, prepareClipPlane: () => null, resolveCaliberFor: () => 100,
      rcUniforms: {},
      equipmentCoeffs: () => ({ thickMul: shell.liningFactor, penMul: 1 }),
      equalizerDamageMul: () => 1,
    })
    const scene = overlay.preparePredictionScene()
    const mesh = scene.children.find(child => child.material.depthFunc === THREE.EqualDepth)
    // 网格缺失 → unavailable=true（顶点采样跳过、片元走灰斜纹）且不渲染场 pass
    expect(mesh.material.uniforms.unavailable.value).toBe(true)
    expect(renderer.render).not.toHaveBeenCalled()
    expect(HE_PREDICTION_VERT).toContain('unavailable ? vec2(0.0) : texture2D(heFieldTex, aFieldUv).rg')
    overlay.releasePrediction()
  })
})
