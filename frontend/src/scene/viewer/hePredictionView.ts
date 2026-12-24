import * as THREE from 'three'
import type { HeatmapDeps } from './heatmap.js'
import type { createArmorShaderContext } from './armorShaders.js'
import { shellAngles, shellTypeOf } from './armorPlateModel.js'
import {
  HE_FIELD_RAY_FRAG, HE_FIELD_REDUCE_FRAG, HE_FIELD_QUAD_VERT,
  heFieldDirections, RC_HE_DIRS, HE_PREVIEW_DIRS,
} from './heSplashField.js'
import { makeFieldSurface, makeFieldUniforms, HE_FIELD_TEX_W, type FieldSurface } from './hePredictionSurface.js'

type RcUniforms = ReturnType<typeof createArmorShaderContext>['rcUniforms']

type OverlayDeps = Pick<HeatmapDeps, 'getSelectedShell' | 'getPenetrationMode' | 'getRenderer'
  | 'getCamera' | 'equipmentCoeffs' | 'equalizerDamageMul' | 'resolveCaliberFor'>
  & {
  hasPrimary: () => boolean
  heatMeshes: () => { primary: THREE.Mesh[]; spaced: THREE.Mesh[]; external: THREE.Mesh[] }
  getGrid: () => { ok?: boolean } | null
  prepareClipPlane: () => THREE.Plane | null
  rcUniforms: RcUniforms
  getFieldOriginDir?: () => THREE.Vector3 | null
  /** 浮点颜色附件支持（复用 heatmap 的 spacedRTFloatCapable）；缺省按 renderer.extensions 判定。 */
  rtFloatCapable?: () => boolean
}

function rendererFloatRT(renderer: THREE.WebGLRenderer): boolean {
  const ext = renderer.extensions
  return !!ext && (ext.has('EXT_color_buffer_float') || ext.has('EXT_color_buffer_half_float'))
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
      const renderer = deps.getRenderer()
      const fieldFloatRT = deps.rtFloatCapable ? deps.rtFloatCapable() : rendererFloatRT(renderer)
      view = createHePredictionView(
        [...primary, ...spaced, ...external].filter(mesh => !mesh.userData.armorStateHidden),
        window.matchMedia?.('(pointer: coarse)').matches ?? false,
        renderer, deps.rcUniforms, undefined, fieldFloatRT)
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
      cameraPos: deps.getCamera().position,
      originOutDir: deps.getFieldOriginDir?.() ?? null,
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
  /** 相机世界位置：相机点击口径下起测方向 = 顶点→相机（与点击判定 viewDir 一致）。 */
  cameraPos: THREE.Vector3
  /** 有弹道/分段射线时点击判定用 -射线方向；null 表示相机点击口径。 */
  originOutDir: THREE.Vector3 | null
}

// 交互期间等待输入稳定的时间；之后先算预览子集（全顶点），再按块补全精确方向集。
// 持续移动（相机阻尼/炮塔拖动）时按 STREAM_MS 节流刷新预览子集，避免场长时间陈旧。
const SETTLE_MS = 80
const STREAM_MS = 150
const PREVIEW_CHUNK = 4096
const EXACT_CHUNK = 1024

