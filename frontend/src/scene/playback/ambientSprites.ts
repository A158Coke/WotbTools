import * as THREE from 'three'
import { registerTextureDependency } from '../materialDispose.js'
import { bindEffectCues, validEffectCues, type EffectCues } from './mapEffectClock.js'
import { linearParticleSampler, particleTextureLoader } from './particleTextures.js'
import { matchesMapVariant } from '../variantFilter.js'
import { alphaSegmentUniforms, spriteSegmentUniforms, validAlphaSegments } from './attachmentAlphaCurve.js'
import { bindSinglePulse, pulseClock, validSingleLoop, type SingleLoop } from './singleParticleLoop.js'
import type { AlphaSegments } from './attachmentAlphaCurve.js'
import { bindSpriteMotion, nativeSpriteBasis, validSpriteMotion, type SpriteMotion } from './singleSpriteMotion.js'
import type { ParsedGltf } from '../sceneryAssembly.js'
import { isFuseBlendEdges, isParticleBlend, particleBlendState, particleBlendUniforms } from './particleBlending.js'
import type { ParticleBlend } from './particleBlending.js'
import { softParticleUniforms } from './softParticleShader.js'
import {
  MAX_SPRITE_ALPHA_RAMP_KEYS, MAX_SPRITE_COLOR_KEYS, MAX_SPRITE_FADE_KEYS, MAX_SPRITE_SIZE_KEYS,
  ambientSpriteFragment, ambientSpriteVertex,
} from './ambientSpriteShaders.js'

type Pair = [number, number]
type SizeKey = [number, number, number, number]
type Vec3 = [number, number, number]
type Vec4 = [number, number, number, number]
type Axis = 'camera' | 'x' | 'y' | 'z'
type Lod = { distances: number[]; active: boolean[] }

interface AmbientSprite {
  texture: number
  gradient?: { black: Vec4; middle: Vec4; white: Vec4; midpoint: number }
  frames: number[][]
  position: Vec3
  size: Pair
  axes: Axis
  blend: ParticleBlend
  duration: number
  life: number
  start: number
  end: number
  fps: number
  loopFrames: boolean
  blendFrames: boolean
  color: Vec3
  alpha: number | Pair[]
  pivot?: Pair
  offset?: number
  basis?: number[]
  emitterOffset?: Vec3
  ignoreWorldScale?: boolean
  softDepthSlope?: number
  mapFog?: boolean
  environmentFog?: true
  startEvent?: "battleStart"
  stopAt?: number
  effectCues?: EffectCues
  fuseBlendEdges?: [number, number]
  lod?: Lod
  nativeLife?: boolean
  sortOrigin?: Vec3
  fresnel?: Pair
  uvScale?: Pair
  uvScrollSpeed?: Pair
  uvClamp?: Pair
  stretchSpeed?: number
  singleLoop?: SingleLoop
  flow?: { texture: number; rect: Vec4; speed: number; strength: number; uvScale: Pair; uvSpeed: Pair }
  noise?: { texture: number; rect: Vec4; speed: Pair; strength: number; offset?: Pair; strengthCurve?: AlphaSegments }
  mask?: { texture: number; rect: Vec4 }
  randomFrameOnStart?: boolean
  randomFrameSeed?: number
  rotation?: number
  nativeRotation?: Vec3
  playOnce?: boolean
  repeatCount?: number
  prewarm?: number
  alphaRamp?: SizeKey[]
  alphaSegments?: AlphaSegments
  frameSpeed?: AlphaSegments
  alphaSteps?: number
  sizeRamp?: [SizeKey[], SizeKey[]]
  colorRamp?: [number, number, number, number][]
  follow?: SpriteMotion | { schema?: undefined; step: number; keys: Vec3[] }
  curveBudgetDropped?: string[]
}

const axes = { camera: 0, x: 1, y: 2, z: 3 }
const vector = (v: unknown, length: number) => Array.isArray(v) && v.length === length && v.every(Number.isFinite)
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const ramp = (keys: unknown, maxKeys = 64): keys is SizeKey[] =>
  Array.isArray(keys) && keys.length >= 1 && keys.length <= maxKeys
    && keys.every((key, i) => vector(key, 4) && (i === 0 || key[0] > keys[i - 1][0]))

