import { attachmentMeshParticleVertex, attachmentMeshParticleFragment } from './attachmentMeshParticleShaders.js'
import * as THREE from 'three'
import { bindEffectCues, validEffectCues, type EffectCues } from '../playback/mapEffectClock.js'
import { sparseMeshRows, sparseSamplers, bindSparseMesh, type SparseMesh } from './sparseMesh.js'
import { detachedMeshRows } from './detachedMeshAdapter.js'
import { detachedMeshGeometry } from './detachedMeshSchema.js'
import { linearParticleSampler } from '../playback/particleTextures.js'
import { bindDetachedMeshMotion, detachedMeshBirths, detachedMeshSlots, type DetachedMeshMotion } from './detachedMeshMotion.js'
import { registerSoftParticleClock } from '../particleDepth.js'
import { createParticleBirthClock } from '../playback/particleTimeline.js'
import { bindMeshTimeline, validMeshTimeline, type MeshTimeline } from './meshParticleTimeline.js'
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { registerTextureDependency } from '../materialDispose.js'
import { particleBlendState } from '../playback/particleBlending.js'
import { alphaSegmentUniforms, validAlphaSegments, type AlphaSegments } from '../playback/attachmentAlphaCurve.js'
import { bindSinglePulse, pulseAge, pulseClock, validSingleLoop, type SingleLoop } from '../playback/singleParticleLoop.js'
import { softParticleUniforms } from '../playback/softParticleShader.js'
import { applyNativeParticleAtlas, isNativeParticleAtlas, nativeParticleAtlasUniforms, type NativeParticleAtlas } from './nativeParticleAtlas.js'

type Vec3 = [number, number, number]
type Vec4 = [number, number, number, number]
type VertexAnimation = {
  texture: number
  frames: Vec4[]
  overLife: AlphaSegments
  masked: boolean
  scale: number[]
  speed: number[]
  randomFrameOnStart: boolean
}
export type MeshParticle = {
  sparse?: SparseMesh
  detached?: DetachedMeshMotion
  name: string
  mesh: number
  texture: number
  matrix: number[]
  sortOrigin?: Vec3
  rect: Vec4
  single?: boolean
  singleLoop?: SingleLoop
  fps?: number
  loopFrames?: boolean
  nativeAtlas?: NativeParticleAtlas
  blendFrames?: boolean
  frames?: Vec4[]
  mask?: { texture: number; frames: Vec4[]; scale?: number[] }
  noise?: { texture: number; rect: Vec4; frames?: Vec4[]; speed: number[]; strength: number }
  vertexAnimation?: VertexAnimation
  vertexBirth?: { amplitude: number; maskScaleVariation: number[]; frameSeed: number }
  uvScale?: number[]
  softDepthSlope?: number
  environmentFog?: true
  doubleSided?: boolean
  backSide?: boolean
  vertexColors?: boolean
  fresnel?: number[]
  ignoreWorldScale?: boolean
  worldFacing?: boolean
  alphaSegments?: AlphaSegments
  fixedBasis?: number[]
  flow?: { texture: number; rect: Vec4; speed: number; strength: number; uvScale: number[]; uvSpeed: number[] }
  color: Vec3
  alphaRamp: Vec4[]
  alphaSteps: number
  rate: number
  life: number
  lifeVariation?: number
  start: number
  end: number
  duration: number
  offset: number
  startEvent?: 'battleStart'
  stopAt?: number
  effectCues?: EffectCues
  playOnce: boolean
  repeatCount?: number
  prewarm?: number
  motion?: MeshTimeline | { schema?: undefined; step: number; keys: number[][]; facing: number[] | null }
  blend: 'additive' | 'premultiplied' | 'alpha' | 'rgb-add'
  lod?: { distances: Vec4; active: [boolean, boolean, boolean, boolean] }
}

const vector = (value: unknown, length: number): value is number[] =>
  Array.isArray(value) && value.length === length && value.every(Number.isFinite)

function meshBirthSlots(p: MeshParticle) {
  const seconds = Math.min(p.life + (p.lifeVariation ?? 0), Math.min(p.end, p.duration) - p.start)
  return Math.ceil(p.rate * seconds)
}

