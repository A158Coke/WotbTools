import { ClampToEdgeWrapping, Color, DirectionalLight, EquirectangularReflectionMapping,
  Euler, Matrix4, SRGBColorSpace, Vector2, Vector4 } from 'three'
import type { Material, Mesh, MeshStandardMaterial, Object3D, Texture } from 'three'

import { garageParticleFog, type GarageParticleFog } from './garageParticleFog.js'

// The garage exporter carries its two UV1 lighting layouts in glTF's AO slot.
// Unmarked assets keep the normal glTF material pipeline.
export async function configureGarageLighting(scene: Object3D, loadTexture?: GarageTexture, anisotropy = 1) {
  const terrainJobs: Promise<void>[] = []
  const configured = new Set<Material>()
  scene.traverse(node => {
    const mesh = node as Mesh
    if (!mesh.isMesh) return
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    mesh.receiveShadow = materials.some(material => material.userData.wotbGarageReceivesShadow === true)
    for (const material of materials) {
      if (configured.has(material)) continue
      configured.add(material)
      const standard = material as MeshStandardMaterial
      const layout = standard.aoMap && material.userData.wotbGarageLightmap
      if (layout === 'pbrLightmap') {
        material.customProgramCacheKey = () => 'garage-pbr-lightmap'
        material.onBeforeCompile = shader => {
          shader.fragmentShader = shader.fragmentShader.replace('#include <aomap_fragment>', `
            #include <aomap_fragment>
            #ifdef USE_AOMAP
              float bakedDirectional = texture2D(aoMap, vAoMapUv).g;
              reflectedLight.directDiffuse *= bakedDirectional;
              reflectedLight.directSpecular *= bakedDirectional;
            #endif`)
        }
      } else if (layout === 'legacyLightmap') {
        material.customProgramCacheKey = () => 'garage-legacy-lightmap'
        material.onBeforeCompile = shader => {
          shader.fragmentShader = shader.fragmentShader.replace('#include <aomap_fragment>', `
            #ifdef USE_AOMAP
              vec3 bakedLight = 2.0 * texture2D(aoMap, vAoMapUv).rgb;
              reflectedLight.directDiffuse *= bakedLight;
              reflectedLight.indirectDiffuse *= bakedLight;
            #endif`)
        }
      }
      const terrain = material.userData.wotbGarageTerrain as TerrainLayers | undefined
      if (terrain) terrainJobs.push(configureGarageTerrain(standard, terrain, loadTexture, anisotropy))
    }
  })
  await Promise.all(terrainJobs)
}


type TerrainLayers = {
  version: 1
  albedoHeight: number[]
  surface: number[]
  mask: number
  modulation: number
  tiling: [number, number]
  scales: [number, number, number, number]
  heightScale: [number, number, number, number]
  heightOffset: [number, number, number, number]
  heightSoftness: [number, number, number, number]
  maskWeight: number
}

type GarageTexture = (index: number) => Promise<Texture>