function rampUniform(keys: SizeKey[] | undefined, maxKeys: number) {
  if (!keys?.length) return []
  const filled = keys.map(key => new THREE.Vector4(...key))
  const last = filled[filled.length - 1]
  while (filled.length < maxKeys) filled.push(last.clone())
  return filled
}

function fadeUniform(curve: Pair[]) {
  const filled = curve.map(([t, value]) => new THREE.Vector2(t, value))
  const last = filled[filled.length - 1]
  while (filled.length < MAX_SPRITE_FADE_KEYS) filled.push(last.clone())
  return filled
}

const MAX_VERTEX_UNIFORM_VECTORS = 256
// Matrices, camera/log-depth/soft-particle scalars and base sprite scalars.
const VERTEX_UNIFORM_RESERVE = 64
const OPTIONAL_CURVES = ['frameSpeed', 'alphaSegments', 'colorRamp', 'alphaRamp', 'sizeRamp'] as const

function vertexArrayVectors(p: AmbientSprite, sizeCapacity: number): number {
  let vectors = MAX_SPRITE_FADE_KEYS
  if (p.sizeRamp) vectors += sizeCapacity * 2
  if (p.alphaRamp) vectors += MAX_SPRITE_ALPHA_RAMP_KEYS
  if (p.colorRamp) vectors += MAX_SPRITE_COLOR_KEYS
  if (p.alphaSegments) {
    // GLSL ES packs a one-dimensional scalar array by column, so each hold
    // entry spends a full uniform row; do not divide by four.
    vectors += p.alphaSegments.keys.length * 2
  }
  if (p.frameSpeed) vectors += p.frameSpeed.keys.length * 2
  return vectors
}

function dropCurve(p: AmbientSprite, key: typeof OPTIONAL_CURVES[number]): boolean {
  if (p[key] === undefined) return false
  switch (key) {
    case 'frameSpeed': p.frameSpeed = undefined; break
    case 'alphaSegments': p.alphaSegments = undefined; break
    case 'colorRamp': p.colorRamp = undefined; break
    case 'alphaRamp': p.alphaRamp = undefined; break
    case 'sizeRamp': p.sizeRamp = undefined; break
  }
  return true
}

function fitVertexBudget(p: AmbientSprite) {
  const fits = (row: AmbientSprite, capacity: number) =>
    vertexArrayVectors(row, capacity) + VERTEX_UNIFORM_RESERVE <= MAX_VERTEX_UNIFORM_VECTORS
  if (fits(p, MAX_SPRITE_SIZE_KEYS)) return { sprite: p, sizeCapacity: MAX_SPRITE_SIZE_KEYS }
  // Minigun needs 59 alpha keys but only 6/1 size keys. Use one compact
  // shader variant for short ramps before giving up an authored curve.
  const compact = 8
  const sizeCapacity = p.sizeRamp?.every(keys => keys.length <= compact) ? compact : MAX_SPRITE_SIZE_KEYS
  // Only combinations that cannot fit even with frame data in a texture are
  // degraded. Frame speed and segmented alpha go first because both have a
  // scalar-alpha fallback; size and colour curves stay as long as possible.
  const fit = { ...p }
  const dropped: string[] = []
  for (const key of OPTIONAL_CURVES) {
    if (fits(fit, sizeCapacity)) break
    if (dropCurve(fit, key)) dropped.push(key)
  }
  if (dropped.length) fit.curveBudgetDropped = dropped
  return { sprite: fit, sizeCapacity }
}

