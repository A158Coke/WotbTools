import * as THREE from 'three'
import { createDepthStencilTexture } from './armorShaders.js'

interface HeatLayerTargets {
  near: THREE.WebGLRenderTarget
  second: THREE.WebGLRenderTarget
  primary: THREE.WebGLRenderTarget
}

/**
 * HEAT 先在两层目标各自记录表面深度，再累计同深度消耗（R=等效厚度/P）。
 * G 标记履带，A 用最大值标记炮管。
 * 8 位颜色只用于读取模块种类，主甲着色器仍使用聚合厚度。
 */
export function createSpacedSecondTargets(
  getRenderer: () => THREE.WebGLRenderer,
  floatCapable: () => boolean,
  isHeat: () => boolean,
) {
  let targets: HeatLayerTargets | null = null

  function make(width: number, height: number, type: THREE.TextureDataType): THREE.WebGLRenderTarget {
    return new THREE.WebGLRenderTarget(width, height, {
      type,
      depthTexture: createDepthStencilTexture(width, height),
      stencilBuffer: true,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
    })
  }

  function ensure(): HeatLayerTargets | null {
    if (!isHeat()) return null
    const { width, height } = getRenderer().domElement
    const type = floatCapable() ? THREE.HalfFloatType : THREE.UnsignedByteType
    targets ??= {
      near: make(width, height, type),
      second: make(width, height, type),
      primary: make(width, height, THREE.UnsignedByteType),
    }
    sync(width, height)
    return targets
  }

  function sync(width: number, height: number): void {
    if (!targets) return
    for (const rt of Object.values(targets)) {
      if (rt.width === width && rt.height === height) continue
      rt.depthTexture?.dispose()
      rt.depthTexture = createDepthStencilTexture(width, height)
      rt.setSize(width, height)
    }
  }

  function dispose(): void {
    if (!targets) return
    for (const rt of Object.values(targets)) {
      rt.depthTexture?.dispose()
      rt.dispose()
    }
    targets = null
  }

  return {
    ensure, sync, dispose,
    hasLayerConsumption: () => targets?.near.texture.type === THREE.HalfFloatType,
  }
}