function validTimelineLayer(p: MeshParticle, m: MeshTimeline) {
  if (m.erosion !== undefined && (p.blend !== 'alpha' || p.blendFrames || p.vertexColors || p.fresnel
      || p.mask || p.noise || p.flow || p.environmentFog || m.uvScale || m.uvScrollSpeed
      || (p.uvScale !== undefined && !(p.uvScale?.[0] === 1 && p.uvScale?.[1] === 1)))) return false
  return p.single === true && !p.singleLoop && !p.nativeAtlas && !p.vertexAnimation && !p.fixedBasis
    && p.lifeVariation === undefined && p.ignoreWorldScale === true
    && (p.blendFrames === undefined || typeof p.blendFrames === 'boolean')
    && typeof p.backSide === 'boolean' && !(p.backSide && p.doubleSided)
    && Boolean(m.noise) === Boolean(p.noise) && (!(m.maskUvScale || m.maskUvScrollSpeed) || !!p.mask)
    && validMeshTimeline(m, p)
}

function validMotion(p: MeshParticle) {
  const m = p.motion
  if (m?.schema === 2) return validTimelineLayer(p, m)
  if (p.backSide !== undefined || p.blend === 'rgb-add') return false
  if (m === undefined) return true
  if (!m || typeof m !== 'object' || 'erosion' in m || 'erosionAcceleration' in m) return false
  return m.schema === undefined && Number.isFinite(m.step) && m.step > 0
    && Array.isArray(m.keys) && m.keys.length >= 2 && m.keys.length <= 361
    && [9, 13].includes(m.keys[0]?.length)
    && m.keys.every(key => vector(key, m.keys[0].length))
    && (m.facing === null || vector(m.facing, 9))
}

