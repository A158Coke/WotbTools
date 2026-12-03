import * as THREE from 'three'
import { loadGarageLightRig } from './garageLighting.js'
import type { GarageLightRig } from './garageLighting.js'

const MAIN_GARAGE_ID = 'hangar_main_2022'

export type StageLightRecord = {
  version: 1
  direction: [number, number, number]
  color: [number, number, number]
  intensity: number
  shadowRange: number
  environmentIntensity?: number
  environmentGroundFactor?: number
}

/** Authored default garage (hangar_main_2022) light; used until the asset
 * index supplies the full record. Values come from the client
 * #sceneComponentSets.Default entries through tools/export_tank_garage.py. */
export const DEFAULT_STAGE_LIGHT = {
  version: 1,
  direction: [-0.08233697510566423, -0.9908850653543024, -0.1066180556390397],
  color: [1, 0.875, 0.7419999837875366],
  intensity: 7,
  shadowRange: 15,
  environmentIntensity: 1.7,
  environmentGroundFactor: 0.6,
} satisfies StageLightRecord

export type GarageStageScene = {
  id: string
  anchor: { translation: number[]; rotation: number[]; scale: number[] }
  lighting: StageLightRecord
  environmentFile?: string
}

export type StageLighting = {
  rig: GarageLightRig
  group: THREE.Group
  dispose(): void
}

function finiteArray(value: unknown, length: number): value is number[] {
  return Array.isArray(value) && value.length === length && value.every(Number.isFinite)
}

/** Prefer the main garage and keep compatible lighting for older asset indexes. */
export function stageGarageScene(index: unknown): GarageStageScene | null {
  if (!index || typeof index !== 'object') return null
  const { default: defaultId, scenes } = index as { default?: unknown; scenes?: unknown }
  if (!Array.isArray(scenes)) return null
  const candidates = scenes.filter((scene): scene is Record<string, unknown> => !!scene && typeof scene === 'object')
  const withLighting = candidates.filter(item => item.lighting)
  const scene = withLighting.find(item => item.id === MAIN_GARAGE_ID)
    ?? withLighting.find(item => item.id === defaultId)
    ?? withLighting[0]
  if (!scene || typeof scene.id !== 'string') return null
  const lighting = scene.lighting as Record<string, unknown> | undefined
  const anchor = scene.anchor as Record<string, unknown> | undefined
  if (!lighting || !anchor || lighting.version !== 1
      || !finiteArray(lighting.direction, 3) || !lighting.direction.some(Boolean)
      || !finiteArray(lighting.color, 3)
      || !Number.isFinite(lighting.intensity) || (lighting.intensity as number) <= 0
      || !Number.isFinite(lighting.shadowRange) || (lighting.shadowRange as number) <= 0
      || (lighting.environmentIntensity !== undefined
          && (!Number.isFinite(lighting.environmentIntensity) || Number(lighting.environmentIntensity) < 0))
      || (lighting.environmentGroundFactor !== undefined && !Number.isFinite(lighting.environmentGroundFactor))
      || !anchor || !finiteArray(anchor.translation, 3)
      || !finiteArray(anchor.rotation, 4) || !anchor.rotation.some(Boolean)
      || !finiteArray(anchor.scale, 3) || anchor.scale.some(value => value === 0)) {
    return null
  }
  return {
    id: scene.id,
    environmentFile: scene.id === MAIN_GARAGE_ID && typeof scene.environmentFile === 'string'
      ? scene.environmentFile : undefined,
    anchor: {
      translation: anchor.translation,
      rotation: anchor.rotation,
      scale: anchor.scale,
    },
    lighting: {
      ...DEFAULT_STAGE_LIGHT,
      ...(lighting as Partial<GarageStageScene['lighting']>),
    },
  }
}

// cubemap-mipmap-copy-fp.sl applies the authored ground response to the
// base probe before prefiltering it. Use neutral radiance for missing panoramas.
export function stageEnvironmentRadiance(height: number, groundFactor: number) {
  return THREE.MathUtils.clamp(height + 2 * groundFactor, 0, 1)
}

export function createStageEnvironment(renderer: THREE.WebGLRenderer, groundFactor: number) {
  const width = 256
  const height = width / 2
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    const elevation = ((y + 0.5) / height - 0.5) * Math.PI
    const gray = Math.round(255 * stageEnvironmentRadiance(Math.sin(elevation), groundFactor))
    for (let x = 0; x < width; x++) {
      data.set([gray, gray, gray, 255], (y * width + x) * 4)
    }
  }
  const neutral = new THREE.DataTexture(data, width, height)
  neutral.colorSpace = THREE.LinearSRGBColorSpace
  neutral.mapping = THREE.EquirectangularReflectionMapping
  neutral.minFilter = neutral.magFilter = THREE.LinearFilter
  neutral.needsUpdate = true
  const pmrem = new THREE.PMREMGenerator(renderer)
  try {
    return pmrem.fromEquirectangular(neutral)
  } finally {
    neutral.dispose()
    pmrem.dispose()
  }
}

/** Build the stage sun and load the standalone panorama with the garage orientation. */
export async function loadStageLighting(
  scene: GarageStageScene,
  loadEnvironment: (file: string) => Promise<THREE.Texture | null> = async () => null,
): Promise<StageLighting> {
  const group = new THREE.Group()
  group.name = 'Authoring garage light'
  const alignment = new THREE.Matrix4().compose(
    new THREE.Vector3().fromArray(scene.anchor.translation),
    new THREE.Quaternion().fromArray(scene.anchor.rotation).normalize(),
    new THREE.Vector3().fromArray(scene.anchor.scale),
  ).invert()
  const rig = await loadGarageLightRig(
    group,
    { ...scene.lighting, environment: scene.environmentFile },
    async (file: string) => {
      try {
        const environment = await loadEnvironment(file)
        // The WebP and the embedded glTF image have the same authored row order.
        if (environment) environment.flipY = false
        return environment
      } catch {
        return null
      }
    },
    // The inverse transform moves the authored anchor to the tank origin.
    scene.anchor.translation,
    alignment,
  )
  if (!rig) throw new Error('Garage lighting record is missing')
  group.applyMatrix4(alignment)
  return {
    rig,
    group,
    dispose() {
      rig.dispose()
      group.removeFromParent()
    },
  }
}