function ambientSprite(value: unknown): value is AmbientSprite {
  if (!value || typeof value !== 'object') return false
  const p = value as AmbientSprite
  return Number.isSafeInteger(p.texture) && p.texture >= 0
    && Array.isArray(p.frames) && p.frames.length > 0 && p.frames.length <= 64
    && p.frames.every((f) => vector(f, 8))
    && vector(p.position, 3) && vector(p.size, 2) && p.size.every((v) => v > 0)
    && Object.prototype.hasOwnProperty.call(axes, p.axes)
    && isParticleBlend(p.blend) && vector(p.color, 3)
    && [p.duration, p.life, p.start, p.end, p.fps].every(finite)
    && p.duration > 0 && p.life > 0 && p.start >= 0 && p.end > p.start && p.fps >= 0
    && typeof p.loopFrames === 'boolean' && typeof p.blendFrames === 'boolean'
    && (finite(p.alpha) || (Array.isArray(p.alpha) && p.alpha.length > 0
      && p.alpha.length <= 16 && p.alpha.every((k) => vector(k, 2))))
    && (p.nativeLife === undefined || typeof p.nativeLife === 'boolean')
    && (p.sortOrigin === undefined || (p.nativeLife === true && vector(p.sortOrigin, 3)))
    && (p.fresnel === undefined || (vector(p.fresnel, 2)
      && p.fresnel[0] >= 0 && p.fresnel[0] <= 1 && p.fresnel[1] > 0))
    && (p.uvScale === undefined || (p.flow === undefined && vector(p.uvScale, 2)))
    && (p.uvScrollSpeed === undefined || (p.flow === undefined && vector(p.uvScrollSpeed, 2)))
    && (p.uvClamp === undefined || (p.flow === undefined && vector(p.uvClamp, 2) && p.uvClamp.every(v => v === 0 || v === 1)))
    && (p.stretchSpeed === undefined || (p.nativeLife === true && p.axes === 'z' && !!p.nativeRotation && !!p.basis
      && finite(p.stretchSpeed) && p.stretchSpeed >= 0))
    && (p.singleLoop === undefined || (p.nativeLife === true && validSingleLoop(p)))
    && (p.flow === undefined || (Number.isSafeInteger(p.flow.texture) && p.flow.texture >= 0
      && vector(p.flow.rect, 4) && finite(p.flow.speed) && finite(p.flow.strength)
      && vector(p.flow.uvScale, 2) && vector(p.flow.uvSpeed, 2)))
    && (p.noise === undefined || (Number.isSafeInteger(p.noise.texture) && p.noise.texture >= 0
      && vector(p.noise.rect, 4) && vector(p.noise.speed, 2) && finite(p.noise.strength)
      && (p.noise.offset === undefined || vector(p.noise.offset, 2))
      && (p.noise.strengthCurve === undefined || validAlphaSegments(p.noise.strengthCurve))))
    && (p.mask === undefined || (Number.isSafeInteger(p.mask.texture) && p.mask.texture >= 0
      && vector(p.mask.rect, 4)))
    && (p.rotation === undefined || finite(p.rotation))
    && (p.nativeRotation === undefined || vector(p.nativeRotation, 3))
    && (p.prewarm === undefined || (Number.isFinite(p.prewarm) && p.prewarm >= 0))
    && (p.repeatCount === undefined || (Number.isSafeInteger(p.repeatCount) && p.repeatCount > 0))
    && (p.playOnce === undefined || typeof p.playOnce === 'boolean')
    && (p.alphaSegments === undefined || validAlphaSegments(p.alphaSegments))
    && (p.frameSpeed === undefined || (validAlphaSegments(p.frameSpeed) && p.frameSpeed.keys.every(key => key[1] >= 0)))
    && (p.alphaRamp === undefined || (ramp(p.alphaRamp, 8) && Number.isInteger(p.alphaSteps)
      && p.alphaSteps! >= 0 && p.alphaSteps! < 1 << (p.alphaRamp.length - 1)))
    && (p.randomFrameOnStart === undefined || typeof p.randomFrameOnStart === 'boolean')
    && (!p.randomFrameOnStart || (Number.isSafeInteger(p.randomFrameSeed) && p.randomFrameSeed! >= 0))
    && (p.sizeRamp === undefined || (Array.isArray(p.sizeRamp) && p.sizeRamp.length === 2
      && p.sizeRamp.every((keys) => ramp(keys))))
    && (p.colorRamp === undefined || (Array.isArray(p.colorRamp) && p.colorRamp.length > 0
      && p.colorRamp.length <= 24 && p.colorRamp.every((key, i) =>
        vector(key, 4) && (i === 0 || key[0] > p.colorRamp![i - 1][0]))))
    && (p.follow === undefined || (p.follow?.schema === 2
      ? p.nativeLife === true && !!p.nativeRotation && !p.singleLoop && p.stretchSpeed === undefined
        && validSpriteMotion(p.follow, p)
      : p.follow && p.follow.schema === undefined && Number.isFinite(p.follow.step) && p.follow.step > 0
      && Array.isArray(p.follow.keys) && p.follow.keys.length >= 2 && p.follow.keys.length <= 361
      && p.follow.keys.every(key => vector(key, 3))))
    && (p.pivot === undefined || vector(p.pivot, 2))
    && (p.offset === undefined || (finite(p.offset) && p.offset >= 0))
    && (p.emitterOffset === undefined || (p.ignoreWorldScale === true && vector(p.emitterOffset, 3)))
    && (p.ignoreWorldScale === undefined || typeof p.ignoreWorldScale === 'boolean')
    && (p.fuseBlendEdges === undefined || (p.blend === 'fuse-add' && isFuseBlendEdges(p.fuseBlendEdges)))
    && (p.mapFog === undefined || typeof p.mapFog === 'boolean')
    && (p.environmentFog === undefined || p.environmentFog === true)
    && validEffectCues(p)
    && (p.stopAt === undefined || (p.startEvent === "battleStart" && finite(p.stopAt) && p.stopAt > (p.offset ?? 0)))
    && (p.startEvent === undefined || p.startEvent === "battleStart")
    && (p.softDepthSlope === undefined || (finite(p.softDepthSlope) && p.softDepthSlope > 0))
    && (p.basis === undefined || vector(p.basis, 4))
    && (p.lod === undefined || (!!p.lod && vector(p.lod.distances, 4)
      && Array.isArray(p.lod.active) && p.lod.active.length === 4
      && p.lod.active.every((active) => typeof active === 'boolean')))
}