function isMeshParticle(value: unknown): value is MeshParticle {
  if (!value || typeof value !== 'object') return false
  if ('detachedBurst' in value || 'detached' in value || 'sparse' in value) return false
  const p = value as MeshParticle
  return typeof p.name === 'string'
    && [p.mesh, p.texture, p.alphaSteps].every(n => Number.isSafeInteger(n) && n >= 0)
    && vector(p.matrix, 16) && vector(p.color, 3) && vector(p.rect, 4)
    && (p.sortOrigin === undefined || vector(p.sortOrigin, 3))
    && (p.single === undefined || typeof p.single === 'boolean')
    && (p.singleLoop === undefined || (p.single === true && !p.nativeAtlas && !p.vertexAnimation
      && validSingleLoop(p)))
    && (p.fps === undefined || (Number.isFinite(p.fps) && p.fps >= 0))
    && (p.frames === undefined || (Array.isArray(p.frames) && p.frames.length >= 1
      && p.frames.length <= 64 && p.frames.every(frame => vector(frame, 4))))
    && (p.nativeAtlas === undefined || (p.single === true && !p.flow && !p.mask && !p.noise
      && !p.vertexAnimation && isNativeParticleAtlas(p.nativeAtlas, p.frames?.length ?? 1)))
    && (p.fixedBasis === undefined || vector(p.fixedBasis, 9))
    && (p.flow === undefined || (p.flow && Number.isInteger(p.flow.texture) && p.flow.texture >= 0
      && vector(p.flow.rect, 4) && [p.flow.speed, p.flow.strength].every(Number.isFinite)
      && vector(p.flow.uvScale, 2) && vector(p.flow.uvSpeed, 2)))
    && (p.alphaSegments === undefined || validAlphaSegments(p.alphaSegments))
    && (p.uvScale === undefined || vector(p.uvScale, 2))
    && (p.vertexColors === undefined || typeof p.vertexColors === 'boolean')
    && (p.fresnel === undefined || (vector(p.fresnel, 2) && p.fresnel[0] >= 0 && p.fresnel[0] <= 1 && p.fresnel[1] > 0))
    && (p.environmentFog === undefined || p.environmentFog === true)
    && (p.softDepthSlope === undefined || (Number.isFinite(p.softDepthSlope) && p.softDepthSlope > 0))
    && (p.noise === undefined || (p.noise && Number.isInteger(p.noise.texture) && p.noise.texture >= 0
      && vector(p.noise.rect, 4) && vector(p.noise.speed, 2) && Number.isFinite(p.noise.strength)))
    && (p.vertexAnimation === undefined ? p.vertexBirth === undefined : (
      p.vertexAnimation && Number.isInteger(p.vertexAnimation.texture) && p.vertexAnimation.texture >= 0
      && Array.isArray(p.vertexAnimation.frames) && (p.vertexAnimation.frames.length === 1
        || p.vertexAnimation.frames.length === p.frames?.length)
      && p.vertexAnimation.frames.every(frame => vector(frame, 4))
      && validAlphaSegments(p.vertexAnimation.overLife)
      && typeof p.vertexAnimation.masked === 'boolean' && typeof p.vertexAnimation.randomFrameOnStart === 'boolean'
      && vector(p.vertexAnimation.scale, 2) && vector(p.vertexAnimation.speed, 2)
      && !!p.motion && !!p.vertexBirth && Number.isFinite(p.vertexBirth.amplitude)
      && vector(p.vertexBirth.maskScaleVariation, 2) && Number.isSafeInteger(p.vertexBirth.frameSeed)
      && p.vertexBirth.frameSeed >= 0 && p.vertexBirth.frameSeed <= 0xffffffff))
    && (p.noise?.frames === undefined || (!!p.vertexAnimation && Array.isArray(p.noise.frames)
      && p.noise.frames.length === p.frames?.length && p.noise.frames.every(frame => vector(frame, 4))))
    && (p.mask === undefined || (p.mask && Number.isInteger(p.mask.texture)
      && p.mask.texture >= 0 && Array.isArray(p.mask.frames)
      && (p.mask.frames.length === 1 || p.mask.frames.length === p.frames?.length)
      && p.mask.frames.every(frame => vector(frame, 4))
      && (p.mask.scale === undefined || vector(p.mask.scale, 2))))
    && [p.rate, p.life, p.start, p.end, p.duration, p.offset].every(Number.isFinite)
    && p.rate > 0 && p.life > 0 && p.duration > 0 && p.offset >= 0 && p.start >= 0 && p.start < p.end
    && (p.startEvent === undefined || p.startEvent === 'battleStart')
    && validEffectCues(p)
    && (p.stopAt === undefined || (p.startEvent === 'battleStart' && Number.isFinite(p.stopAt) && p.stopAt > p.offset))
    && (p.lifeVariation === undefined || (Number.isFinite(p.lifeVariation) && p.lifeVariation >= 0
      && p.single === false && !p.motion && meshBirthSlots(p) > 0 && meshBirthSlots(p) <= 64))
    && (p.prewarm === undefined || (Number.isFinite(p.prewarm) && p.prewarm >= 0))
    && (p.repeatCount === undefined || (Number.isSafeInteger(p.repeatCount) && p.repeatCount > 0))
    && typeof p.playOnce === 'boolean' && ['additive', 'premultiplied', 'alpha', 'rgb-add'].includes(p.blend)
    && validMotion(p)
    && Array.isArray(p.alphaRamp) && p.alphaRamp.length > 0 && p.alphaRamp.length <= 64
    && p.alphaSteps < 2 ** (p.alphaRamp.length - 1)
    && p.alphaRamp.every((key, index) => vector(key, 4) && (index === 0 || p.alphaRamp[index - 1][0] < key[0]))
    && (p.lod === undefined || (p.lod && vector(p.lod.distances, 4)
      && Array.isArray(p.lod.active) && p.lod.active.length === 4 && p.lod.active.every(v => typeof v === 'boolean')))
}