async function configureGarageTerrain(
  material: MeshStandardMaterial,
  terrain: TerrainLayers,
  loadTexture: GarageTexture | undefined,
  anisotropy: number,
) {
  if (terrain.version !== 1 || !loadTexture || !material.map
      || terrain.albedoHeight.length !== 4 || terrain.surface.length !== 4) {
    throw new Error('Invalid garage terrain material')
  }
  const [albedoHeight, surface, mask, modulation] = await Promise.all([
    Promise.all(terrain.albedoHeight.map(index => loadTexture(index))),
    Promise.all(terrain.surface.map(index => loadTexture(index))),
    loadTexture(terrain.mask),
    loadTexture(terrain.modulation),
  ])
  for (const texture of albedoHeight) texture.colorSpace = SRGBColorSpace
  for (const texture of [mask, modulation]) texture.wrapS = texture.wrapT = ClampToEdgeWrapping
  const textures = new Set([...albedoHeight, ...surface, mask, modulation])
  for (const texture of textures) {
    texture.anisotropy = anisotropy
    texture.needsUpdate = true
  }
  material.addEventListener('dispose', () => {
    for (const texture of textures) texture.dispose()
  })

  const uniforms = {
    garageTerrainAlbedo: { value: albedoHeight },
    garageTerrainSurface: { value: surface },
    garageTerrainMask: { value: mask },
    garageTerrainModulation: { value: modulation },
    garageTerrainTiling: { value: new Vector2(...terrain.tiling) },
    garageTerrainScales: { value: new Vector4(...terrain.scales) },
    garageTerrainHeightScale: { value: new Vector4(...terrain.heightScale) },
    garageTerrainHeightOffset: { value: new Vector4(...terrain.heightOffset) },
    garageTerrainHeightSoftness: { value: new Vector4(...terrain.heightSoftness) },
    garageTerrainMaskWeight: { value: terrain.maskWeight },
  }

  const applyBakedLight = material.onBeforeCompile
  const programKey = material.customProgramCacheKey()
  material.customProgramCacheKey = () => programKey + '|garage-terrain-v1'
  material.onBeforeCompile = (shader, renderer) => {
    applyBakedLight.call(material, shader, renderer)
    Object.assign(shader.uniforms, uniforms)
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `
      #include <common>
      uniform sampler2D garageTerrainAlbedo[4];
      uniform sampler2D garageTerrainSurface[4];
      uniform sampler2D garageTerrainMask;
      uniform sampler2D garageTerrainModulation;
      uniform vec2 garageTerrainTiling;
      uniform vec4 garageTerrainScales;
      uniform vec4 garageTerrainHeightScale;
      uniform vec4 garageTerrainHeightOffset;
      uniform vec4 garageTerrainHeightSoftness;
      uniform float garageTerrainMaskWeight;

      // The landscape mesh provides its terrain normal and base UV. Derive
      // the tangent frame in view space using Three's cotangent-frame method.
      mat3 garageTerrainFrame(vec3 pos, vec3 n, vec2 uv) {
        vec3 q1perp = cross(dFdy(pos), n);
        vec3 q0perp = cross(n, dFdx(pos));
        vec2 du = dFdx(uv);
        vec2 dv = dFdy(uv);
        vec3 t = q1perp * du.x + q0perp * dv.x;
        vec3 b = q1perp * du.y + q0perp * dv.y;
        float magnitudeSquared = max(dot(t, t), dot(b, b));
        float scale = magnitudeSquared > 0.0 ? inversesqrt(magnitudeSquared) : 0.0;
        return mat3(t * scale, b * scale, n);
      }`).replace('#include <map_fragment>', `
        // Client Landscape/tilemask-fp.sl, LANDSCAPE_PBR branch.
        vec2 tiled = vMapUv * garageTerrainTiling;
        ${[0, 1, 2, 3].map(i => `
          vec2 uv${i} = tiled * garageTerrainScales[${i}];
          vec4 tile${i} = texture2D(garageTerrainAlbedo[${i}], uv${i});
          vec4 surface${i} = texture2D(garageTerrainSurface[${i}], uv${i});
        `).join('')}
        vec4 mask = texture2D(garageTerrainMask, vMapUv);
        vec4 heights = clamp(garageTerrainMaskWeight * (2.0 * mask - 1.0)
          + vec4(tile0.a, tile1.a, tile2.a, tile3.a) * garageTerrainHeightScale
          + garageTerrainHeightOffset, 0.0, 1.0);
        float highest = max(max(heights.x, heights.y), max(heights.z, heights.w));
        vec4 weights = max(heights - (highest - garageTerrainHeightSoftness), 0.0);
        float totalWeight = dot(weights, vec4(1.0));
        vec4 landscapeSurface = vec4(0.5, 0.5, 1.0, 1.0);
        vec4 modulation = texture2D(garageTerrainModulation, vMapUv) * 2.0;
        float landscapeRoughness = 1.0;
        if (totalWeight > 0.0) {
          weights /= totalWeight;
          vec3 albedo = tile0.rgb * weights.x + tile1.rgb * weights.y
                      + tile2.rgb * weights.z + tile3.rgb * weights.w;
          diffuseColor.rgb *= clamp(albedo * modulation.rgb, 0.0, 1.0);
          landscapeSurface = surface0 * weights.x + surface1 * weights.y
                           + surface2 * weights.z + surface3 * weights.w;
          landscapeRoughness = clamp(landscapeSurface.b * modulation.a, 0.0, 1.0);
        } else {
          // An undefined height blend retains the authored fallback colormap.
          diffuseColor.rgb *= texture2D(map, vMapUv).rgb;
        }
      `).replace('#include <roughnessmap_fragment>', `
        #include <roughnessmap_fragment>
        roughnessFactor = landscapeRoughness;
      `).replace('#include <normal_fragment_maps>', `
        vec2 detailNormal = landscapeSurface.rg * 2.0 - 1.0;
        float detailZ = sqrt(1.0 - clamp(dot(detailNormal, detailNormal), 0.0, 1.0));
        normal = normalize(garageTerrainFrame(-vViewPosition, normal, vMapUv) * vec3(detailNormal, detailZ));
      `).replace('#include <aomap_fragment>', `
        #include <aomap_fragment>
        reflectedLight.indirectDiffuse *= landscapeSurface.a;
      `)
  }
}

