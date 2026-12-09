import * as THREE from 'three'
import { createDepthStencilTexture } from './armorShaders.js'

/**
 * HEAT 逐 gap 衰减的辅助深度目标：
 * - second：第二近层入射面深度（去掉最近层与主甲之后，以 LessEqual 取剩余最近表面）；
 * - primary：主甲自身深度上界，保证第二层不会越过主甲。
 *
 * 只在选中 HEAT 时创建；其他弹种保持 null，主甲着色器按 spacedSecondValid=0 回退。
 */
export function createSpacedSecondTargets(
  getRenderer: () => THREE.WebGLRenderer,
  floatCapable: () => boolean,
  isHeat: () => boolean,
) {
  let second: THREE.WebGLRenderTarget | null = null
  let primary: THREE.WebGLRenderTarget | null = null

  function make(width: number, height: number): THREE.WebGLRenderTarget {
    return new THREE.WebGLRenderTarget(width, height, {
      type: floatCapable() ? THREE.HalfFloatType : THREE.UnsignedByteType,
      depthTexture: createDepthStencilTexture(width, height),
      stencilBuffer: true,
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

  function sync(width: number, height: number): void {
    for (const rt of [second, primary]) {
      if (!rt) continue
      if (!rt.depthTexture || rt.depthTexture.width !== width || rt.depthTexture.height !== height) {
        rt.depthTexture?.dispose()
        rt.depthTexture = createDepthStencilTexture(width, height)
      }
      rt.setSize(width, height)
    }
  }

  function dispose(): void {
    for (const rt of [second, primary]) {
      if (!rt) continue
      rt.depthTexture?.dispose()
      rt.dispose()
    }
    second = null
    primary = null
  }

  return { ensure, sync, dispose, getSecond: () => second, getPrimary: () => primary }
}