export function makeMeshParticleMaterial(p: MeshParticle, texture: THREE.Texture, mask: THREE.Texture | null = null,
  flow: THREE.Texture | null = null, noise: THREE.Texture | null = null,
  vertexTexture: THREE.Texture | null = null, slot = 0) {
  // Decode on the CPU: shader integer masks would truncate authored holds after 32 bits.
  const opacity = p.alphaSegments ?? {
    keys: p.alphaRamp,
    hold: p.alphaRamp.map((_, i) => Math.floor(p.alphaSteps / 2 ** i) % 2),
  }
  const frames = (p.frames ?? [p.rect]).map(rect => new THREE.Vector4(...rect))
  const erosion = p.motion?.schema === 2 && p.motion.erosion ? p.motion : undefined
  const material = new THREE.ShaderMaterial({
    name: 'AttachmentMeshParticle',
    defines: {
      MAP_MESH_BIRTHS: p.lifeVariation !== undefined ? 1 : 0,
      ALPHA_SEGMENTS: opacity.keys.length,
      MESH_NOISE: p.noise && noise ? 1 : 0,
      MESH_VERTEX_ANIMATION: p.vertexAnimation && vertexTexture ? 1 : 0,
      MESH_VERTEX_ANIMATION_MASK: p.vertexAnimation?.masked ? 1 : 0,
      MESH_VERTEX_COLOR: p.vertexColors ? 1 : 0,
      MESH_FRESNEL: p.fresnel ? 1 : 0,
      MESH_NO_SCALE: p.ignoreWorldScale ? 1 : 0,
      MESH_WORLD_FACING: p.worldFacing ? 1 : 0,
      SOFT_PARTICLES: p.softDepthSlope === undefined ? 0 : 1,
      MESH_MOTION: p.motion || p.detached || p.sparse ? 1 : 0,
      MESH_TIMELINE: p.motion?.schema === 2 || p.detached || p.sparse ? 1 : 0,
      MESH_SPARSE: p.sparse ? 1 : 0,
      MESH_DETACHED_BURST: p.detached ? 1 : 0,
      MESH_EROSION: erosion ? 1 : 0,
      MESH_FIXED_BASIS: p.fixedBasis ? 1 : 0,
      MESH_FLOW: p.flow && flow ? 1 : 0,
      MESH_NATIVE_ATLAS: p.nativeAtlas && flow ? 1 : 0,
      MESH_NATIVE_MASK: p.nativeAtlas?.maskTexture !== undefined && mask ? 1 : 0,
      MESH_CAMERA_FACING: p.motion?.facing === null ? 1 : 0,
      FRAME_COUNT: frames.length,
      SINGLE_LOOP: p.singleLoop ? 1 : 0,
      SINGLE_MESH_PARTICLE: p.single ? 1 : 0,
      MASK_FRAMES: mask ? p.mask?.frames.length ?? 0 : 0,
      MESH_PREMULTIPLIED: p.blend === 'premultiplied' ? 1 : 0,
      PLAY_ONCE: p.playOnce ? 1 : 0,
    },
    uniforms: {
      ...alphaSegmentUniforms(opacity),
      ...softParticleUniforms(p.softDepthSlope),
      ...(p.nativeAtlas ? nativeParticleAtlasUniforms() : {}),
      uSprite: { value: texture },
      uFresnel: { value: new THREE.Vector2().fromArray(p.fresnel ?? [0, 1]) },
      uMeshUvScale: { value: new THREE.Vector2().fromArray(p.uvScale ?? [1, 1]) },
      uMaskUvScale: { value: new THREE.Vector2().fromArray(p.mask?.scale ?? [1, 1]) },
      uUvMotion: { value: new THREE.Vector4() },
      uVertexTexture: { value: vertexTexture },
      uVertexRect: { value: new THREE.Vector4() },
      uVertexAmplitude: { value: 0 },
      uVertexFrame: { value: 0 },
      uNoise: { value: noise },
      uNoiseRect: { value: new THREE.Vector4(...(p.noise?.rect ?? [0, 0, 1, 1])) },
      uMeshTimeline: { value: new THREE.Vector3(-1, 1, 0) },
      ...(erosion ? { uMeshErosion: { value: new THREE.Vector2(0, erosion.erosionAcceleration) } } : {}),
      uNoiseOffset: { value: new THREE.Vector2() },
      uNoiseSpeed: { value: new THREE.Vector2().fromArray(p.noise?.speed ?? [0, 0]) },
      uNoiseStrength: { value: p.noise?.strength ?? 0 },
      uFixedBasis: { value: new THREE.Matrix3().fromArray(p.fixedBasis ?? [1, 0, 0, 0, 1, 0, 0, 0, 1]) },
      uFlow: { value: flow },
      uFlowRect: { value: new THREE.Vector4(...(p.flow?.rect ?? [0, 0, 1, 1])) },
      uFlowRateAndStrength: { value: new THREE.Vector2(p.flow?.speed ?? 0, p.flow?.strength ?? 0) },
      uFlowUvScale: { value: new THREE.Vector2().fromArray(p.flow?.uvScale ?? [1, 1]) },
      uFlowUvSpeed: { value: new THREE.Vector2().fromArray(p.flow?.uvSpeed ?? [0, 0]) },
      uMotionDisplacement: { value: new THREE.Vector3() },
      uMotionBasis: { value: new THREE.Matrix3() },
      uRects: { value: frames },
      uFps: { value: p.fps ?? 0 },
      uLoopFrames: { value: p.loopFrames ? 1 : 0 },
      uBlendFrames: { value: p.blendFrames ? 1 : 0 },
      uMask: { value: mask },
      uMaskRects: { value: p.mask?.frames.map(rect => new THREE.Vector4(...rect)) ?? [] },
      uColor: { value: new THREE.Vector3(...p.color) },
      uTiming: { value: new THREE.Vector4(p.start, Math.min(p.end, p.duration), p.life, p.rate) },
      uPulse: { value: pulseClock(p) },
      uDuration: { value: p.duration },
      uRepeatCount: { value: p.repeatCount ?? 0 },
      uPrewarm: { value: p.prewarm ?? 0 },
      uOffset: { value: p.offset },
      uTime: { value: 0 },
      uStopAt: { value: p.stopAt ?? -1 },
      uMeshBirth: { value: new THREE.Vector3(slot,
        meshBirthSlots(p), p.lifeVariation ?? 0) },
      uLodDistances: { value: new THREE.Vector3().fromArray(p.lod?.distances ?? [0, 0, 0]) },
      uLodMask: { value: new THREE.Vector4().fromArray(p.lod?.active.map(Number) ?? [1, 1, 1, 1]) },
    },
    userData: { environmentFog: p.environmentFog },
    vertexShader: attachmentMeshParticleVertex(),
    fragmentShader: attachmentMeshParticleFragment(p.blend),
    ...particleBlendState(p.blend),
    side: p.doubleSided ? THREE.DoubleSide : p.backSide ? THREE.BackSide : THREE.FrontSide,
    vertexColors: p.vertexColors === true,
    transparent: true,
    depthWrite: false,
    depthFunc: THREE.LessDepth,
  })
  if (p.singleLoop) bindSinglePulse(material)
  return material
}

