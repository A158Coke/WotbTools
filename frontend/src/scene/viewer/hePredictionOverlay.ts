import * as THREE from 'three'
import type { HeatmapDeps } from './heatmap.js'
import type { createArmorShaderContext } from './armorShaders.js'
import { shellAngles, shellTypeOf } from './armorPlateModel.js'
import { createHePredictionView, rendererFloatRT } from './hePredictionView.js'

type RcUniforms = ReturnType<typeof createArmorShaderContext>['rcUniforms']

export type OverlayDeps = Pick<HeatmapDeps, 'getSelectedShell' | 'getPenetrationMode' | 'getRenderer'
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
