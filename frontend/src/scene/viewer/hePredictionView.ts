import * as THREE from 'three'
import type { HeatmapDeps } from './heatmap.js'
import type { createArmorShaderContext } from './armorShaders.js'
import { shellAngles, shellTypeOf } from './armorPlateModel.js'
import { HE_FIELD_COMPUTE_FRAG, HE_FIELD_QUAD_VERT } from './heSplashField.js'
import { makeFieldSurface, makeFieldUniforms, HE_FIELD_TEX_W, type FieldSurface } from './hePredictionSurface.js'

type RcUniforms = ReturnType<typeof createArmorShaderContext>['rcUniforms']

type OverlayDeps = Pick<HeatmapDeps, 'getSelectedShell' | 'getPenetrationMode' | 'getRenderer'
  | 'equipmentCoeffs' | 'equalizerDamageMul' | 'resolveCaliberFor'>
  & {
  hasPrimary: () => boolean
  heatMeshes: () => { primary: THREE.Mesh[]; spaced: THREE.Mesh[]; external: THREE.Mesh[] }
  getGrid: () => { ok?: boolean } | null
  prepareClipPlane: () => THREE.Plane | null
  rcUniforms: RcUniforms
}

export function createHePredictionOverlay(deps: OverlayDeps) {
  let view: ReturnType<typeof createHePredictionView> | null = null
  function releasePrediction() {
    document.getElementById('armor-result-legend')?.classList.remove('is-he')
    view?.dispose()
    view = null
  }

  function preparePredictionScene() {
    const sh = deps.getSelectedShell()
    if (!deps.getPenetrationMode() || !sh || shellTypeOf(sh) !== 'he' || !deps.hasPrimary()) {
      releasePrediction()
      return null
    }
    if (!view) {
      const { primary, spaced, external } = deps.heatMeshes()
      view = createHePredictionView(
        [...primary, ...spaced, ...external].filter(mesh => !mesh.userData.armorStateHidden),
        window.matchMedia?.('(pointer: coarse)').matches ?? false,
        deps.getRenderer(), deps.rcUniforms)
      document.getElementById('armor-result-legend')?.classList.add('is-he')
    }
    const plane = deps.prepareClipPlane()
    const { thickMul, penMul } = deps.equipmentCoeffs()
    view.update({
      gridOk: !!deps.getGrid()?.ok, plane,
      damage: (sh.damage ?? 0) * deps.equalizerDamageMul(),
      explosionRadius: sh.explosion_radius ?? 0,
      penetration: (sh.penetration ?? 0) * penMul,
      liningFactor: thickMul,
      normalization: shellAngles(sh, true).norm,
      caliber: deps.resolveCaliberFor(sh),
    })
    return view.scene
  }
  return { preparePredictionScene, releasePrediction }
}

export interface FieldFrame {
  gridOk: boolean
  plane: THREE.Plane | null
  damage: number
  explosionRadius: number
  penetration: number
  liningFactor: number
  normalization: number
  caliber: number
}