export function sampleMeshVertexAnimation(curve: AlphaSegments, age: number, life: number,
  fps: number, frameCount: number, initialFrame: number, loop: boolean) {
  const phase = age / life
  const { keys, hold } = curve
  const next = keys.findIndex(key => phase < key[0])
  const key = keys[next < 0 ? keys.length - 1 : Math.max(0, next - 1)]
  let amplitude = key[1]
  if (next > 0 && !hold[next - 1]) {
    const end = keys[next]
    const dt = end[0] - key[0]
    const t = (phase - key[0]) / dt
    const { lerp } = THREE.MathUtils
    const a = lerp(key[1], key[1] + dt * key[2] / 3, t)
    const b = lerp(key[1] + dt * key[2] / 3, end[1] - dt * key[3] / 3, t)
    const c = lerp(end[1] - dt * key[3] / 3, end[1], t)
    amplitude = lerp(lerp(a, b, t), lerp(b, c, t), t)
  }
  // The client's animation accumulator changes frame when it exceeds one.
  const frame = initialFrame + Math.max(0, Math.ceil(age * fps) - 1)
  return { amplitude, frame: loop ? frame % frameCount : Math.min(frame, frameCount - 1) }
}

// Match the fragment shader for both replenished single particles and
// stationary, non-overlapping rate meshes. A hidden interval has no pose.
function meshAge(p: MeshParticle, phase: number) {
  if (p.nativeAtlas || phase < p.start) return THREE.MathUtils.clamp(phase - p.start, 0, p.life)
  const birth = p.single
    ? p.start + Math.floor((phase - p.start) / p.life) * p.life
    : p.start + Math.floor((Math.min(phase, p.end) - p.start) * p.rate) / p.rate
  return THREE.MathUtils.clamp(phase - birth, 0, p.life)
}

function meshPhase(p: MeshParticle, time: number) {
  const elapsed = Math.max(0, time - p.offset) + (p.prewarm ?? 0)
  return p.playOnce ? elapsed : elapsed % p.duration
}