// GPU 逐顶点溅射场视图：
// - 全局唯一顶点表（位置含所属面索引）+ 面矩阵表 + 方向表；单射线 pass 每片元
//   算一个 (顶点, 方向)，归约 pass 每顶点求 maxLower/maxUpper 并截零归一写场 RT
// - update() 同步位姿/可见性/uniforms；签名（网格/弹种/裁切/起测方向/相机/面矩阵）
//   变化后：持续移动按 STREAM_MS 节流刷新预览（前 HE_PREVIEW_DIRS 个远点序方向，
//   全顶点）；稳定 SETTLE_MS 后先补预览，再按块用完整唯一方向集替换可见顶点
//   （每帧 EXACT_CHUNK 个 FrontSide 朝相机顶点；DoubleSide 全保留）
// - 颜色 pass 顶点着色器按各面 aFieldUv 采样同一场 RT，插值进片元（与装甲模型
//   同光栅化，逐像素对齐）
export function createHePredictionView(
    sources: THREE.Mesh[],
    mobile: boolean,
    renderer: THREE.WebGLRenderer,
    rcUniforms: RcUniforms,
    now: () => number = () => performance.now(),
    fieldFloatRT: boolean = rendererFloatRT(renderer),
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
  const visibleData = new Float32Array(W * H * 4)
  const slotData = new Float32Array(W * H * 4)
  const visibleTex = new THREE.DataTexture(visibleData, W, H, THREE.RGBAFormat, THREE.FloatType)
  const slotTex = new THREE.DataTexture(slotData, W, H, THREE.RGBAFormat, THREE.FloatType)
  for (const tex of [posTex, normTex, visibleTex, slotTex]) {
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
  // 方向表（远点序唯一方向）：前 HE_PREVIEW_DIRS 个为预览子集
  const dirData = new Float32Array(RC_HE_DIRS * 4)
  for (let i = 0; i < RC_HE_DIRS; i++) {
    const d = heFieldDirections[i]
    dirData[i * 4] = d.x; dirData[i * 4 + 1] = d.y; dirData[i * 4 + 2] = d.z; dirData[i * 4 + 3] = 1
  }
  const dirTex = new THREE.DataTexture(dirData, RC_HE_DIRS, 1, THREE.RGBAFormat, THREE.FloatType)
  dirTex.minFilter = dirTex.magFilter = THREE.NearestFilter
  dirTex.generateMipmaps = false
  dirTex.needsUpdate = true

  const rtOptions = {
    type: THREE.HalfFloatType,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: false,
  } as const
  const fieldRT = new THREE.WebGLRenderTarget(W, H, rtOptions)
  shared.heFieldTex.value = fieldRT.texture
  const previewRT = new THREE.WebGLRenderTarget(
    Math.min(PREVIEW_CHUNK, Math.max(1, totalPoints)), HE_PREVIEW_DIRS, rtOptions)
  const exactRT = new THREE.WebGLRenderTarget(
    Math.min(EXACT_CHUNK, Math.max(1, totalPoints)), Math.max(1, RC_HE_DIRS), rtOptions)

  const rayMaterial = new THREE.ShaderMaterial({
    uniforms: {
      ...rcUniforms,
      hePointPos: { value: posTex },
      hePointNormal: { value: normTex },
      heMatrixTex: { value: matrixTex },
      heDirTex: { value: dirTex },
      heFieldW: { value: W },
      heChunkStart: { value: 0 },
      hePointCount: { value: totalPoints },
      heDirCount: { value: RC_HE_DIRS },
      heCamPos: { value: new THREE.Vector3() },
      heRayOutDir: { value: new THREE.Vector3(0, 1, 0) },
      heOriginFromCamera: { value: 1 },
      heVisibleTex: { value: visibleTex },
      heVisibleW: { value: W },
      heVisibleCount: { value: 0 },
      heUseVisibleMap: { value: 0 },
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
    fragmentShader: HE_FIELD_RAY_FRAG,
  })
  const reduceMaterial = new THREE.ShaderMaterial({
    uniforms: {
      heRayTex: { value: previewRT.texture },
      heSlotTex: { value: slotTex },
      heUseSlotMap: { value: 0 },
      heDirCount: { value: RC_HE_DIRS },
      heChunkStart: { value: 0 },
      heChunkSize: { value: 0 },
      heFieldW: { value: W },
      hePointCount: { value: totalPoints },
      damage: shared.damage,
    },
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
    toneMapped: false,
    vertexShader: HE_FIELD_QUAD_VERT,
    fragmentShader: HE_FIELD_REDUCE_FRAG,
  })
  const computeCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  const quadGeometry = new THREE.PlaneGeometry(2, 2)
  const rayQuad = new THREE.Mesh(quadGeometry, rayMaterial)
  rayQuad.frustumCulled = false
  const reduceQuad = new THREE.Mesh(quadGeometry, reduceMaterial)
  reduceQuad.frustumCulled = false
  const rayScene = new THREE.Scene()
  rayScene.add(rayQuad)
  const reduceScene = new THREE.Scene()
  reduceScene.add(reduceQuad)

  const clearColor = new THREE.Color()
  const gridIds = (v: unknown) => (v as { id?: number } | null | undefined)?.id ?? 0
  const lastMats = surfaces.map(() => new Float64Array(16))
  let lastBaseSig = ''
  let disposed = false
  let hasField = false
  let pending = false
  let changeAt = 0
  let previewedVersion = -1
  let stateVersion = 0
  let exactNext = 0
  let maskReady = false
  let visibleCount = 0
  let streamPreviewAt = 0
  let wasUnavailable = false
  const lastCamPos = new THREE.Vector3()

  function baseSignature(frame: FieldFrame): string {
    const u = rcUniforms as unknown as Record<string, { value: unknown }>
    const camSig = 'cam:' + frame.cameraPos.toArray().map(v => v.toFixed(4)).join('/')
    const originSig = frame.originOutDir
      ? 'ray:' + frame.originOutDir.toArray().map(v => v.toFixed(5)).join('/')
      : 'view'
    return [
      gridIds(u.rcGridCells?.value), gridIds(u.rcGridEntries?.value), gridIds(u.rcWorldTris?.value),
      (u.rcGridMin?.value as THREE.Vector3 | undefined)?.toArray().join('/') ?? '',
      (u.rcGridDimsF?.value as THREE.Vector3 | undefined)?.toArray().join('/') ?? '',
      (u.rcCell?.value as number | undefined) ?? 0,
      (u.rcThickMul?.value as number | undefined) ?? 1,
      (u.rcClipEnabled?.value as boolean | undefined) ? 1 : 0,
      (u.rcClipPlane?.value as THREE.Vector4 | undefined)?.toArray().join('/') ?? '',
      frame.damage, frame.explosionRadius, camSig, originSig,
    ].join('|')
  }

  function runPreviewChunk(target: THREE.WebGLRenderTarget, start: number, size: number, dirCount: number) {
    rayMaterial.uniforms.heChunkStart.value = start
    rayMaterial.uniforms.heDirCount.value = dirCount
    rayMaterial.uniforms.heUseVisibleMap.value = 0
    renderer.setRenderTarget(target)
    renderer.render(rayScene, computeCamera)
    reduceMaterial.uniforms.heRayTex.value = target.texture
    reduceMaterial.uniforms.heUseSlotMap.value = 0
    reduceMaterial.uniforms.heDirCount.value = dirCount
    reduceMaterial.uniforms.heChunkStart.value = start
    reduceMaterial.uniforms.heChunkSize.value = size
    renderer.setRenderTarget(fieldRT)
    renderer.render(reduceScene, computeCamera)
  }

  function runExactChunk(target: THREE.WebGLRenderTarget, start: number, size: number) {
    rayMaterial.uniforms.heChunkStart.value = start
    rayMaterial.uniforms.heDirCount.value = RC_HE_DIRS
    rayMaterial.uniforms.heUseVisibleMap.value = 1
    rayMaterial.uniforms.heVisibleCount.value = visibleCount
    renderer.setRenderTarget(target)
    renderer.render(rayScene, computeCamera)
    reduceMaterial.uniforms.heRayTex.value = target.texture
    reduceMaterial.uniforms.heUseSlotMap.value = 1
    reduceMaterial.uniforms.heDirCount.value = RC_HE_DIRS
    reduceMaterial.uniforms.heChunkStart.value = start
    reduceMaterial.uniforms.heChunkSize.value = size
    renderer.setRenderTarget(fieldRT)
    renderer.render(reduceScene, computeCamera)
  }

  function withRendererState(fn: () => void) {
    const prevTarget = renderer.getRenderTarget()
    const prevAutoClear = renderer.autoClear
    const prevAlpha = renderer.getClearAlpha()
    renderer.getClearColor(clearColor)
    try {
      renderer.autoClear = false
      renderer.setClearColor(0x000000, 0)
      fn()
    } finally {
      renderer.setClearColor(clearColor, prevAlpha)
      renderer.autoClear = prevAutoClear
      renderer.setRenderTarget(prevTarget)
    }
  }

  function computePreview() {
    withRendererState(() => {
      renderer.setRenderTarget(fieldRT)
      renderer.clear(true, false, false)
      const chunkW = previewRT.width
      for (let start = 0; start < totalPoints; start += PREVIEW_CHUNK) {
        runPreviewChunk(previewRT, start, Math.min(chunkW, totalPoints - start), HE_PREVIEW_DIRS)
      }
    })
  }

  function computeExactChunk(start: number, size: number) {
    withRendererState(() => {
      runExactChunk(exactRT, start, size)
    })
  }

  // 精确 pass 的可见性掩码：FrontSide 表面只算至少被一个朝相机三角形引用的顶点
  // （背面三角形被颜色/深度 pass 剔除，绝不会光栅化）；DoubleSide 表面全部保留。
  function computeVisibilityMask(cam: THREE.Vector3) {
    const e1 = new THREE.Vector3(), e2 = new THREE.Vector3()
    const nrm = new THREE.Vector3(), view = new THREE.Vector3()
    let vc = 0
    for (let si = 0; si < surfaces.length; si++) {
      const s = surfaces[si]
      const off = offsets[si]
      const mw = s.src.matrixWorld
      const worldPts = s.points.map(p => p.clone().applyMatrix4(mw))
      const mask = new Uint8Array(s.points.length)
      if (s.doubleSided) {
        mask.fill(1)
      } else {
        const ids = s.ids
        for (let t = 0; t + 2 < ids.length; t += 3) {
          const i0 = ids[t], i1 = ids[t + 1], i2 = ids[t + 2]
          e1.subVectors(worldPts[i1], worldPts[i0])
          e2.subVectors(worldPts[i2], worldPts[i0])
          nrm.crossVectors(e1, e2)
          view.subVectors(cam, worldPts[i0])
          if (nrm.dot(view) > -1e-7) { mask[i0] = 1; mask[i1] = 1; mask[i2] = 1 }
        }
      }
      for (let i = 0; i < s.points.length; i++) {
        const at = (off + i) * 4
        if (mask[i]) {
          slotData[at] = vc + 1
          visibleData[vc * 4] = off + i
          vc++
        } else {
          slotData[at] = 0
        }
      }
    }
    visibleCount = vc
    visibleTex.needsUpdate = true
    slotTex.needsUpdate = true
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
    lastCamPos.copy(frame.cameraPos)
    shared.damage.value = frame.damage
    shared.explosionRadius.value = frame.explosionRadius
    if (frame.plane) {
      const n = frame.plane.normal
      shared.clipEquation.value.set(n.x, n.y, n.z, frame.plane.constant)
    } else {
      shared.clipEquation.value.set(0, 0, 0, 1)
    }
    // gun_mask 裁切面同步到共享 rcUniforms（HE 预测跳过 renderSpacedArmorPass，
    // 必须自行写入，否则场计算的炮管裁切会用到陈旧值，与点击判定不一致）
    if (frame.plane) {
      const clipNormal = frame.plane.normal
      rcUniforms.rcClipPlane?.value.set(clipNormal.x, clipNormal.y, clipNormal.z, frame.plane.constant)
      if (rcUniforms.rcClipEnabled) rcUniforms.rcClipEnabled.value = true
    } else if (rcUniforms.rcClipEnabled) {
      rcUniforms.rcClipEnabled.value = false
    }
    if (frame.originOutDir) {
      rayMaterial.uniforms.heOriginFromCamera.value = 0
      rayMaterial.uniforms.heRayOutDir.value.copy(frame.originOutDir)
    } else {
      rayMaterial.uniforms.heOriginFromCamera.value = 1
      rayMaterial.uniforms.heCamPos.value.copy(frame.cameraPos)
    }
    shared.unavailable.value = !frame.gridOk || !fieldFloatRT
    if (!frame.gridOk || surfaces.length === 0 || !fieldFloatRT) {
      wasUnavailable = true
      pending = false
      return
    }
    const sig = baseSignature(frame)
    let dirty = sig !== lastBaseSig || wasUnavailable
    wasUnavailable = false
    if (!dirty) {
      for (let si = 0; si < surfaces.length && !dirty; si++) {
        const e = surfaces[si].mesh.matrix.elements, last = lastMats[si]
        for (let j = 0; j < 16; j++) if (e[j] !== last[j]) { dirty = true; break }
      }
    }
    const t = now()
    if (dirty) {
      lastBaseSig = sig
      for (let si = 0; si < surfaces.length; si++) {
        const e = surfaces[si].mesh.matrix.elements
        const last = lastMats[si]
        const base = si * 16
        for (let j = 0; j < 16; j++) { last[j] = e[j]; matrixData[base + j] = e[j] }
      }
      matrixTex.needsUpdate = true
      pending = true
      stateVersion++
      changeAt = hasField ? t : t - SETTLE_MS
      exactNext = 0
      maskReady = false
    }
    if (!pending) return
    const settled = t - changeAt >= SETTLE_MS
    let previewedNow = false
    if (previewedVersion !== stateVersion && (settled || !hasField || t - streamPreviewAt >= STREAM_MS)) {
      computePreview()
      previewedVersion = stateVersion
      streamPreviewAt = t
      hasField = true
      previewedNow = true
      exactNext = 0
      maskReady = false
    }
    if (!settled || previewedNow) return
    if (!maskReady) {
      computeVisibilityMask(lastCamPos)
      maskReady = true
      exactNext = 0
    }
    if (exactNext < visibleCount) {
      const size = Math.min(EXACT_CHUNK, visibleCount - exactNext)
      computeExactChunk(exactNext, size)
      exactNext += EXACT_CHUNK
      if (exactNext >= visibleCount) pending = false
    } else {
      pending = false
    }
  }

  function dispose() {
    disposed = true
    for (const s of surfaces) {
      (s.depth.material as THREE.Material).dispose();
      (s.mesh.material as THREE.Material).dispose();
      s.mesh.geometry.dispose()
    }
    rayMaterial.dispose()
    reduceMaterial.dispose()
    fieldRT.dispose()
    previewRT.dispose()
    exactRT.dispose()
    posTex.dispose()
    normTex.dispose()
    visibleTex.dispose()
    slotTex.dispose()
    matrixTex.dispose()
    dirTex.dispose()
    quadGeometry.dispose()
    scene.clear()
    rayScene.clear()
    reduceScene.clear()
    shared.heFieldTex.value = null
  }

  return { scene, update, dispose }
}