// GPU 逐顶点溅射场视图：
// - 所有装甲面的细分唯一顶点拼成全局顶点表（位置含所属面索引）+ 面矩阵表，
//   场计算材质一次 draw 画满全局场 RT（片元并行跑 K 方向 DDA）
// - update() 同步位姿/可见性/uniforms；仅当任一面位姿、弹种、裁切面或 RC 网格
//   变化时（签名变化）重算场 —— 相机移动不重算（场只依赖几何位姿）
// - 颜色 pass 顶点着色器按各面 aFieldUv 采样同一场 RT，插值进片元（与装甲模型
//   同光栅化，逐像素对齐）
export function createHePredictionView(
    sources: THREE.Mesh[],
    mobile: boolean,
    renderer: THREE.WebGLRenderer,
    rcUniforms: RcUniforms,
) {
  const scene = new THREE.Scene()
  const shared = makeFieldUniforms()
  const edge = mobile ? .44 : .29
  const surfaces: FieldSurface[] = sources.map(src => makeFieldSurface(src, edge, shared))
  for (const s of surfaces) scene.add(s.depth, s.mesh)

  // 全局顶点表布局：各面唯一顶点按面序拼接 → (fieldW × fieldH) texel 网格
  const W = HE_FIELD_TEX_W
  const offsets: number[] = []
  let totalPoints = 0
  for (const s of surfaces) {
    offsets.push(totalPoints)
    totalPoints += s.points.length
  }
  const H = Math.max(1, Math.ceil(totalPoints / W))
  const posData = new Float32Array(W * H * 4)
  const normData = new Float32Array(W * H * 4)
  for (let si = 0; si < surfaces.length; si++) {
    const s = surfaces[si]
    const off = offsets[si]
    for (let i = 0; i < s.points.length; i++) {
      const at = (off + i) * 4
      const p = s.points[i], n = s.normals[i]
      posData[at] = p.x; posData[at + 1] = p.y; posData[at + 2] = p.z; posData[at + 3] = si
      normData[at] = n.x; normData[at + 1] = n.y; normData[at + 2] = n.z
    }
    const uvs = new Float32Array(s.ids.length * 2)
    for (let i = 0; i < s.ids.length; i++) {
      const id = off + s.ids[i]
      uvs[i * 2] = ((id % W) + 0.5) / W
      uvs[i * 2 + 1] = (Math.floor(id / W) + 0.5) / H
    }
    s.mesh.geometry.setAttribute('aFieldUv', new THREE.Float32BufferAttribute(uvs, 2))
  }
  const posTex = new THREE.DataTexture(posData, W, H, THREE.RGBAFormat, THREE.FloatType)
  const normTex = new THREE.DataTexture(normData, W, H, THREE.RGBAFormat, THREE.FloatType)
  for (const tex of [posTex, normTex]) {
    tex.minFilter = tex.magFilter = THREE.NearestFilter
    tex.generateMipmaps = false
    tex.needsUpdate = true
  }
  // 面矩阵表：DataTexture 4列 × surfaces.length 行（每行一个面 matrixWorld 的 4 列）
  const matrixData = new Float32Array(surfaces.length * 4 * 4)
  const matrixTex = new THREE.DataTexture(matrixData, 4, Math.max(1, surfaces.length), THREE.RGBAFormat, THREE.FloatType)
  matrixTex.minFilter = matrixTex.magFilter = THREE.NearestFilter
  matrixTex.generateMipmaps = false
  matrixTex.needsUpdate = true

  const fieldRT = new THREE.WebGLRenderTarget(W, H, {
    type: THREE.HalfFloatType,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: false,
  })
  shared.heFieldTex.value = fieldRT.texture

  const compute = new THREE.ShaderMaterial({
    uniforms: {
      ...rcUniforms,
      hePointPos: { value: posTex },
      hePointNormal: { value: normTex },
      heMatrixTex: { value: matrixTex },
      fieldW: { value: W },
      fieldH: { value: H },
      pointCount: { value: totalPoints },
      caliber: { value: 0 },
      normalization: { value: 0 },
      ricochet: { value: 0 },
      damage: shared.damage,
      explosionRadius: shared.explosionRadius,
    },
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
    toneMapped: false,
    vertexShader: HE_FIELD_QUAD_VERT,
    fragmentShader: HE_FIELD_COMPUTE_FRAG,
  })
  const computeScene = new THREE.Scene()
  const computeCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), compute)
  quad.frustumCulled = false
  computeScene.add(quad)
  const clearColor = new THREE.Color()
  const gridIds = (v: unknown) => (v as { id?: number } | null | undefined)?.id ?? 0
  const lastMats = surfaces.map(() => new Float64Array(16))
  let lastBaseSig = ''
  let disposed = false

  function baseSignature(frame: FieldFrame): string {
    const u = rcUniforms as unknown as Record<string, { value: unknown }>
    return [
      gridIds(u.rcGridCells?.value), gridIds(u.rcGridEntries?.value), gridIds(u.rcWorldTris?.value),
      (u.rcGridMin?.value as THREE.Vector3 | undefined)?.toArray().join('/') ?? '',
      (u.rcGridDimsF?.value as THREE.Vector3 | undefined)?.toArray().join('/') ?? '',
      (u.rcCell?.value as number | undefined) ?? 0,
      (u.rcThickMul?.value as number | undefined) ?? 1,
      (u.rcClipEnabled?.value as boolean | undefined) ? 1 : 0,
      (u.rcClipPlane?.value as THREE.Vector4 | undefined)?.toArray().join('/') ?? '',
      frame.damage, frame.explosionRadius,
    ].join('|')
  }

  function update(frame: FieldFrame) {
    if (disposed) return
    for (let si = 0; si < surfaces.length; si++) {
      const s = surfaces[si]
      const src = s.src
      const visible = src.userData.armorStateHidden !== true && !src.userData.configHidden
      s.depth.visible = s.mesh.visible = visible
      s.mesh.matrix.copy(src.matrixWorld)
      s.depth.matrix.copy(s.mesh.matrix)
      s.depth.matrixWorldNeedsUpdate = s.mesh.matrixWorldNeedsUpdate = true
      s.uniforms.thickness.value = src.userData.armorThickness * frame.liningFactor
      s.uniforms.penetration.value = frame.penetration
      s.uniforms.normalization.value = frame.normalization
      s.uniforms.caliber.value = frame.caliber
      s.uniforms.clipBarrel.value = !!frame.plane && src.userData.armorSection === 'gunBarrel'
    }
    shared.damage.value = frame.damage
    shared.explosionRadius.value = frame.explosionRadius
    if (frame.plane) {
      const n = frame.plane.normal
      shared.clipEquation.value.set(n.x, n.y, n.z, frame.plane.constant)
    } else {
      shared.clipEquation.value.set(0, 0, 0, 1)
    }
    shared.unavailable.value = !frame.gridOk
    if (!frame.gridOk || surfaces.length === 0) return
    const sig = baseSignature(frame)
    let dirty = sig !== lastBaseSig
    if (!dirty) {
      for (let si = 0; si < surfaces.length && !dirty; si++) {
        const e = surfaces[si].mesh.matrix.elements, last = lastMats[si]
        for (let j = 0; j < 16; j++) if (e[j] !== last[j]) { dirty = true; break }
      }
    }
    if (!dirty) return
    lastBaseSig = sig
    for (let si = 0; si < surfaces.length; si++) {
      const e = surfaces[si].mesh.matrix.elements
      const last = lastMats[si]
      const base = si * 16
      for (let j = 0; j < 16; j++) { last[j] = e[j]; matrixData[base + j] = e[j] }
    }
    matrixTex.needsUpdate = true
    const prevTarget = renderer.getRenderTarget()
    const prevAutoClear = renderer.autoClear
    const prevAlpha = renderer.getClearAlpha()
    renderer.getClearColor(clearColor)
    renderer.autoClear = true
    renderer.setClearColor(0x000000, 0)
    renderer.setRenderTarget(fieldRT)
    renderer.render(computeScene, computeCamera)
    renderer.setClearColor(clearColor, prevAlpha)
    renderer.autoClear = prevAutoClear
    renderer.setRenderTarget(prevTarget)
  }

  function dispose() {
    disposed = true
    for (const s of surfaces) {
      (s.depth.material as THREE.Material).dispose();
      (s.mesh.material as THREE.Material).dispose();
      s.mesh.geometry.dispose()
    }
    compute.dispose()
    fieldRT.dispose()
    posTex.dispose()
    normTex.dispose()
    matrixTex.dispose()
    quad.geometry.dispose()
    scene.clear()
    computeScene.clear()
    shared.heFieldTex.value = null
  }

  return { scene, update, dispose }
}