function rgba(value: unknown): value is Vec4 {
  return Array.isArray(value) && value.length === 4
    && [0, 1, 2, 3].every(i => finite(value[i]) && value[i] >= 0 && value[i] <= 1 && Number.isInteger(value[i] * 255))
}

// Compare the paired GLB records without depending on JSON key order.
function samePlaneValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key)
    && samePlaneValue(Reflect.get(a, key), Reflect.get(b, key)))
}

// Gradient sprites have their own versioned envelope. A missing or malformed
// ramp must never be drawn as the original grayscale atlas on an older path.
export function gradientSprites(data: unknown): AmbientSprite[] | null {
  if (data === undefined) return []
  const envelope = data as { schema?: number; layers?: unknown[] }
  const rows = envelope?.layers
  if (envelope?.schema !== 1 || !Array.isArray(rows) || !rows.length || rows.length > 64) return null
  const accepted: AmbientSprite[] = []
  if (rows.length % 2) return null
  for (const [i, row] of rows.entries()) {
    const p = row as AmbientSprite
    if (!p?.gradient || p.flow !== undefined || p.noise !== undefined || p.mask !== undefined
        || p.nativeLife !== true || p.ignoreWorldScale !== true || !p.nativeRotation || !p.basis
        || p.blend !== 'additive' || !p.softDepthSlope || !p.fresnel || p.fps !== 0
        || p.loopFrames || p.blendFrames || p.frames?.length !== 1 || p.axes !== (i % 2 ? 'z' : 'x')
        || !Array.isArray(p.alpha) || p.alpha.length !== 1 || p.alpha[0]?.[0] !== 0
        || !finite(p.alpha[0][1]) || p.alpha[0][1] < 0 || p.alpha[0][1] > 1
        || p.start !== 0 || !finite(p.prewarm) || p.life > p.prewarm || p.prewarm >= p.duration || p.duration > p.end
        || !p.lod || !p.emitterOffset || !p.sortOrigin || p.singleLoop !== undefined || p.follow !== undefined
        || p.stretchSpeed !== undefined || p.startEvent !== undefined || p.effectCues !== undefined
        || !Array.isArray(p.frames[0]) || !ambientSprite(p)) return null
    if (i % 2 && !samePlaneValue(accepted[i - 1], { ...p, axes: 'x' })) return null
    const [u, v, width, height, x, y, sx, sy] = p.frames[0]
    if (!(0 <= u && u < u + width && u + width <= 1 && 0 <= v && v < v + height && v + height <= 1)
        || x !== 0 || y !== 0 || sx !== 1 || sy !== 1) return null
    const { black, middle, white, midpoint } = p.gradient
    if (!rgba(black) || !rgba(middle) || !rgba(white) || !finite(midpoint) || midpoint < .001 || midpoint > .999) return null
    accepted.push(p)
  }
  return accepted
}

