import * as THREE from 'three'
import { createDepthStencilTexture } from './armorShaders.js'
import { createHeatModuleHits } from './heatModuleHits.js'

interface HeatLayerTargets {
  near: THREE.WebGLRenderTarget
  second: THREE.WebGLRenderTarget
  primary: THREE.WebGLRenderTarget
  moduleHits: ReturnType<typeof createHeatModuleHits> | null
}

/**
 * HEAT 先在两层目标各自记录表面深度，再累计同深度消耗（R=等效厚度/P）。
 * 履带和炮管各选一个首个命中，聚合与分层读取同一份结果。
 * 8 位路径仍使用聚合厚度。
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

  function ensure(hasModules = false): HeatLayerTargets | null {
    if (!isHeat()) return null
    const { width, height } = getRenderer().domElement
    const type = floatCapable() ? THREE.HalfFloatType : THREE.UnsignedByteType
    targets ??= {
      near: make(width, height, type),
      second: make(width, height, type),
      primary: make(width, height, THREE.UnsignedByteType),
      moduleHits: null,
    }
    if (hasModules) targets.moduleHits ??= createHeatModuleHits(make(width, height, type), make(width, height, type))
    sync(width, height)
    return targets
  }

  function renderTargets({ near, second, primary, moduleHits }: HeatLayerTargets) {
    return [near, second, primary, ...(moduleHits?.targets ?? [])]
  }

  function sync(width: number, height: number): void {
    if (!targets) return
    for (const rt of renderTargets(targets)) {
      if (rt.width === width && rt.height === height) continue
      rt.depthTexture?.dispose()
      rt.depthTexture = createDepthStencilTexture(width, height)
      rt.setSize(width, height)
    }
  }

  function dispose(): void {
    if (!targets) return
    for (const rt of renderTargets(targets)) {
      rt.depthTexture?.dispose()
      rt.dispose()
    }
    targets.moduleHits?.dispose()
    targets = null
  }

  return {
    ensure, sync, dispose,
    hasLayerConsumption: () => targets?.near.texture.type === THREE.HalfFloatType,
  }
}
