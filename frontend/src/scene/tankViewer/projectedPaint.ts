import { buildPaint, type PaintMaps, type PaintExtras, type PhaseRow, type Pulse } from './projectedPaintMaterial.js'
export { buildPaint, type PaintMaps, type PaintExtras } from './projectedPaintMaterial.js'
import * as THREE from 'three'
import { assetProvider } from '../assetProvider.js'
import { cosmeticPath } from './appearance.js'

export type Looks = {
  override?: Record<string, Looks>
  general?: Looks
  hull?: Looks
  turret?: Looks
  gun?: Looks
  mask?: Looks
  scale?: [number, number]
  alpha?: number
  texture?: string
  colorMap?: string
  textureTurret?: string
  textureGun?: string
  textureMask?: string
  colorMapTurret?: string
  colorMapGun?: string
  colorMapMask?: string
  decalTileRotation?: number
  decalTileOffset?: [number, number]
  animation?: CamoAnimationParams | Record<string, unknown>
  spreading?: object
  emission?: { emissiveColor?: number[]; useBaseColorAlphaAsEmissive?: boolean }
  normalMap?: string
  rmMap?: string
  decalNormalBlend?: number
  overrideTankNormalMap?: boolean
  overrideTankRmMap?: boolean
  decalTileColor?: number[]
  decalTileScale?: [number, number]
  decalTileShear?: [number, number]
  albedoFlatColor?: number[]
  albedoFlatColorTrack?: number[]
}

// Client aniCamo material defaults (wotblitz pbr-vp.sl 143-151, lit-materials-vp.sl 155-164,
// PE constructor 0x79157c-0x791629): the pulse constants are material properties
// authored per look under "animation", merged field-by-field down the override chain
// with explicit overrides winning (PE recursive copy 0x7a99e9/0x7a99f8).
export const ANIMATION_DEFAULTS = {
  isAnimated: false,
  aniMask: false,
  power: 1,
  speed: 1,
  aniAmplitude: 0.5,
  middle: 0.5,
  width: 0.1,
  smooth: 0.3,
  waveSpeed: 2,
  waveLength: 1,
} as const
const ANIMATION_NUMBERS = ['power', 'speed', 'aniAmplitude', 'middle', 'width', 'smooth', 'waveSpeed', 'waveLength'] as const
export type CamoAnimationParams = {
  isAnimated?: boolean
  aniMask?: boolean
  power?: number
  speed?: number
  aniAmplitude?: number
  middle?: number
  width?: number
  smooth?: number
  waveSpeed?: number
  waveLength?: number
}
export type CamoAnimation = {
  params: {
    isAnimated: boolean
    aniMask: boolean
    power: number
    speed: number
    aniAmplitude: number
    middle: number
    width: number
    smooth: number
    waveSpeed: number
    waveLength: number
  }
  supported: boolean
}

function mergeAnimationRaw(...sources: (CamoAnimationParams | Record<string, unknown> | undefined)[]): Record<string, unknown> | undefined {
  let merged: Record<string, unknown> | undefined
  for (const source of sources) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue
    merged ??= {}
    for (const [key, value] of Object.entries(source)) merged[key] = value
  }
  return merged
}

export function animationOf(...sources: (CamoAnimationParams | Record<string, unknown> | undefined)[]): CamoAnimation | null {
  let malformed = false
  for (const source of sources) {
    if (source === undefined || source === null) continue
    if (typeof source !== 'object' || Array.isArray(source)) malformed = true
  }
  const merged = mergeAnimationRaw(...sources)
  if (!merged) return malformed ? { params: { ...ANIMATION_DEFAULTS }, supported: false } : null
  let supported = !malformed
  for (const key of Object.keys(merged)) if (!(key in ANIMATION_DEFAULTS)) supported = false
  const params = { ...ANIMATION_DEFAULTS, ...merged } as CamoAnimation['params']
  if (ANIMATION_NUMBERS.some(key => !Number.isFinite(params[key])) || params.smooth <= 0) supported = false
  return { params, supported }
}
type Mask = { file: string; pngChannel: 'R' | 'G' | 'B' | 'A' | null }
type Projections = {
  name: string
  masks: { maskMap?: Mask; decalmask?: Mask }
  /** Client material property `decalTileCoordScale`; shader default is (1,1). */
  decalTileCoordScale?: [number, number]
}
type TextureTransform = {
  scale?: [number, number]
  enabled?: boolean
}
type Vehicle = {
  vehicle: string
  masks: Projections[]
  vehicleTiling: { owner: string; values: string[] }[]
  /** Tank-parameters `textureTransform`, keyed by the part node name. */
  textureTransform?: Record<string, TextureTransform>
}
type PaintMesh = {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
  original: THREE.MeshStandardMaterial
  paint: THREE.MeshStandardMaterial
}