export function makeSpriteMaterial(p0: AmbientSprite, texture: THREE.Texture,
  flowTexture?: THREE.Texture | null, noiseTexture?: THREE.Texture | null,
  maskTexture?: THREE.Texture | null): THREE.ShaderMaterial {
  const { sprite: p, sizeCapacity } = fitVertexBudget(p0)
  const curve: Array<[number, number]> = Array.isArray(p.alpha) ? p.alpha : [[0, p.alpha]]
  const frameValues = new Float32Array(64 * 2 * 4)
  p.frames.forEach((frame, index) => {
    frameValues.set(frame.slice(0, 4), index * 4)
    frameValues.set(frame.slice(4, 8), 64 * 4 + index * 4)
  })
  const frameData = new THREE.DataTexture(frameValues, 64, 2, THREE.RGBAFormat, THREE.FloatType)
  frameData.minFilter = THREE.NearestFilter
  frameData.magFilter = THREE.NearestFilter
  frameData.generateMipmaps = false
  frameData.needsUpdate = true
  texture.colorSpace = THREE.NoColorSpace
  const material = new THREE.ShaderMaterial({
    defines: {
      SOFT_PARTICLES: p.softDepthSlope === undefined ? 0 : 1,
      NATIVE_LIFE: p.nativeLife ? 1 : 0, COLOR_KEYS: p.colorRamp?.length ? 1 : 0,
      DISPLAY_LOD: p.lod ? 1 : 0,
      FRESNEL_ALPHA: p.fresnel ? 1 : 0, RANDOM_FRAME: p.randomFrameOnStart ? 1 : 0,
      SIZE_KEYS: p.sizeRamp ? 8 : 0, ALPHA_RAMP: p.alphaRamp ? 1 : 0,
      SPRITE_FLOW: p.flow && flowTexture ? 1 : 0, SPRITE_NOISE: p.noise && noiseTexture ? 1 : 0,
      SPRITE_UV: p.flow || p.uvScale || p.uvScrollSpeed ? 1 : 0,
      STRETCH_SINGLE: p.stretchSpeed !== undefined ? 1 : 0,
      SINGLE_LOOP: p.singleLoop ? 1 : 0, SPRITE_TIMELINE: p.follow?.schema === 2 ? 1 : 0,
      SPRITE_MASK: p.mask && maskTexture ? 1 : 0, SPRITE_GRADIENT: p.gradient ? 1 : 0,
      ALPHA_SEGMENTS: p.alphaSegments?.keys.length ?? 0,
      NATIVE_ROTATION: p.nativeRotation ? 1 : 0, PLAY_ONCE: p.playOnce ? 1 : 0,
      FRAME_SPEED_KEYS: p.frameSpeed?.keys.length ?? 0,
      IGNORE_WORLD_SCALE: p.ignoreWorldScale ? 1 : 0,
    },
    uniforms: {
      ...softParticleUniforms(p.softDepthSlope),
      ...(p.gradient ? {
        uGradientBlack: { value: new THREE.Vector4(...p.gradient.black) },
        uGradientMiddle: { value: new THREE.Vector4(...p.gradient.middle) },
        uGradientWhite: { value: new THREE.Vector4(...p.gradient.white) },
        uGradientMidpoint: { value: p.gradient.midpoint },
      } : {}),
      ...alphaSegmentUniforms(p.alphaSegments),
      ...spriteSegmentUniforms('Noise', p.noise?.strengthCurve),
      ...(p.frameSpeed ? {
        uFrameSpeed: { value: p.frameSpeed.keys.map(key => new THREE.Vector4(...key)) },
        uFrameSpeedHold: { value: p.frameSpeed.hold },
      } : {}),
      ...particleBlendUniforms(p.blend, p.fuseBlendEdges),
      uTime: { value: 0 },
      uEmitterOffset: { value: new THREE.Vector3(...(p.emitterOffset ?? [0, 0, 0])) },
      uFollowOffset: { value: new THREE.Vector3() },
      uSpriteBirth: { value: new THREE.Vector2(-1, 0) },
      uSprite: { value: texture },
      uFlow: { value: flowTexture ?? null },
      uFlowRect: { value: new THREE.Vector4(...(p.flow?.rect ?? [0, 0, 1, 1])) },
      uFlowRateAndStrength: { value: new THREE.Vector2(p.flow?.speed ?? 0, p.flow?.strength ?? 0) },
      uFlowUvScale: { value: new THREE.Vector2(...(p.flow?.uvScale ?? p.uvScale ?? [1, 1])) },
      uFlowUvSpeed: { value: new THREE.Vector2(...(p.flow?.uvSpeed ?? p.uvScrollSpeed ?? [0, 0])) },
      uUvClamp: { value: new THREE.Vector2(...(p.uvClamp ?? [0, 0])) },
      uStretchSpeed: { value: p.stretchSpeed ?? 0 },
      uPulse: { value: pulseClock(p) },
      uNoise: { value: noiseTexture ?? null },
      uNoiseRect: { value: new THREE.Vector4(...(p.noise?.rect ?? [0, 0, 1, 1])) },
      uNoiseSpeed: { value: new THREE.Vector2(...(p.noise?.speed ?? [0, 0])) },
      uNoiseOffset: { value: new THREE.Vector2(...(p.noise?.offset ?? [0, 0])) },
      uNoiseStrength: { value: p.noise?.strength ?? 0 },
      uMask: { value: maskTexture ?? null },
      uMaskRect: { value: new THREE.Vector4(...(p.mask?.rect ?? [0, 0, 1, 1])) },
      uSize: { value: new THREE.Vector2(...p.size) },
      uFresnel: { value: new THREE.Vector2(...(p.fresnel ?? [0, 1])) },
      uSizeRampX: { value: rampUniform(p.sizeRamp?.[0], sizeCapacity) },
      uSizeRampY: { value: rampUniform(p.sizeRamp?.[1], sizeCapacity) },
      uSizeRampXCount: { value: p.sizeRamp?.[0].length ?? 0 },
      uSizeRampYCount: { value: p.sizeRamp?.[1].length ?? 0 },
      uAlphaRamp: { value: rampUniform(p.alphaRamp, MAX_SPRITE_ALPHA_RAMP_KEYS) },
      uAlphaRampCount: { value: p.alphaRamp?.length ?? 0 },
      uAlphaSteps: { value: p.alphaSteps ?? 0 },
      uFrameSeed: { value: p.randomFrameSeed ?? 0 },
      uRotation: { value: p.rotation ?? 0 },
      uNativeBasis: { value: nativeSpriteBasis(p.axes, p.nativeRotation ?? [0, 0, 0]) },
      uPivot: { value: new THREE.Vector2(...(p.pivot ?? [0, 0])) },
      uColor: { value: new THREE.Vector3(...p.color) },
      uColorRamp: { value: rampUniform(p.colorRamp, MAX_SPRITE_COLOR_KEYS) },
      uColorRampCount: { value: p.colorRamp?.length ?? 0 },
      uFrameData: { value: frameData },
      uFrameCount: { value: p.frames.length },
      uAlpha: { value: fadeUniform(curve) },
      uAlphaCount: { value: curve.length },
      uDuration: { value: p.duration },
      uRepeatCount: { value: p.repeatCount ?? 0 },
      uPrewarm: { value: p.prewarm ?? 0 },
      uLife: { value: p.life },
      uStopAt: { value: p.stopAt ?? -1 },
      uOffset: { value: p.offset ?? 0 },
      uInterval: { value: new THREE.Vector2(p.start, p.end) },
      uFps: { value: p.fps },
      uLoopFrames: { value: Number(p.loopFrames) },
      uBlendFrames: { value: Number(p.blendFrames) },
      uAxis: { value: axes[p.axes] },
      uLodDistances: { value: new THREE.Vector4(...(p.lod?.distances ?? [0, 0, 0, 0])) },
      uLodMask: { value: new THREE.Vector4(...(p.lod?.active.map(Number) ?? [1, 1, 1, 1])) },
    },
    vertexShader: ambientSpriteVertex(sizeCapacity),
    fragmentShader: ambientSpriteFragment(p.blend, p.noise?.strengthCurve),
    ...particleBlendState(p.blend),
    userData: { mapFog: p.mapFog, environmentFog: p.environmentFog, curveBudgetDropped: p.curveBudgetDropped },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
  if (p.singleLoop) bindSinglePulse(material)
  return material
}

export interface AmbientSpriteBuildOptions {
  gradients?: readonly AmbientSprite[]
  stale?: () => boolean
  onProgress?: () => void
}

function disposeBuiltSprites(group: THREE.Group, materials: THREE.ShaderMaterial[]) {
  for (const child of group.children) (child as THREE.Mesh).geometry?.dispose()
  for (const material of materials) {
    const frameData = material.uniforms.uFrameData?.value
    if (frameData instanceof THREE.Texture) frameData.dispose()
    material.dispose()
  }
  group.clear()
  materials.length = 0
}

export async function buildAmbientSprites(
  gltf: ParsedGltf,
  activeVariant: string | null = null,
  options: AmbientSpriteBuildOptions = {},
) {
  const entries: unknown = gltf.scene.userData.ambientSprites
  const group = new THREE.Group()
  group.name = 'AmbientSprites'
  const materials: THREE.ShaderMaterial[] = []
  const parser = gltf.parser
  if (!parser || options.stale?.()) return { group, materials }
  const validEntries = (Array.isArray(entries) ? entries : []).filter((entry): entry is AmbientSprite =>
    entry?.gradient === undefined && matchesMapVariant(entry, activeVariant) && ambientSprite(entry))
  if (options.gradients) validEntries.push(...options.gradients)
  const loadTexture = particleTextureLoader(gltf.scene, parser)
  const linearViews = new Map<THREE.Texture, THREE.Texture>()
  for (const entry of validEntries) {
    loadTexture(entry.texture)
    if (entry.flow) loadTexture(entry.flow.texture)
    if (entry.noise) loadTexture(entry.noise.texture)
    if (entry.mask) loadTexture(entry.mask.texture)
  }
  for (const entry of validEntries) {
    if (options.stale?.()) {
      disposeBuiltSprites(group, materials)
      return { group, materials }
    }
    const [texture, flow, noise, mask] = await Promise.all([
      loadTexture(entry.texture),
      entry.flow ? loadTexture(entry.flow.texture) : null,
      entry.noise ? loadTexture(entry.noise.texture) : null,
      entry.mask ? loadTexture(entry.mask.texture) : null,
    ])
    if (options.stale?.()) {
      disposeBuiltSprites(group, materials)
      return { group, materials }
    }
    if (!texture || (entry.flow && !flow) || (entry.noise && !noise) || (entry.mask && !mask)) continue
    let material: THREE.ShaderMaterial | undefined
    let geometry: THREE.PlaneGeometry | undefined
    try {
      if (entry.gradient && (!(texture instanceof THREE.Texture)
          || !linearParticleSampler(texture, THREE.ClampToEdgeWrapping))) continue
      // An ordinary sprite can share this atlas with another scene. Keep
      // the original color space intact for later gradient validation.
      if (texture instanceof THREE.Texture && texture.colorSpace !== THREE.NoColorSpace && !linearViews.has(texture)) {
        const view = texture.clone()
        view.colorSpace = THREE.NoColorSpace
        registerTextureDependency(gltf.scene, view)
        linearViews.set(texture, view)
      }
      material = makeSpriteMaterial(entry, linearViews.get(texture) ?? texture, flow, noise, mask)
      material.userData.startEvent = entry.startEvent
      bindEffectCues(material, entry)
      geometry = new THREE.PlaneGeometry()
      const mesh = new THREE.Mesh(geometry, material)
      mesh.position.set(...entry.position)
      if (entry.basis) mesh.quaternion.fromArray(entry.basis)
      if (entry.follow?.schema === 2) {
        mesh.onBeforeRender = bindSpriteMotion(material, entry, entry.follow)
      } else if (entry.follow) {
        const { step, keys } = entry.follow
        const { uTime, uOffset, uPrewarm, uFollowOffset } = material.uniforms
        mesh.onBeforeRender = () => {
          const elapsed = Math.max(0, uTime.value - uOffset.value) + uPrewarm.value
          const age = entry.playOnce ? elapsed : elapsed % entry.duration
          const f = Math.min(age / step, keys.length - 1)
          const i = Math.floor(f)
          const a = keys[i]
          const b = keys[Math.min(i + 1, keys.length - 1)]
          uFollowOffset.value.set(THREE.MathUtils.lerp(a[0], b[0], f - i),
            THREE.MathUtils.lerp(a[1], b[1], f - i), THREE.MathUtils.lerp(a[2], b[2], f - i))
          material!.uniformsNeedUpdate = true
        }
      }
      if (entry.sortOrigin) mesh.userData.attachmentParticleSortOrigin = new THREE.Vector3().fromArray(entry.sortOrigin)
      // The vertex shader owns the trimmed sprite size and orientation.
      mesh.frustumCulled = false
      group.add(mesh)
      materials.push(material)
      options.onProgress?.()
    } catch {
      geometry?.dispose()
      const frameData = material?.uniforms.uFrameData?.value
      if (frameData instanceof THREE.Texture) frameData.dispose()
      material?.dispose()
    }
  }
  return { group, materials }
}