function bindMeshMotion(mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>, p: MeshParticle) {
  if (!p.motion && !p.nativeAtlas) return
  const motion = p.motion
  mesh.frustumCulled = false
  if (motion?.schema === 2) {
    const clock = createParticleBirthClock(p, motion)
    const update = bindMeshTimeline(motion, clock, mesh.material.uniforms, p.frames?.length ?? 1)
    registerSoftParticleClock(mesh.material, phase => clock(phase) !== null)
    mesh.onBeforeRender = () => {
      update(meshPhase(p, mesh.material.uniforms.uTime.value), !!p.worldFacing)
      mesh.material.uniformsNeedUpdate = true
    }
    return
  }
  const facing = motion?.facing
  const atlas = p.nativeAtlas
  const atlasFrames = atlas && (p.frames ?? [p.rect])
  const basis = facing && !p.worldFacing && new THREE.Matrix3().fromArray(facing)
  const angles = new THREE.Euler(0, 0, 0, 'ZYX')
  const rotation = new THREE.Matrix4()
  const rotationBasis = new THREE.Matrix3()
  const pose = new THREE.Matrix3()
  const values = new Array<number>(motion?.keys[0].length ?? 0)
  const { uniforms } = mesh.material
  const animation = p.vertexAnimation
  const birth = p.vertexBirth
  const frameCount = p.frames?.length ?? 1
  const initialFrame = animation?.randomFrameOnStart && birth ? birth.frameSeed % frameCount : 0
  if (p.mask && birth) uniforms.uMaskUvScale.value.add(new THREE.Vector2().fromArray(birth.maskScaleVariation))
  mesh.onBeforeRender = () => {
    const phase = meshPhase(p, uniforms.uTime.value)
    const age = p.singleLoop ? Math.max(0, pulseAge(mesh.material)) : meshAge(p, phase)
    if (atlas && atlasFrames) applyNativeParticleAtlas(uniforms, atlas, atlasFrames, age, p.loopFrames === true)
    if (motion) {
      const { step, keys } = motion
      const frame = THREE.MathUtils.clamp(age / step, 0, keys.length - 1)
      const index = Math.floor(frame)
      const a = keys[index]
      const b = keys[Math.min(index + 1, keys.length - 1)]
      for (let i = 0; i < values.length; i++) values[i] = THREE.MathUtils.lerp(a[i], b[i], frame - index)
      uniforms.uMotionDisplacement.value.set(values[0], values[1], values[2])
      angles.set(-values[3], -values[4], -values[5])
      rotationBasis.setFromMatrix4(rotation.makeRotationFromEuler(angles))
      pose.set(values[6], 0, 0, 0, values[7], 0, 0, 0, values[8]).multiply(rotationBasis)
      if (basis) pose.premultiply(basis)
      uniforms.uMotionBasis.value.copy(pose)
      if (values.length === 13) uniforms.uUvMotion.value.set(values[9], values[10], values[11], values[12])
    }
    if (animation && birth) {
      const sample = sampleMeshVertexAnimation(animation.overLife, age, p.life,
        p.fps ?? 0, frameCount, initialFrame, p.loopFrames ?? false)
      const rect = animation.frames[animation.frames.length === 1 ? 0 : sample.frame]
      uniforms.uVertexRect.value.set(rect[0] + age * animation.speed[0], rect[1] + age * animation.speed[1],
        rect[2] * animation.scale[0], rect[3] * animation.scale[1])
      uniforms.uVertexAmplitude.value = birth.amplitude * sample.amplitude
      uniforms.uVertexFrame.value = sample.frame
      if (p.noise?.frames) uniforms.uNoiseRect.value.fromArray(p.noise.frames[sample.frame])
    }
    mesh.material.uniformsNeedUpdate = true
  }
}

function collectMaterials(material: THREE.Material | THREE.Material[] | null | undefined, out: Set<THREE.Material>) {
  if (!material) return
  if (Array.isArray(material)) {
    for (const item of material) if (item) out.add(item)
  } else {
    out.add(material)
  }
}