export function resolveLooks(look: Looks, vehicle: string): Looks {
  const [nation, body] = vehicle.split(':')
  const country = look.override?.[nation]
  const vehicleOverride = country?.override?.[body]
  const animation = mergeAnimationRaw(look.animation, country?.animation, vehicleOverride?.animation)
  return { ...look, ...country, ...vehicleOverride, ...(animation ? { animation } : {}) }
}

function modelPart(mesh: THREE.Object3D): 'gun' | 'mask' | 'turret' | 'hull' {
  for (let node: THREE.Object3D | null = mesh; node; node = node.parent) {
    if (/^gun_\d+_mask(?:_|$)/.test(node.name)) return 'mask'
    if (/^gun_\d+(?:_|$)/.test(node.name)) return 'gun'
    if (/^turret_\d+(?:_|$)/.test(node.name)) return 'turret'
  }
  return 'hull'
}

function fields(look: Looks, part: ReturnType<typeof modelPart>) {
  const animation = mergeAnimationRaw(look.animation, look.general?.animation, look[part]?.animation)
  return { ...look, ...look.general, ...look[part], ...(animation ? { animation } : {}) }
}

function colorSource(look: Looks, part: ReturnType<typeof modelPart>): string | undefined {
  if (part === 'gun') return look.colorMapGun ?? look.colorMap
  if (part === 'turret') return look.colorMapTurret ?? look.colorMap
  if (part === 'mask') return look.colorMapMask ?? look.colorMap
  return look.colorMap
}

function sourceFor(look: Looks, part: ReturnType<typeof modelPart>, pbr: boolean): string | undefined {
  if (pbr) {
    // Legacy-only looks are composited by the client before binding as the
    // PBR decal map (0x86cf00). The authored legacy texture is the same pattern
    // and alpha source, so use it as the decal albedo instead of hiding the
    // preview when that composite is not reproduced byte-for-byte.
    const color = colorSource(look, part)
    if (color) return color
  }
  if (part === 'gun') return look.textureGun ?? look.texture
  if (part === 'turret') return look.textureTurret ?? look.texture
  if (part === 'mask') return look.textureMask ?? look.texture
  return look.texture
}

/** Camouflage coverage for one material.
 *
 * Client `0x8652b5` gates on `decalmask` presence; materials without it
 * (tracks, wheels, style parts) never receive camouflage. The gate and the
 * pixel coverage are separate: after the gate the shader path selects the
 * mask — PBR materials read the authored `maskMap` (`pbr-fp.sl` 306-308,
 * `mask.r`, and `mask.g` is `DIRT_COVERAGE`), legacy materials read
 * `decalmask` (`lit-materials-fp.sl` 288, `FP_A8`). Using `decalmask` for a
 * PBR material paints wheels because its alpha does not exclude them; using
 * `maskMap` without the gate paints tracks (`maskMap.r` is 255 there).
 * `pngChannel` follows the decoded texture layout (PVR3 0x...6C -> R,
 * 0x...61 -> A for decalmask; DDS maskMap -> R). */
export function resolvedMask(rows: Projections[], name: string): {
  mask: Mask; pbr: boolean; decalTileCoordScale: [number, number]
} | null {
  const validScale = (value: unknown): value is [number, number] => value === undefined
    || (Array.isArray(value) && value.length === 2 && value.every(Number.isFinite))
  // Only rows carrying `decalmask` are paint candidates (the client gate). A
  // name can also be shared by separate material instances that the GLB
  // exporter merged into one material (e.g. J29_Ju_Nu_BP: 70 instances with
  // decalmask, 3 without); those instances are not addressable by name, so
  // they do not veto the paint for the shared name.
  const candidates = rows.filter(row => row.name === name && row.masks.decalmask).map(row => ({
    // PBR coverage is the material's maskMap; legacy coverage is decalmask.
    mask: row.masks.maskMap ?? row.masks.decalmask,
    pbr: !!row.masks.maskMap,
    decalTileCoordScale: (row.decalTileCoordScale ?? [1, 1]) as [number, number],
    scaleValid: validScale(row.decalTileCoordScale),
  }))
  const first = candidates[0]
  if (!first?.mask?.file || !first.mask.pngChannel || !['R', 'G', 'B', 'A'].includes(first.mask.pngChannel)
      || !first.scaleValid
      || !candidates.every(entry => entry.mask?.file === first.mask?.file
      && entry.mask?.pngChannel === first.mask?.pngChannel && entry.pbr === first.pbr
      && entry.scaleValid
      && entry.decalTileCoordScale[0] === first.decalTileCoordScale[0]
      && entry.decalTileCoordScale[1] === first.decalTileCoordScale[1])) return null
  return { mask: first.mask, pbr: first.pbr, decalTileCoordScale: first.decalTileCoordScale }
}

