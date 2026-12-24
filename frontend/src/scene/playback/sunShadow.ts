import * as THREE from 'three'
import type { DirectionalLight, Mesh, OrthographicCamera, WebGLRenderer } from 'three'

// Single-cascade sun shadow map for the replay kernel (2026-11-30).
//
// What it does: scenery and terrain cast into one directional shadow map centred
// on the view focus, and tank materials (MeshStandardMaterial) receive it — so a
// tank parked in a building/tree shadow darkens exactly where the map's baked
// lightmap is dark. The tank's own ground shadow still comes from the existing
// sun-aligned silhouette/contact pass; the lightmapped ground deliberately does
// not sample this map (its baked shadows already include the same sun, and
// receiving here would darken them twice).
//
// The light's direction is whatever applyMapLighting placed (lighting.json), so
// dynamic shadows and baked shadows share the client's sun.

const SHADOW_RANGE: Readonly<Record<string, number>> = Object.freeze({ high: 64, ultra: 84 })
const MAP_SIZE = 2048

interface ShadowFocusState {
  renderer: WebGLRenderer
  focus: THREE.Vector3 | null
  dir: THREE.Vector3 | null
}

const shadowFocusStates = new WeakMap<DirectionalLight, ShadowFocusState>()

export interface SunShadowState {
  enabled: boolean
  range: number
}

export function canCastScenerySunShadow(mesh: Mesh): boolean {
  if (mesh.userData.isSky) return false
  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
  return materials.length > 0 && materials.every(material => {
    if (material.userData.water || material.transparent) return false
    if (!(material instanceof THREE.ShaderMaterial)) return true
    // The default depth pass reads Material.alphaTest and map, not shader uniforms.
    const cutoff = material.uniforms.uAlphaCut?.value
    return typeof cutoff !== 'number' || cutoff <= 0
  })
}

export function sunShadowRange(qualityKey: string): number {
  return SHADOW_RANGE[qualityKey] || 0
}

export function configureSunShadow(
  renderer: WebGLRenderer | null,
  sunLight: DirectionalLight | null,
  qualityKey: string,
  enabled: boolean,
): SunShadowState {
  const range = enabled ? sunShadowRange(qualityKey) : 0
  const on = range > 0 && !!renderer && !!sunLight
  if (renderer) {
    renderer.shadowMap.enabled = on
    // Match the comparison sampler during prewarm and the first water
    // pass. Three normalizes the old soft alias only on a shadow update.
    renderer.shadowMap.type = THREE.PCFShadowMap
    renderer.shadowMap.autoUpdate = false
    renderer.shadowMap.needsUpdate = on
  }
  if (sunLight) {
    sunLight.castShadow = on
    const shadow = sunLight.shadow
    if (on) {
      shadow.mapSize.set(MAP_SIZE, MAP_SIZE)
      shadow.bias = -0.0004
      shadow.normalBias = 0.05
      const cam = shadow.camera as OrthographicCamera
      cam.left = cam.bottom = -range
      cam.right = cam.top = range
      cam.near = 0.5
      cam.far = 4 * range
      cam.updateProjectionMatrix()
      shadow.needsUpdate = true
      shadowFocusStates.set(sunLight, { renderer, focus: null, dir: null })
    } else {
      shadowFocusStates.delete(sunLight)
      shadow.map?.dispose()
      shadow.map = null
    }
  }
  return { enabled: on, range }
}

// Keep the single cascade centred on the look-at point. The sun direction is
// re-derived every call from the light rig (position → target), so a map/sun
// change re-centres without any extra bookkeeping.
export function updateSunShadowFocus(
  sunLight: DirectionalLight | null,
  focus: { x: number; y: number; z: number } | null,
  forceUpdate = false,
): void {
  if (!sunLight || !sunLight.castShadow || !focus) return
  const tx = sunLight.target.position.x - sunLight.position.x
  const ty = sunLight.target.position.y - sunLight.position.y
  const tz = sunLight.target.position.z - sunLight.position.z
  const n = Math.hypot(tx, ty, tz)
  if (!(n > 1e-6)) return
  const ux = tx / n, uy = ty / n, uz = tz / n
  const cam = sunLight.shadow.camera as OrthographicCamera
  const range = Number.isFinite(cam.top) && cam.top > 0 ? cam.top : 64
  const back = 2 * range
  const halfTexel = range / MAP_SIZE
  const state = shadowFocusStates.get(sunLight)
  const focusMoved = !state?.focus
    || Math.hypot(focus.x - state.focus.x, focus.y - state.focus.y, focus.z - state.focus.z) > halfTexel
  const dirChanged = !state?.dir
    || (ux * state.dir.x + uy * state.dir.y + uz * state.dir.z) < 1 - 1e-6
  if (focusMoved || dirChanged) {
    sunLight.target.position.set(focus.x, focus.y, focus.z)
    sunLight.position.set(focus.x - ux * back, focus.y - uy * back, focus.z - uz * back)
    sunLight.target.updateMatrixWorld()
    sunLight.updateMatrixWorld()
    if (state) {
      state.focus = (state.focus ?? new THREE.Vector3()).set(focus.x, focus.y, focus.z)
      state.dir = (state.dir ?? new THREE.Vector3()).set(ux, uy, uz)
    }
  }
  if (state && (focusMoved || dirChanged || forceUpdate || !sunLight.shadow.map)) {
    state.renderer.shadowMap.needsUpdate = true
  }
}

export function disposeSunShadow(sunLight: DirectionalLight | null): void {
  if (!sunLight) return
  shadowFocusStates.delete(sunLight)
  sunLight.castShadow = false
  sunLight.shadow.map?.dispose()
  sunLight.shadow.map = null
}