export async function buildAttachmentMeshParticles(
  { scene, parser }: { scene: THREE.Object3D; parser?: GLTF['parser'] },
  accept: (raw: unknown) => boolean = () => true,
  options: { stale?: () => boolean; onProgress?: () => void; allowDetached?: boolean; allowSparse?: boolean } = {},
) {
  const group = new THREE.Group()
  group.name = 'AttachmentMeshParticles'
  const materials: THREE.ShaderMaterial[] = []
  if (!parser || options.stale?.()) return { group, materials }
  const ordinary: unknown = scene.userData.ambientMeshParticles
  const rows = Array.isArray(ordinary) ? ordinary.filter(accept).filter(isMeshParticle) : []
  rows.push(...sparseMeshRows(scene, options.allowSparse === true).filter(accept))
  rows.push(...detachedMeshRows(scene, options.allowDetached === true).filter(accept))
  const unusedMaterials = new Set<THREE.Material>()
  const mountedGeometries = new Set<THREE.BufferGeometry>()
  const discardedGeometries = new Set<THREE.BufferGeometry>()
  const trackTex = (tex: unknown): THREE.Texture | null => {
    if (tex instanceof THREE.Texture) {
      registerTextureDependency(scene, tex)
      return tex
    }
    return null
  }
  const meshes = await Promise.all(rows.map(async p => {
    if (options.stale?.()) return null
    const births = p.detached && detachedMeshBirths(p.detached, 2400)
    if (p.detached && !births?.length) return null
    const maskTexture = p.nativeAtlas?.maskTexture ?? p.mask?.texture
    const flowTexture = p.nativeAtlas?.flowTexture ?? p.flow?.texture
    const [source, rawTexture, rawMask, rawFlow, rawNoise, rawVertex] = await Promise.all([
      Promise.resolve().then(() => parser.getDependency('mesh', p.mesh)).catch(() => null),
      Promise.resolve().then(() => parser.getDependency('texture', p.texture)).catch(() => null),
      maskTexture !== undefined ? Promise.resolve().then(() => parser.getDependency('texture', maskTexture)).catch(() => null) : null,
      flowTexture !== undefined ? Promise.resolve().then(() => parser.getDependency('texture', flowTexture)).catch(() => null) : null,
      p.noise ? Promise.resolve().then(() => parser.getDependency('texture', p.noise!.texture)).catch(() => null) : null,
      p.vertexAnimation ? Promise.resolve().then(() => parser.getDependency('texture', p.vertexAnimation!.texture)).catch(() => null) : null,
    ])
    const texture = trackTex(rawTexture)
    const mask = trackTex(rawMask)
    const flow = trackTex(rawFlow)
    const noise = trackTex(rawNoise)
    const vertex = trackTex(rawVertex)
    if (source instanceof THREE.Mesh) collectMaterials(source.material, unusedMaterials)
    if (options.stale?.() || !(source instanceof THREE.Mesh) || !source.geometry.hasAttribute('uv') || !texture
      || (maskTexture !== undefined && !mask) || (flowTexture !== undefined && !flow) || (p.noise && !noise)
      || (p.vertexAnimation && (!vertex || !source.geometry.hasAttribute('normal')))
      || (p.sparse && (!detachedMeshGeometry(source.geometry) || !sparseSamplers(texture, mask)))
      || (p.detached && (!detachedMeshGeometry(source.geometry)
        || ![texture, mask, vertex].every(t => t && linearParticleSampler(t, THREE.RepeatWrapping))))
      || (p.vertexColors && source.geometry.getAttribute('color')?.itemSize !== 4)) {
      if (source instanceof THREE.Mesh && source.geometry) discardedGeometries.add(source.geometry)
      return null
    }
    mountedGeometries.add(source.geometry)
    options.onProgress?.()
    const slots = p.detached ? detachedMeshSlots(p.detached) : p.lifeVariation === undefined ? 1 : meshBirthSlots(p)
    return Array.from({ length: slots }, (_, slot) => {
      const material = makeMeshParticleMaterial(p, texture, mask, flow, noise, vertex, slot)
      material.userData.startEvent = p.startEvent
      bindEffectCues(material, p)
      const mesh = new THREE.Mesh(source.geometry, material)
      mesh.name = p.name
      mesh.matrixAutoUpdate = false
      mesh.matrix.fromArray(p.matrix)
      if (p.detached && births) {
        mesh.frustumCulled = false
        bindDetachedMeshMotion(p.detached, births, slot, material)
      } else if (p.sparse) {
        mesh.frustumCulled = false
        bindSparseMesh(p.sparse, material)
      } else bindMeshMotion(mesh, p)
      if (p.sortOrigin) mesh.userData.attachmentParticleSortOrigin = new THREE.Vector3().fromArray(p.sortOrigin)
      return mesh
    })
  }))
  if (options.stale?.()) {
    for (const row of meshes) for (const mesh of row ?? []) mesh.material.dispose()
    for (const geo of mountedGeometries) discardedGeometries.add(geo)
    for (const mat of unusedMaterials) mat.dispose()
    for (const geo of discardedGeometries) geo.dispose()
    return { group, materials }
  }
  for (const mat of unusedMaterials) mat.dispose()
  for (const geo of discardedGeometries) {
    if (!mountedGeometries.has(geo)) geo.dispose()
  }
  for (const row of meshes) {
    for (const mesh of row ?? []) {
      group.add(mesh)
      materials.push(mesh.material)
    }
  }
  return { group, materials, builtEntries: meshes.filter(rows => rows?.length).length }
}