/** Tank-parameters `textureTransform` for the mesh's part node.
 *
 * The client's CamouflageSettings keeps the material's decal tile scale and
 * applies the tank's per-part affine scale in `0x86cf00`; IS-4, for example,
 * carries `1.4` on hull/turret/gun. A missing part entry (or `enabled:false`)
 * is the identity, while a malformed entry keeps the paint fail-closed. */
export function vehicleTextureScale(mesh: THREE.Object3D,
                                    transforms: Vehicle['textureTransform']): [number, number] | null {
  if (transforms === undefined) return [1, 1]
  if (!transforms || typeof transforms !== 'object' || Array.isArray(transforms)) return null
  for (let node: THREE.Object3D | null = mesh; node; node = node.parent) {
    const entry = transforms[node.name]
    if (entry === undefined) continue
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null
    if (entry.enabled === false) return [1, 1]
    if (entry.enabled !== undefined && entry.enabled !== true) return null
    const scale = entry.scale
    if (!Array.isArray(scale) || scale.length !== 2 || !scale.every(Number.isFinite)) return null
    return [scale[0], scale[1]]
  }
  return [1, 1]
}

/** Client pbr-vp.sl 260: decal UV first scales by the material's
 * decalTileCoordScale, then the look's `scale` participates in the same
 * coordinate transform. Both factors multiply component-wise. */
export function combineCamoScale(lookScale: [number, number],
                                 vehicleScale: [number, number]): [number, number] {
  return [lookScale[0] * vehicleScale[0], lookScale[1] * vehicleScale[1]]
}

export type ProjectedPaint = {
  setActive(active: boolean): void
  update(now: number): void
  dispose(): void
  partial: boolean
}

type PatternFile = { file: string; mipFiles?: string[] }