type GarageLightRecord<Reference> = {
  particleFog?: unknown
  version: 1
  direction: [number, number, number]
  color: [number, number, number]
  intensity: number
  shadowRange: number
  environment?: Reference
  environmentIntensity?: number
  environmentGamma?: number
  environmentGroundFactor?: number
}

// The client applies a screen-level exposure pass (no filmic curve) rather than
// rendering at the authored sun intensity. This is the same calibrated baseline
// used by the replay scene, where map sun intensities range 3..14.
export const GARAGE_BASELINE_SUN_INTENSITY = 3

export function garageExposure(intensity: number): number {
  if (!Number.isFinite(intensity) || intensity <= 0) throw new Error('Invalid garage sun intensity')
  return Math.min(4, Math.max(0.05, GARAGE_BASELINE_SUN_INTENSITY / intensity))
}

export type GarageLightRig = {
  particleFog?: GarageParticleFog
  environment: Texture | null
  environmentIntensity: number
  environmentRotation: Euler
  exposure: number
  dispose(): void
}

export async function loadGarageLightRig<Reference = number>(
  model: Object3D,
  data: GarageLightRecord<Reference> | undefined,
  loadTexture: (reference: Reference) => Promise<Texture | null>,
  anchor: number[],
  alignment: Matrix4,
  castShadow = true,
): Promise<GarageLightRig | undefined> {
  if (!data) return
  const { direction, color, intensity, shadowRange } = data
  if (data.version !== 1 || direction.length !== 3 || color.length !== 3
      || ![...direction, ...color, intensity, shadowRange].every(Number.isFinite)
      || !direction.some(Boolean) || shadowRange <= 0) {
    throw new Error('Invalid garage lighting')
  }
  const environment = data.environment == null ? null : await loadTexture(data.environment)
  if (environment) {
    environment.colorSpace = SRGBColorSpace
    environment.mapping = EquirectangularReflectionMapping
    environment.needsUpdate = true
  }
  const sun = new DirectionalLight(new Color().setRGB(...color), intensity)
  sun.name = 'Garage sunlight'
  sun.target.position.fromArray(anchor)
  sun.position.fromArray(direction).normalize().multiplyScalar(-2 * shadowRange).add(sun.target.position)
  sun.castShadow = castShadow
  const shadow = sun.shadow
  shadow.mapSize.set(2048, 2048)
  shadow.camera.left = shadow.camera.bottom = -shadowRange
  shadow.camera.right = shadow.camera.top = shadowRange
  shadow.camera.near = 0.1
  shadow.camera.far = 4 * shadowRange
  shadow.camera.updateProjectionMatrix()
  shadow.bias = -0.0001
  shadow.normalBias = 0.015
  model.add(sun, sun.target)
  const rotation = new Matrix4().extractRotation(alignment)
  return {
    environment,
    environmentIntensity: data.environmentIntensity ?? 1,
    particleFog: garageParticleFog(data.particleFog),
    environmentRotation: new Euler().setFromRotationMatrix(rotation),
    exposure: garageExposure(intensity),
    dispose() {
      sun.shadow.dispose()
      environment?.dispose()
    },
  }
}
