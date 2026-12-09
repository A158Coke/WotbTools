import * as THREE from 'three'
import { createDepthStencilTexture } from './armorShaders.js'

/**
 * HEAT 逐 gap 衰减的辅助目标：
 * - second / primary：第二近层与主甲的入射面深度（选择 pass 的判别基准）；
 * - nearLayer / secondLayer：最近层与第二近层**各自的总消耗**（原材质经层选择
 *   discard 后写入：R=该层总消耗/P，模块 flat 已含在 R；B 仅标记模块子集），供主甲着色器按
 *   penetration.js 的「扣该层 → 乘该段 gap 衰减」顺序逐层重放。
 *
 * 只在选中 HEAT 时创建；层消耗目标还要求半浮点颜色缓冲（8 位会把 >1 的
 * 单层厚度截断，宁可退回聚合回退也不写错）。其他弹种保持 null。
 */
export function createSpacedSecondTargets(
  getRenderer: () => THREE.WebGLRenderer,
  floatCapable: () => boolean,
  isHeat: () => boolean,
) {
  let second: THREE.WebGLRenderTarget | null = null
  let primary: THREE.WebGLRenderTarget | null = null
  let nearLayer: THREE.WebGLRenderTarget | null = null
  let secondLayer: THREE.WebGLRenderTarget | null = null
  // 8 位回退的模块种类通道：alpha 存 class/4（0=板，0.25=履带，0.5=炮管）。
  // 不要求半浮点，因此无浮点硬件上也能让第二近层按 moduleVariant 去重。
  let nearClass: THREE.WebGLRenderTarget | null = null

  function make(width: number, height: number): THREE.WebGLRenderTarget {
    return new THREE.WebGLRenderTarget(width, height, {
      type: floatCapable() ? THREE.HalfFloatType : THREE.UnsignedByteType,
      depthTexture: createDepthStencilTexture(width, height),
      stencilBuffer: true,
    })
  }

  function makeLayer(width: number, height: number): THREE.WebGLRenderTarget {
    // 与聚合 RT 相同的 stencil：开式间隙板的正/背面同板去重要在选择 pass 里保留。
    return new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType, stencilBuffer: true })
  }

  function makeClass(width: number, height: number): THREE.WebGLRenderTarget {
    // 只读 alpha（class/4），8 位足够；RGB 写入的消耗值被忽略。
    return new THREE.WebGLRenderTarget(width, height, {
      type: THREE.UnsignedByteType, format: THREE.RGBAFormat,
      depthBuffer: true, stencilBuffer: false,
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false,
    })
  }

  function ensure(): boolean {
    if (!isHeat()) return false
    const c = getRenderer().domElement
    second ??= make(c.width, c.height)
    primary ??= make(c.width, c.height)
    second.setSize(c.width, c.height)
    primary.setSize(c.width, c.height)
    return true
  }

  /** 层消耗目标只在半浮点可用的 HEAT 路径创建；返回 false 时主甲走聚合回退。 */
  function ensureLayers(): boolean {
    if (!isHeat() || !floatCapable()) return false
    const c = getRenderer().domElement
    nearLayer ??= makeLayer(c.width, c.height)
    secondLayer ??= makeLayer(c.width, c.height)
    nearLayer.setSize(c.width, c.height)
    secondLayer.setSize(c.width, c.height)
    return true
  }

  /** 模块种类目标：不依赖半浮点，8 位回退也能按 moduleVariant 去重。 */
  function ensureClass(): boolean {
    if (!isHeat()) return false
    const c = getRenderer().domElement
    nearClass ??= makeClass(c.width, c.height)
    nearClass.setSize(c.width, c.height)
    return true
  }

  function sync(width: number, height: number): void {
    for (const rt of [second, primary, nearLayer, secondLayer, nearClass]) {
      if (!rt) continue
      if (rt.depthTexture && (rt.depthTexture.width !== width || rt.depthTexture.height !== height)) {
        rt.depthTexture.dispose()
        rt.depthTexture = createDepthStencilTexture(width, height)
      }
      rt.setSize(width, height)
    }
  }

  function dispose(): void {
    for (const rt of [second, primary, nearLayer, secondLayer, nearClass]) {
      if (!rt) continue
      rt.depthTexture?.dispose()
      rt.dispose()
    }
    second = null
    primary = null
    nearLayer = null
    secondLayer = null
    nearClass = null
  }

  return {
    ensure, ensureLayers, ensureClass, sync, dispose,
    getSecond: () => second, getPrimary: () => primary,
    getNearLayer: () => nearLayer, getSecondLayer: () => secondLayer,
    getNearClass: () => nearClass,
  }
}