export function createProjectedPaintLoader(textureAnisotropy?: () => number) {
  let catalog: Promise<{ items: { key: string; appearance?: Looks }[] }> | undefined
  let patterns: Promise<Record<string, PatternFile>> | undefined
  return async function loadProjectedPaint(tank: THREE.Object3D, tankId: number, key: string): Promise<ProjectedPaint | null> {
    catalog ??= assetProvider.json('/camouflage/catalog.json')
    patterns ??= assetProvider.json('/camouflage/patterns.json')
    const [camoCatalog, texturePaths, vehicle, phase] = await Promise.all([
      catalog, patterns, assetProvider.json<Vehicle>('/camouflage/vehicles/' + tankId + '.json'),
      // Verified per-batch phase rows from the exporter (docs/tank-camouflage-client-re.md):
      // the client wave reads vertex Y before static transforms are baked. An absent
      // or unverified mapping keeps the pulse disabled (fail-closed partial).
      assetProvider.json<{ schema: number; batches: Record<string, PhaseRow> }>(`/glb/${tankId}/phase.json`)
        .catch(() => null),
    ]).catch(error => {
      catalog = undefined
      patterns = undefined
      throw error
    })
    const appearance = camoCatalog.items.find(item => item.key === key)?.appearance
    if (!appearance) return null
    const look = resolveLooks(appearance, vehicle.vehicle)
    const loader = new THREE.TextureLoader()
    const textures = new Map<string, Promise<THREE.Texture>>()
    const bindings: PaintMesh[] = []
    const timeUniform = { value: 0 }
    // `spreading` is a progressive reveal driven by the client's
    // spreadingProgress. The appearance picker previews the finished camo, i.e.
    // progress = 1: the shader's border term is zero and the mask is fully
    // revealed, so no extra shader path is required here.
    let partial = false
    let animatedMeshes = 0
    let pulsedMeshes = 0
    const phaseOf = (mesh: THREE.Mesh): PhaseRow | null => {
      if (!phase || phase.schema !== 1 || !phase.batches) return null
      // Rows are keyed by the parent part node name: exporter batches share the
      // part's baked matrix and are all named "0000" in the GLB.
      const row = phase.batches[mesh.parent?.name ?? '']
      return Array.isArray(row) && row.length === 4 && row.every(Number.isFinite)
        ? row as PhaseRow : null
    }
    function load({ file, mipFiles }: PatternFile, options: { tile?: boolean; raw?: boolean } = {}) {
      const url = assetProvider.url(cosmeticPath('camouflage', file))
      const cacheKey = String(!!options.tile) + String(!!options.raw) + url
      if (!textures.has(cacheKey)) {
        textures.set(cacheKey, loader.loadAsync(url).then(async texture => {
          if (mipFiles?.length) {
            const levels = await Promise.allSettled(mipFiles.map(path =>
              loader.loadAsync(assetProvider.url(cosmeticPath('camouflage', path)))))
            const loaded = levels.flatMap(level => level.status === 'fulfilled' ? [level.value] : [])
            const images = loaded.map(level => level.image)
            loaded.forEach(level => level.dispose())
            const base = texture.image
            if (loaded.length !== mipFiles.length
                || mipFiles.length !== Math.floor(Math.log2(Math.max(base.width, base.height)))
                || images.some((image, i) => image.width !== Math.max(1, base.width >> (i + 1))
                  || image.height !== Math.max(1, base.height >> (i + 1)))) {
              texture.dispose()
              throw new Error('Invalid camouflage texture mip chain')
            }
            // WebGLTextures uploads HTMLImageElement levels via texSubImage2D.
            Object.assign(texture, { mipmaps: [base, ...images], generateMipmaps: false })
          }
          texture.flipY = false
          if (textureAnisotropy) texture.anisotropy = textureAnisotropy()
          if (options.tile) {
            texture.wrapS = texture.wrapT = THREE.RepeatWrapping
            if (!options.raw) texture.colorSpace = THREE.SRGBColorSpace
          }
          return texture
        }))
      }
      return textures.get(cacheKey)!
    }
    let pbrMaps: Promise<PaintMaps | undefined> | undefined
    async function loadPbrMaps(): Promise<PaintMaps | undefined> {
      const loadMap = (reference: string | undefined) => {
        if (!reference) return undefined
        const entry = texturePaths[reference]
        if (entry) return load(entry, { tile: true, raw: true })
        partial = true
        return undefined
      }
      const [normal, rm] = await Promise.all([loadMap(look.normalMap), loadMap(look.rmMap)])
      if (!normal && !rm) return undefined
      const normalBlend = typeof look.decalNormalBlend === 'number' && Number.isFinite(look.decalNormalBlend)
        ? THREE.MathUtils.clamp(look.decalNormalBlend, 0, 1)
        : (look.overrideTankNormalMap ? 1 : 0.5)
      return { normal, normalBlend, rm }
    }
    let emissionColor: [number, number, number] | undefined
    let emissionAlpha = false
    if (look.emission) {
      const color = look.emission.emissiveColor
      const known = Object.keys(look.emission).every(key =>
        key === 'emissiveColor' || key === 'useBaseColorAlphaAsEmissive')
      if (known && Array.isArray(color) && color.length >= 3 && color.every(Number.isFinite)) {
        emissionColor = [color[0], color[1], color[2]]
        emissionAlpha = look.emission.useBaseColorAlphaAsEmissive === true
      } else partial = true
    }
    const work: Promise<void>[] = []
    tank.traverse(child => {
      if (!(child instanceof THREE.Mesh) || !(child.material instanceof THREE.MeshStandardMaterial)
          || !child.geometry.getAttribute('uv')) return
      const material = child.material
      const mask = resolvedMask(vehicle.masks, material.name)
      if (!mask) {
        // A material with no `decalmask` is intentionally unpaintable (client
        // 0x8652b5 skips it), not a partial preview. Only an existing
        // camouflage mask that could not be resolved is a data gap.
        partial ||= vehicle.masks.some(row => row.name === material.name && row.masks.decalmask)
        return
      }
      const part = modelPart(child)
      const projected = fields(look, part)
      const projectedAnimation = animationOf(projected.animation)
      const texture = sourceFor(projected, part, mask.pbr)
      // The client composites a legacy-only look before binding it as the PBR
      // decal map (0x86cf00). The viewer keeps the authored texture as the
      // decal albedo; its alpha and the vehicle mask drive coverage, so the
      // look stays fully previewable instead of being gated on that composite.
      const rootTiling = vehicle.vehicleTiling.find(tiling => tiling.owner === 'root')?.values
      const lookScale = projected.scale ?? [1, 1]
      const partScale = vehicleTextureScale(child, vehicle.textureTransform)
      if (!partScale) {
        partial = true
        return
      }
      const scale = combineCamoScale(combineCamoScale(lookScale, mask.decalTileCoordScale), partScale)
      const alpha = projected.alpha ?? 1
      const tileScale = projected.decalTileScale ?? [1, 1]
      const tileShear = projected.decalTileShear ?? [0, 0]
      const tileOffset = projected.decalTileOffset ?? [0, 0]
      const tileRotation = projected.decalTileRotation ?? 0
      const flatRaw = /track/i.test(material.name) && projected.albedoFlatColorTrack
        ? projected.albedoFlatColorTrack : projected.albedoFlatColor
      const flat = flatRaw
        ? [flatRaw[0], flatRaw[1], flatRaw[2], flatRaw[3] ?? 1] as [number, number, number, number]
        : undefined
      const decalTintRaw = projected.decalTileColor
      const decalTint = decalTintRaw
        ? [decalTintRaw[0], decalTintRaw[1], decalTintRaw[2], decalTintRaw[3] ?? 1] as [number, number, number, number]
        : undefined
      const pairValid = (value: unknown) => Array.isArray(value)
        && value.length === 2 && value.every(Number.isFinite)
      const tintValid = (value: unknown) => value === undefined || value === null
        || (Array.isArray(value) && (value.length === 3 || value.length === 4)
          && value.every(Number.isFinite))
      if (!texture || !texturePaths[texture] || !pairValid(lookScale) || !Number.isFinite(alpha)
          || !pairValid(tileScale) || !pairValid(tileShear) || !pairValid(tileOffset)
          || !Number.isFinite(tileRotation) || !tintValid(flatRaw) || !tintValid(decalTintRaw)
          || (rootTiling && rootTiling.join(',') !== '1,1,0,0')) {
        partial = true
        return
      }
      const extras: PaintExtras = {
        tint: flat, decalTint, tileScale, tileShear, tileOffset,
        tileRotation: THREE.MathUtils.degToRad(tileRotation),
        emission: emissionColor, emissionAlpha,
      }
      const pulse = projectedAnimation?.params.isAnimated && projectedAnimation.supported
        ? (() => {
            const row = phaseOf(child)
            animatedMeshes += 1
            if (!row) return null
            pulsedMeshes += 1
            return { params: projectedAnimation.params, phase: row } satisfies Pulse
          })()
        : null
      if (projectedAnimation?.params.isAnimated && !pulse) partial = true
      const rawTile = !!pulse
      work.push(Promise.all([
        load(texturePaths[texture], { tile: true, raw: rawTile }), load({ file: mask.mask.file }),
        mask.pbr ? (pbrMaps ??= loadPbrMaps()) : undefined,
      ]).then(([tile, coverage, maps]) => {
        const paint = buildPaint(material, tile, coverage, mask.mask.pngChannel!, scale, alpha, pulse, mask.pbr, timeUniform, maps, extras)
        bindings.push({ mesh: child, original: material, paint })
      }))
    })
    const settled = await Promise.allSettled(work)
    const disposals = (await Promise.allSettled(textures.values())).flatMap(entry => entry.status === 'fulfilled' ? [entry.value] : [])
    partial ||= animatedMeshes > 0 && pulsedMeshes < animatedMeshes
    function setActive(active: boolean) {
      for (const { mesh, original, paint } of bindings) {
        if (active && mesh.material === original) mesh.material = paint
        if (!active && mesh.material === paint) mesh.material = original
      }
    }
    function dispose() {
      setActive(false)
      bindings.forEach(({ paint }) => paint.dispose())
      disposals.forEach(texture => texture.dispose())
    }
    const failure = settled.find(entry => entry.status === 'rejected')
    if (failure || !bindings.length) {
      dispose()
      if (failure?.status === 'rejected') throw failure.reason
      return null
    }
    return { setActive, update(now: number) { timeUniform.value = now }, dispose, partial }
  }
}
