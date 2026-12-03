import * as THREE from 'three'
import { alphaSegmentsGlsl, alphaSegmentUniforms, validAlphaSegments } from './attachmentAlphaCurve.js'
import type { AlphaSegments } from './attachmentAlphaCurve.js'
import type { ParsedGltf } from '../sceneryAssembly.js'
import { isFuseBlendEdges, isParticleBlend, particleBlendOutput, particleBlendState, particleBlendUniforms } from './particleBlending.js'
import type { ParticleBlend } from './particleBlending.js'
import { softParticleDistance, softParticleFragment, softParticleOutput,
  softParticleUniforms, softParticleVertex } from './softParticleShader.js'

// Rate-based particle layers exported to scene extras "ambientParticles"
// (tools/export_map_ambient_sprites.py). Everything rendered is an analytic
// function of the replay clock, so pause, seek and rewind replay identical
// frames. Two documented differences from the client: the global-RNG draws
// (radius lerp, per-layer variations) become per-particle seeded hashes, and
// wind integrates in fixed 1/60 s steps (the client steps by real frame time).

type Pair = [number, number]
type Vec3 = [number, number, number]
type Frame = number[] // [atlasU, atlasV, atlasW, atlasH, trimX, trimY, trimW, trimH]
type Shape = 'point' | 'disc' | 'ring' | 'rect' | 'sphere'
type Wind = { direction: Vec3; power: number; scale: number; window: number; step: number }

interface AmbientParticles {
  texture: number
  shape: Shape
  position: Vec3
  frames: Frame[]
  rectSize?: Vec3
  sphereSurface?: boolean
  velocityDirection?: 'radial' | 'horizontal'
  count: number
  countVariation: number
  life: number
  lifeVariation: number
  radius: number
  innerRadius: number
  angleBase: number
  angleVariation: number
  range: number
  speed: number
  speedVariation: number
  size: Pair
  sizeVariation: Pair
  rotation: number
  rotationVariation: number
  spin: number
  spinVariation?: number
  randomSpinDirection?: boolean
  wind?: Wind | null
  winds?: Wind[]
  blend: ParticleBlend
  color: Vec3
  alpha: number
  alphaOverLife: Pair[]
  alphaSegments?: AlphaSegments
  sizeXSegments?: AlphaSegments
  sizeYSegments?: AlphaSegments
  spinSegments?: AlphaSegments
  orientation?: number
  fresnel?: Pair
  simpleForce?: { axes: [Pair[], Pair[], Pair[]]; world: boolean }
  constantForces?: { mode: number; power: Vec3; window: Pair }[]
  spawnWindow?: Pair
  birthWindow?: Pair
  repeatCount?: number
  prewarm?: number
  sizeOverLife: Pair[]
  sizeOverLifeY?: Pair[]
  spinOverLife?: Pair[]
  velocityOverLife?: Pair[]
  colorOverLife?: Pair[][]
  frameFPS?: number
  loopFrames?: boolean
  blendFrames?: boolean
  randomFrameOnStart?: boolean
  animSpeedOverLife?: Pair[]
  duration: number
  offset: number
  basis?: number[]
  emissionBasis?: number[]
  emitterOffset?: Vec3
  ignoreWorldScale?: boolean
  softDepthSlope?: number
  fuseBlendEdges?: [number, number]
  lod?: { distances: number[]; active: boolean[] }
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const pair = (v: unknown): v is Pair => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite)
const triple = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)
const CURVE_KEYS = 8
const MAX_FRAMES = 64
const MAX_WINDS = 4
const SHAPES: ReadonlySet<string> = new Set(['point', 'disc', 'ring', 'rect', 'sphere'])

function curve(keys: unknown, high = Infinity, low = 0): keys is Pair[] {
  return Array.isArray(keys) && keys.length >= 1 && keys.length <= CURVE_KEYS
    && keys.every(key => pair(key) && key[0] >= 0 && key[1] >= low && key[1] <= high
      && keys.every((next, i) => i === 0 || next[0] > keys[i - 1][0]))
}

function windEntry(value: unknown): value is Wind {
  if (!value || typeof value !== 'object') return false
  const w = value as Wind
  return triple(w.direction) && [w.power, w.scale, w.window, w.step].every(finite)
    && w.power >= 0 && w.scale >= 0 && w.window > 0 && w.step > 0
}

function particlesEntry(value: unknown): value is AmbientParticles {
  if (!value || typeof value !== 'object') return false
  const p = value as AmbientParticles
  const winds = p.winds === undefined ? (p.wind ? [p.wind] : []) : p.winds
  return SHAPES.has(p.shape)
    && triple(p.position)
    && Array.isArray(p.frames) && p.frames.length >= 1 && p.frames.length <= MAX_FRAMES
    && p.frames.every(f => Array.isArray(f) && f.length === 8 && f.every(Number.isFinite))
    && (p.shape !== 'rect' || (triple(p.rectSize) && p.rectSize.every(v => v >= 0)))
    && (p.emissionBasis === undefined || (Array.isArray(p.emissionBasis) && p.emissionBasis.length === 4
      && p.emissionBasis.every(Number.isFinite) && p.emissionBasis.some(v => v !== 0)))
    && (p.velocityDirection === undefined || (p.velocityDirection === 'radial' && ['disc', 'ring', 'sphere'].includes(p.shape))
      || (p.velocityDirection === 'horizontal' && p.shape === 'sphere'))
    && (p.shape !== 'sphere' || (typeof p.sphereSurface === 'boolean' || p.sphereSurface === undefined))
    && [p.count, p.life, p.radius, p.innerRadius, p.angleBase, p.angleVariation, p.range,
      p.speed, p.speedVariation, p.rotation, p.rotationVariation, p.spin,
      p.alpha, p.duration, p.offset].every(finite)
    && p.count > 0 && p.life > 0 && p.radius >= 0 && p.innerRadius >= 0 && p.innerRadius <= p.radius
    && p.angleVariation >= 0 && p.range >= 0 && p.speed >= 0 && p.speedVariation >= 0
    && p.duration > 0 && p.offset >= 0 && p.alpha >= 0 && p.alpha <= 1
    && [p.countVariation, p.lifeVariation].every(finite) && p.countVariation >= 0 && p.lifeVariation >= 0
    && (p.spinVariation === undefined || finite(p.spinVariation))
    && pair(p.size) && p.size.every(v => v >= 0) && pair(p.sizeVariation) && p.sizeVariation.every(v => v >= 0)
    && isParticleBlend(p.blend) && triple(p.color)
    && curve(p.alphaOverLife, 1) && curve(p.sizeOverLife, 1e6)
    && (p.sizeOverLifeY === undefined || curve(p.sizeOverLifeY, 1e6))
    && (p.spinOverLife === undefined || curve(p.spinOverLife, 1e6, -1e6))
    && [p.alphaSegments, p.sizeXSegments, p.sizeYSegments, p.spinSegments]
      .every(value => value === undefined || validAlphaSegments(value))
    && (p.fresnel === undefined || (pair(p.fresnel) && p.fresnel[0] >= 0 && p.fresnel[0] <= 1 && p.fresnel[1] > 0))
    && (p.simpleForce === undefined || (p.simpleForce && typeof p.simpleForce.world === 'boolean'
      && p.life + p.lifeVariation <= 6 && Array.isArray(p.simpleForce.axes) && p.simpleForce.axes.length === 3
      && p.simpleForce.axes.every(keys => curve(keys, Infinity, -Infinity))))
    && (p.orientation === undefined || (Number.isSafeInteger(p.orientation) && p.orientation >= 1 && p.orientation <= 15))
    && (p.constantForces === undefined || (Array.isArray(p.constantForces) && p.constantForces.length > 0
      && p.constantForces.length <= 4 && p.life + p.lifeVariation <= 6 && p.constantForces.every(f =>
        f && [1, 2].includes(f.mode) && triple(f.power) && pair(f.window) && f.window[0] >= 0 && f.window[1] >= f.window[0])))
    && (p.prewarm === undefined || (Number.isFinite(p.prewarm) && p.prewarm >= 0))
    && (p.repeatCount === undefined || (Number.isSafeInteger(p.repeatCount) && p.repeatCount > 0))
    && (p.birthWindow === undefined || (pair(p.birthWindow) && p.birthWindow[0] >= 0
      && p.birthWindow[1] > p.birthWindow[0] && p.birthWindow[1] <= p.duration))
    && (p.spawnWindow === undefined || (pair(p.spawnWindow) && p.spawnWindow[0] >= 0
      && p.spawnWindow[1] > p.spawnWindow[0] && p.spawnWindow[1] <= p.duration
      && p.spawnWindow[1] - p.spawnWindow[0] <= p.life + p.lifeVariation))
    && (p.velocityOverLife === undefined || curve(p.velocityOverLife, 1e6))
    && (p.animSpeedOverLife === undefined || curve(p.animSpeedOverLife, 1e6))
    && (p.colorOverLife === undefined
      || (Array.isArray(p.colorOverLife) && p.colorOverLife.length === 3
        && p.colorOverLife.every(c => curve(c, 16))))
    && (p.frameFPS === undefined || (finite(p.frameFPS) && p.frameFPS >= 0))
    && (p.loopFrames === undefined || typeof p.loopFrames === 'boolean')
    && (p.blendFrames === undefined || typeof p.blendFrames === 'boolean')
    && (p.randomFrameOnStart === undefined || typeof p.randomFrameOnStart === 'boolean')
    && Array.isArray(winds) && winds.length <= MAX_WINDS && winds.every(windEntry)
    && (p.emitterOffset === undefined || (p.ignoreWorldScale === true && triple(p.emitterOffset)))
    && (p.ignoreWorldScale === undefined || typeof p.ignoreWorldScale === 'boolean')
    && (p.fuseBlendEdges === undefined || (p.blend === 'fuse-add' && isFuseBlendEdges(p.fuseBlendEdges)))
    && (p.softDepthSlope === undefined || (finite(p.softDepthSlope) && p.softDepthSlope > 0))
    && (p.basis === undefined || (Array.isArray(p.basis) && p.basis.length === 4 && p.basis.every(Number.isFinite)))
    && (p.lod === undefined || (!!p.lod && Array.isArray(p.lod.distances) && p.lod.distances.length === 4
      && p.lod.distances.every(Number.isFinite)
      && Array.isArray(p.lod.active) && p.lod.active.length === 4
      && p.lod.active.every(active => typeof active === 'boolean')))
}

// Van der Corput radical inverse, digit-reversed in the given base — mirrors
// ParticlesRandom::VanDerCorputRnd so shared spawn indices share randoms.
function vanDerCorput(n: number, base: number) {
  let result = 0
  let denom = base
  while (n > 0) {
    result += (n % base) / denom
    n = Math.floor(n / base)
    denom *= base
  }
  return result
}

// Deterministic replacement for the client's global-RNG draws.
function hash(n: number) {
  let state = (n + 1) * 0x9e3779b1
  state = Math.imul(state ^ (state >>> 15), 0x85ebca6b)
  state = Math.imul(state ^ (state >>> 13), 0xc2b2ae35)
  return ((state ^ (state >>> 16)) >>> 0) / 4294967296
}

function curveUniform(keys: Pair[]) {
  const filled = keys.map(([t, v]) => new THREE.Vector2(t, v))
  while (filled.length < CURVE_KEYS) filled.push(filled[filled.length - 1])
  return filled
}

// Expand the existing native cubic curve evaluator for each property.
function spriteSegmentCode(name: string, curve?: AlphaSegments) {
  if (!curve) return ''
  return alphaSegmentsGlsl.replaceAll('ALPHA_SEGMENTS', String(curve.keys.length))
    .replaceAll('uSegmentAlpha', 'uSegment' + name)
    .replaceAll('uSegmentHold', 'uSegment' + name + 'Hold')
    .replaceAll('segmentedAlpha', 'segmented' + name)
}

function spriteSegmentUniforms(name: string, curve?: AlphaSegments): Record<string, THREE.IUniform> {
  if (!curve) return {}
  return {
    ['uSegment' + name]: { value: curve.keys.map(key => new THREE.Vector4(...key)) },
    ['uSegment' + name + 'Hold']: { value: curve.hold },
  }
}

const CURVE_GLSL = `
  uniform vec2 uAlphaCurve[${CURVE_KEYS}];
  uniform vec2 uSizeCurve[${CURVE_KEYS}];
  uniform vec2 uVelocityCurve[${CURVE_KEYS}];
  uniform vec2 uAnimSpeedCurve[${CURVE_KEYS}];
  uniform vec2 uColorCurveR[${CURVE_KEYS}];
  uniform vec2 uColorCurveG[${CURVE_KEYS}];
  uniform vec2 uColorCurveB[${CURVE_KEYS}];
  float curveAt(vec2 keys[${CURVE_KEYS}], float t) {
    if (t <= keys[0].x) return keys[0].y;
    for (int i = 1; i < ${CURVE_KEYS}; i++) {
      if (t <= keys[i].x) {
        float span = keys[i].x - keys[i - 1].x;
        float share = span > 0.0 ? (t - keys[i - 1].x) / span : 1.0;
        return mix(keys[i - 1].y, keys[i].y, share);
      }
    }
    return keys[${CURVE_KEYS - 1}].y;
  }
  // Integral of a piecewise-linear over-life curve from 0 to t (client
  // frame/velocity advance sums the curve each update step).
  float curveIntegral(vec2 keys[${CURVE_KEYS}], float t) {
    if (t <= 0.0) return 0.0;
    if (t <= keys[0].x) return keys[0].y * t;
    float acc = keys[0].y * keys[0].x;
    for (int i = 1; i < ${CURVE_KEYS}; i++) {
      float span = keys[i].x - keys[i - 1].x;
      if (span <= 0.0) continue;
      if (t <= keys[i].x) {
        float dt = t - keys[i - 1].x;
        float value = mix(keys[i - 1].y, keys[i].y, dt / span);
        return acc + (keys[i - 1].y + value) * 0.5 * dt;
      }
      acc += (keys[i - 1].y + keys[i].y) * 0.5 * span;
    }
    return acc + keys[${CURVE_KEYS - 1}].y * max(0.0, t - keys[${CURVE_KEYS - 1}].x);
  }
`

function frameTexture(frames: Frame[]) {
  const rowLength = frames.length * 4
  const data = new Float32Array(rowLength * 2)
  frames.forEach((frame, i) => {
    data.set(frame.slice(0, 4), i * 4)
    data.set(frame.slice(4, 8), rowLength + i * 4)
  })
  const texture = new THREE.DataTexture(data, frames.length, 2, THREE.RGBAFormat, THREE.FloatType)
  texture.minFilter = THREE.NearestFilter
  texture.magFilter = THREE.NearestFilter
  texture.wrapS = THREE.ClampToEdgeWrapping
  texture.wrapT = THREE.ClampToEdgeWrapping
  texture.colorSpace = THREE.NoColorSpace
  texture.needsUpdate = true
  return texture
}

export function makeParticleMaterial(p: AmbientParticles, texture: THREE.Texture, cycle: number) {
  texture.colorSpace = THREE.NoColorSpace
  const lod = p.lod?.active ?? [true, true, true, true]
  const distances = p.lod?.distances ?? [0, 0, 0, 0]
  const winds = p.winds === undefined ? (p.wind ? [p.wind] : []) : p.winds
  // GLSL arrays are declared at MAX_WINDS; every element needs a value.
  const windDir = winds.map(w => new THREE.Vector3(...w.direction))
  const windGain = winds.map(w => w.scale * w.power * w.step)
  const windEnd = winds.map(w => w.window)
  while (windDir.length < MAX_WINDS) windDir.push(new THREE.Vector3())
  while (windGain.length < MAX_WINDS) windGain.push(0)
  while (windEnd.length < MAX_WINDS) windEnd.push(-1)
  const frameTex = frameTexture(p.frames)
  const identity: Pair[] = [[0, 1]]
  return new THREE.ShaderMaterial({
    defines: {
      SOFT_PARTICLES: p.softDepthSlope === undefined ? 0 : 1, DISPLAY_LOD: p.lod ? 1 : 0,
      IGNORE_WORLD_SCALE: p.ignoreWorldScale ? 1 : 0,
      ALPHA_SEGMENTS: p.alphaSegments?.keys.length ?? 0,
      PARTICLE_SIZE_Y: p.sizeOverLifeY ? 1 : 0,
      PARTICLE_SPIN_CURVE: p.spinOverLife ? 1 : 0,
      SIZE_X_SEGMENTS: p.sizeXSegments?.keys.length ?? 0,
      SIZE_Y_SEGMENTS: p.sizeYSegments?.keys.length ?? 0,
      SPIN_SEGMENTS: p.spinSegments?.keys.length ?? 0,
      FORCE_COUNT: p.constantForces?.length ?? 0,
      SIMPLE_FORCE: p.simpleForce ? 1 : 0,
      RATE_FRESNEL: p.fresnel ? 1 : 0,
      FORCE_STEPS: Math.ceil((p.life + p.lifeVariation) * 60),
      DIRECTED_PLANE: p.orientation && p.orientation !== 1 ? 1 : 0,
    },
    uniforms: {
      ...softParticleUniforms(p.softDepthSlope),
      ...alphaSegmentUniforms(p.alphaSegments),
      ...spriteSegmentUniforms('SizeX', p.sizeXSegments),
      ...spriteSegmentUniforms('SizeY', p.sizeYSegments),
      ...spriteSegmentUniforms('Spin', p.spinSegments),
      uLocalFacing: { value: new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(
        p.basis ? new THREE.Quaternion().fromArray(p.basis).normalize() : new THREE.Quaternion())) },
      uPlaneAxis: { value: p.orientation ?? 1 },
      uRateFresnel: { value: new THREE.Vector2(...(p.fresnel ?? [0, 1])) },
      uSimpleX: { value: curveUniform(p.simpleForce?.axes[0] ?? identity) },
      uSimpleY: { value: curveUniform(p.simpleForce?.axes[1] ?? identity) },
      uSimpleZ: { value: curveUniform(p.simpleForce?.axes[2] ?? identity) },
      uSimpleIsWorldAligned: { value: p.simpleForce?.world ? 1 : 0 },
      uNativeForces: { value: p.constantForces?.map(({ power, mode }) =>
        new THREE.Vector4(power[0], power[2], power[1], mode)) ?? [] },
      uForceWindow: { value: p.constantForces?.map(({ window }) => new THREE.Vector2(...window)) ?? [] },
      uBirthStart: { value: p.birthWindow?.[0] ?? p.spawnWindow?.[0] ?? 0 },
      ...particleBlendUniforms(p.blend, p.fuseBlendEdges),
      uTime: { value: 0 },
      uEmitterOffset: { value: new THREE.Vector3(...(p.emitterOffset ?? [0, 0, 0])) },
      uSprite: { value: texture },
      uFrameRects: { value: frameTex },
      uFrameCount: { value: p.frames.length },
      uHasFrameAnim: { value: (p.frameFPS ?? 0) > 0 ? 1 : 0 },
      uFrameFPS: { value: p.frameFPS ?? 0 },
      uLoopFrames: { value: p.loopFrames === false ? 0 : 1 },
      uHasBlendFrames: { value: p.blendFrames ? 1 : 0 },
      uCycle: { value: cycle },
      uAuthoredBirths: { value: (p.birthWindow || p.spawnWindow) && p.repeatCount ? 1 : 0 },
      uBirthEnd: { value: p.birthWindow?.[1] ?? p.spawnWindow?.[1] ?? p.duration },
      uOffset: { value: p.offset },
      uDuration: { value: p.duration },
      uRepeatCount: { value: p.repeatCount ?? 0 },
      uPrewarm: { value: p.prewarm ?? 0 },
      uColor: { value: new THREE.Vector3(...p.color) },
      uHasColorCurve: { value: p.colorOverLife ? 1 : 0 },
      uColorCurveR: { value: curveUniform(p.colorOverLife?.[0] ?? identity) },
      uColorCurveG: { value: curveUniform(p.colorOverLife?.[1] ?? identity) },
      uColorCurveB: { value: curveUniform(p.colorOverLife?.[2] ?? identity) },
      uAlpha: { value: p.alpha },
      uAlphaCurve: { value: curveUniform(p.alphaOverLife) },
      uSizeCurve: { value: curveUniform(p.sizeOverLife) },
      uSizeCurveY: { value: curveUniform(p.sizeOverLifeY ?? identity) },
      uSpinCurve: { value: curveUniform(p.spinOverLife ?? identity) },
      uVelocityCurve: { value: curveUniform(p.velocityOverLife ?? identity) },
      uAnimSpeedCurve: { value: curveUniform(p.animSpeedOverLife ?? identity) },
      uHasAnimSpeed: { value: p.animSpeedOverLife ? 1 : 0 },
      uBaseSize: { value: new THREE.Vector2(...p.size) },
      uWindDir: { value: windDir },
      uWindGain: { value: windGain },
      uWindEnd: { value: windEnd },
      uWindCount: { value: winds.length },
      uLodDistances: { value: new THREE.Vector4(...distances) },
      uLodMask: { value: new THREE.Vector4(...lod.map(Number)) },
    },
    vertexShader: `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      ${softParticleDistance}
      attribute vec3 aSpawn;
      attribute vec4 aMotion;   // xyz: unit cone direction, w: authored speed
      attribute vec4 aState;    // x: spawn phase (s), y: life (s), z: size, w: initial rotation
      attribute float aSpin;    // rad/s
      #if PARTICLE_SIZE_Y
        attribute float aSizeY;
        uniform vec2 uSizeCurveY[${CURVE_KEYS}];
      #endif
      #if PARTICLE_SPIN_CURVE
        uniform vec2 uSpinCurve[${CURVE_KEYS}];
      #endif
      attribute float aFrame;   // initial sprite frame (randomFrameOnStart)
      uniform float uTime;
      uniform vec3 uEmitterOffset;
      uniform mat3 uLocalFacing;
      uniform int uPlaneAxis;
      uniform vec2 uRateFresnel;
      #if SIMPLE_FORCE
        uniform vec2 uSimpleX[${CURVE_KEYS}];
        uniform vec2 uSimpleY[${CURVE_KEYS}];
        uniform vec2 uSimpleZ[${CURVE_KEYS}];
        uniform int uSimpleIsWorldAligned;
      #endif
      uniform float uBirthStart;
      #if FORCE_COUNT > 0
        uniform vec4 uNativeForces[FORCE_COUNT];
        uniform vec2 uForceWindow[FORCE_COUNT];
      #endif
      uniform float uCycle;
      uniform float uAuthoredBirths;
      uniform float uBirthEnd;
      uniform float uOffset;
      uniform float uDuration;
      uniform float uRepeatCount;
      uniform float uPrewarm;
      uniform sampler2D uFrameRects;
      uniform float uFrameCount;
      uniform float uHasFrameAnim;
      uniform float uFrameFPS;
      uniform float uLoopFrames;
      uniform float uHasAnimSpeed;
      uniform vec2 uBaseSize;
      uniform vec3 uWindDir[${MAX_WINDS}];
      uniform float uWindGain[${MAX_WINDS}];
      uniform float uWindEnd[${MAX_WINDS}];
      uniform int uWindCount;
      uniform vec4 uLodDistances;
      uniform vec4 uLodMask;
      varying vec2 vCornerUv;
      varying float vOpacity;
      varying float vOverLife;
      varying float vFrame;
      varying float vNextFrame;
      varying float vFrameBlend;
      ${CURVE_GLSL}
      ${alphaSegmentsGlsl}
      ${spriteSegmentCode('SizeX', p.sizeXSegments)}
      ${spriteSegmentCode('SizeY', p.sizeYSegments)}
      ${spriteSegmentCode('Spin', p.spinSegments)}
      void main() {
        vec4 center = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        float elapsed = max(uTime - uOffset, 0.0) + uPrewarm;
        float effectTime = uAuthoredBirths > 0.5 ? mod(elapsed, uDuration) : elapsed;
        float age = effectTime >= aState.x ? mod(effectTime - aState.x, uCycle) : uCycle;
        float overLife = age / aState.y;
        vOverLife = overLife;
        #if ALPHA_SEGMENTS > 0
          vOpacity = (overLife < 1.0) ? clamp(segmentedAlpha(overLife), 0.0, 1.0) : 0.0;
        #else
          vOpacity = (overLife < 1.0) ? curveAt(uAlphaCurve, overLife) : 0.0;
        #endif
        #if DISPLAY_LOD == 1
          float dist = length(center.xyz);
          int lod = dist < uLodDistances.x ? 0 : dist < uLodDistances.y ? 1 : dist < uLodDistances.z ? 2 : 3;
          vOpacity *= uLodMask[lod];
        #endif
        if (uTime < uOffset || (uRepeatCount > 0.0 && elapsed >= uDuration * uRepeatCount)
            || (uAuthoredBirths > 0.5 && effectTime - age > uBirthEnd)) vOpacity = 0.0;
        if (vOpacity <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
        float velocityFactor = curveIntegral(uVelocityCurve, overLife);
        vec3 displacement = aMotion.xyz * (aMotion.w * aState.y * velocityFactor);
        #if FORCE_COUNT > 0 || SIMPLE_FORCE
          vec3 worldSpeed = mat3(modelMatrix) * aMotion.xyz * aMotion.w;
          vec3 worldDisplacement = vec3(0.0);
          const float stepTime = 1.0 / 60.0;
          for (int step = 0; step < FORCE_STEPS; step++) {
            float dt = clamp(age - float(step) * stepTime, 0.0, stepTime);
            if (dt <= 0.0) break;
            float particleTime = float(step) * stepTime + dt;
            worldDisplacement += worldSpeed * (dt * curveAt(uVelocityCurve, particleTime / aState.y));
            float layerTime = effectTime - age - uBirthStart + particleTime;
            #if FORCE_COUNT > 0
              for (int i = 0; i < FORCE_COUNT; i++) {
                if (layerTime < uForceWindow[i].x || layerTime > uForceWindow[i].y) continue;
                vec4 force = uNativeForces[i];
                if (force.w == 1.0) worldSpeed *= max(vec3(0.0), vec3(1.0) - force.xyz * dt);
                else worldSpeed.y -= force.x * dt;
              }
            #endif
            #if SIMPLE_FORCE
              vec3 acceleration = vec3(curveAt(uSimpleX, layerTime), curveAt(uSimpleY, layerTime), curveAt(uSimpleZ, layerTime));
              worldSpeed += (uSimpleIsWorldAligned == 1 ? vec3(acceleration.x, acceleration.z, -acceleration.y)
                : mat3(modelMatrix) * uLocalFacing * acceleration) * dt;
            #endif
          }
          displacement = vec3(0.0);
        #endif
        vec3 windDisp = vec3(0.0);
        for (int i = 0; i < ${MAX_WINDS}; i++) {
          if (i >= uWindCount) break;
          float windAge = clamp(uWindEnd[i] - effectTime + age, 0.0, age);
          windDisp += uWindDir[i] * (uWindGain[i] * windAge * windAge * 0.5);
        }
        #if IGNORE_WORLD_SCALE
          mat3 viewBasis = mat3(modelViewMatrix);
          viewBasis = mat3(normalize(viewBasis[0]), normalize(viewBasis[1]), normalize(viewBasis[2]));
          center.xyz += viewBasis * (uEmitterOffset + aSpawn + displacement + windDisp);
        #else
          center = modelViewMatrix * vec4(aSpawn + displacement + windDisp, 1.0);
        #endif
        #if FORCE_COUNT > 0 || SIMPLE_FORCE
          center.xyz += mat3(viewMatrix) * worldDisplacement;
        #endif
        float size = aState.z * curveAt(uSizeCurve, overLife);
        #if SIZE_X_SEGMENTS > 0
          size = aState.z * segmentedSizeX(overLife);
        #endif
        float framePos = aFrame;
        if (uHasFrameAnim > 0.5) {
          float advanced = uHasAnimSpeed > 0.5
            ? uFrameFPS * aState.y * curveIntegral(uAnimSpeedCurve, overLife)
            : uFrameFPS * age;
          framePos += advanced;
        }
        if (uLoopFrames > 0.5) framePos = mod(framePos, uFrameCount);
        else framePos = clamp(framePos, 0.0, uFrameCount - 1.0);
        vFrame = floor(framePos);
        vNextFrame = uLoopFrames > 0.5
          ? mod(vFrame + 1.0, uFrameCount)
          : min(vFrame + 1.0, uFrameCount - 1.0);
        vFrameBlend = fract(framePos);
        float spinAge = age;
        #if PARTICLE_SPIN_CURVE
          spinAge = aState.y * curveIntegral(uSpinCurve, overLife);
        #endif
        #if SPIN_SEGMENTS > 0
          spinAge = 0.0;
          const float spinStep = 1.0 / 60.0;
          for (int step = 0; step < FORCE_STEPS; step++) {
            float dt = clamp(age - float(step) * spinStep, 0.0, spinStep);
            if (dt <= 0.0) break;
            spinAge += dt * segmentedSpin((float(step) * spinStep + dt) / aState.y);
          }
        #endif
        float angle = -aState.w - aSpin * spinAge;
        float sinAngle = sin(angle);
        float cosAngle = cos(angle);
        vCornerUv = vec2(uv.x, 1.0 - uv.y);
        #if PARTICLE_SIZE_Y
          float sizeY = aSizeY * curveAt(uSizeCurveY, overLife);
          #if SIZE_Y_SEGMENTS > 0
            sizeY = aSizeY * segmentedSizeY(overLife);
          #endif
          vec2 corner = (vCornerUv - 0.5) * vec2(size, sizeY);
        #else
          vec2 corner = (vCornerUv - 0.5) * uBaseSize * size;
        #endif
        vec2 rotated = vec2(corner.x * cosAngle - corner.y * sinAngle,
                            corner.x * sinAngle + corner.y * cosAngle);
        #if DIRECTED_PLANE
          mat3 basis = mat3(modelViewMatrix);
          basis = mat3(normalize(basis[0]), normalize(basis[1]), normalize(basis[2])) * uLocalFacing;
          vec3 left = uPlaneAxis == 4 ? basis[0] : basis[1];
          vec3 top = uPlaneAxis == 8 ? basis[0] : basis[2];
          center.xyz -= left * rotated.x + top * rotated.y;
          #if RATE_FRESNEL
            float angleToCamera = clamp(abs(normalize(cross(left, top)).z), 0.0, 1.0);
            vOpacity *= mix(uRateFresnel.x, 1.0, pow(angleToCamera, uRateFresnel.y));
          #endif
        #else
          center.xy += vec2(rotated.x, -rotated.y);
        #endif
        ${softParticleVertex}
        gl_Position = projectionMatrix * center;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: `
      uniform sampler2D uSprite;
      uniform sampler2D uFrameRects;
      uniform float uFrameCount;
      uniform float uHasBlendFrames;
      uniform vec3 uColor;
      uniform float uHasColorCurve;
      uniform float uAlpha;
      varying vec2 vCornerUv;
      varying float vOpacity;
      varying float vOverLife;
      varying float vFrame;
      varying float vNextFrame;
      varying float vFrameBlend;
      #include <logdepthbuf_pars_fragment>
      ${softParticleFragment}
      uniform vec2 uFuseBlendEdges;
      ${CURVE_GLSL}
      vec4 sampleFrame(float frame) {
        float u = (frame + 0.5) / uFrameCount;
        vec4 rect = texture2D(uFrameRects, vec2(u, 0.25));
        vec4 trim = texture2D(uFrameRects, vec2(u, 0.75));
        if (any(lessThanEqual(trim.zw, vec2(0.0)))) return vec4(0.0);
        vec2 cropped = (vCornerUv - trim.xy) / trim.zw;
        if (any(lessThan(cropped, vec2(0.0))) || any(greaterThan(cropped, vec2(1.0)))) return vec4(0.0);
        return texture2D(uSprite, cropped * rect.zw + rect.xy);
      }
      void main() {
        if (vOpacity <= 0.0) discard;
        #include <logdepthbuf_fragment>
        vec4 sprite = sampleFrame(vFrame);
        if (uHasBlendFrames > 0.5) sprite = mix(sprite, sampleFrame(vNextFrame), vFrameBlend);
        vec3 color = uColor;
        if (uHasColorCurve > 0.5) {
          color = vec3(curveAt(uColorCurveR, vOverLife),
                       curveAt(uColorCurveG, vOverLife),
                       curveAt(uColorCurveB, vOverLife));
        }
        gl_FragColor = vec4(sprite.rgb * color, sprite.a * uAlpha * vOpacity);
        ${softParticleOutput(p.blend)}
        ${particleBlendOutput(p.blend)}
      }`,
    ...particleBlendState(p.blend),
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
}

// Cap buffer memory and draw work before allocating any emitter data.
const MAX_EMITTER_INSTANCES = 8192
const MAX_SCENE_INSTANCES = 65536

function particleInstanceCount(p: AmbientParticles): number {
  return p.spawnWindow
    ? Math.floor(p.count * (p.spawnWindow[1] - p.spawnWindow[0]))
    : Math.max(1, Math.ceil(p.count * (p.life + p.lifeVariation)))
}

export function buildParticleGeometry(p: AmbientParticles) {
  const instances = particleInstanceCount(p)
  if (!Number.isSafeInteger(instances) || instances <= 0 || instances > MAX_EMITTER_INSTANCES) {
    throw new RangeError('Ambient particle emitter instance budget exceeded')
  }
  const spawn = new Float32Array(instances * 3)
  const motion = new Float32Array(instances * 4)
  const state = new Float32Array(instances * 4)
  const spin = new Float32Array(instances)
  const frame = new Float32Array(instances)
  const sizeY = p.sizeOverLifeY ? new Float32Array(instances) : null
  const quaternion = p.basis && p.basis.every(Number.isFinite)
    ? new THREE.Quaternion(p.basis[0], p.basis[1], p.basis[2], p.basis[3]).normalize() : new THREE.Quaternion()
  if (p.emissionBasis) {
    quaternion.multiply(new THREE.Quaternion().fromArray(p.emissionBasis).normalize())
  }
  const radial = new THREE.Vector3()
  const vector = new THREE.Vector3()
  for (let i = 0; i < instances; i++) {
    // ParticleEffectSystem::PrepareEmitterParameters spawn sampling.
    if (p.shape === 'rect') {
      const size = p.rectSize ?? [0, 0, 0]
      vector.set(size[0] * (vanDerCorput(i, 3) - 0.5),
        size[1] * (vanDerCorput(i, 2) - 0.5),
        size[2] * (vanDerCorput(i, 5) - 0.5))
    } else if (p.shape === 'sphere') {
      const theta = 2 * Math.PI * vanDerCorput(i, 3)
      const phi = Math.acos(2 * vanDerCorput(i, 5) - 1)
      const radius = p.sphereSurface
        ? p.radius
        : p.innerRadius + (p.radius - p.innerRadius) * Math.sqrt(hash(i))
      const sinTheta = Math.sin(theta)
      vector.set(radius * sinTheta * Math.cos(phi),
        radius * sinTheta * Math.sin(phi),
        radius * Math.cos(theta))
    } else if (p.shape === 'point') {
      vector.set(0, 0, 0)
    } else {
      const angle = p.angleBase + p.angleVariation * vanDerCorput(i, 3)
      const radius = p.shape === 'disc'
        ? p.innerRadius + (p.radius - p.innerRadius) * Math.sqrt(hash(i))
        : p.radius
      vector.set(radius * Math.cos(angle), radius * Math.sin(angle), 0)
    }
    radial.copy(vector).normalize()
    vector.applyQuaternion(quaternion)
    spawn.set([vector.x, vector.y, vector.z], i * 3)
    // Speed cone through emissionRange (lines 1217-1223).
    if (p.velocityDirection === 'radial') {
      vector.copy(radial)
    } else if (p.velocityDirection === 'horizontal') {
      const theta = Math.PI * 0.5 + (vanDerCorput(i, 3) * 2 - 1) * p.range
      const phi = hash(i + 7) * Math.PI * 2
      vector.set(Math.cos(phi) * Math.sin(theta), Math.sin(phi) * Math.sin(theta), Math.cos(theta))
    } else if (p.range > 0) {
      const theta = vanDerCorput(i, 3) * p.range
      const phi = vanDerCorput(i, 4) * Math.PI * 2
      vector.set(Math.cos(phi) * Math.sin(theta), Math.sin(phi) * Math.sin(theta), Math.cos(theta))
    } else {
      vector.set(0, 0, 1)
    }
    vector.applyQuaternion(quaternion)
    motion.set([vector.x, vector.y, vector.z, p.speed + p.speedVariation * hash(i)], i * 4)
    state.set([
      p.spawnWindow ? p.spawnWindow[0] + (i + 1) / p.count
        : p.birthWindow ? p.birthWindow[0] + (i + 1) / p.count : i / p.count,
      p.life + p.lifeVariation * hash(i),
      p.size[0] + p.sizeVariation[0] * hash(i),
      p.rotation + p.rotationVariation * hash(i),
    ], i * 4)
    let spinValue = p.spinVariation === undefined
      ? p.spin * hash(i)
      : p.spin + p.spinVariation * hash(i)
    if (p.randomSpinDirection && hash(i + 0.5) < 0.5) spinValue = -spinValue
    spin[i] = spinValue
    if (sizeY) sizeY[i] = p.size[1] + p.sizeVariation[1] * hash(i)
    frame[i] = p.randomFrameOnStart ? Math.floor(hash(i + 0.25) * p.frames.length) : 0
  }
  const geometry = new THREE.InstancedBufferGeometry()
  geometry.index = QUAD.index
  geometry.setAttribute('position', QUAD.getAttribute('position')!)
  geometry.setAttribute('uv', QUAD.getAttribute('uv')!)
  geometry.setAttribute('aSpawn', new THREE.InstancedBufferAttribute(spawn, 3))
  geometry.setAttribute('aMotion', new THREE.InstancedBufferAttribute(motion, 4))
  geometry.setAttribute('aState', new THREE.InstancedBufferAttribute(state, 4))
  geometry.setAttribute('aSpin', new THREE.InstancedBufferAttribute(spin, 1))
  if (sizeY) geometry.setAttribute('aSizeY', new THREE.InstancedBufferAttribute(sizeY, 1))
  geometry.setAttribute('aFrame', new THREE.InstancedBufferAttribute(frame, 1))
  geometry.instanceCount = instances
  return { geometry, instances }
}

const QUAD = (() => {
  const position = new Float32Array(12)
  const uv = new Float32Array(8)
  ;[[0, 1], [1, 1], [0, 0], [1, 0]].forEach(([x, y], i) => {
    position.set([0, 0, 0], i * 3)
    uv.set([x, y], i * 2)
  })
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3))
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  geometry.setIndex([0, 2, 1, 1, 2, 3])
  return geometry
})()

export async function buildAmbientParticles(gltf: ParsedGltf) {
  const entries: unknown = gltf.scene.userData.ambientParticles
  const group = new THREE.Group()
  group.name = 'AmbientParticles'
  const materials: THREE.ShaderMaterial[] = []
  const parser = gltf.parser
  if (!parser || !Array.isArray(entries)) return { group, materials }
  const textures = new Map<number, Promise<THREE.Texture | null>>()
  let remaining = MAX_SCENE_INSTANCES
  for (const entry of entries) {
    if (!particlesEntry(entry)) continue
    const orientations = [1, 2, 4, 8].filter(bit => (entry.orientation ?? 1) & bit)
    const instances = particleInstanceCount(entry)
    const cost = instances * orientations.length
    if (!Number.isSafeInteger(instances) || instances <= 0
      || instances > MAX_EMITTER_INSTANCES || cost > remaining) continue

    let geometry: THREE.InstancedBufferGeometry | undefined
    const meshes: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>[] = []
    try {
      let loading = textures.get(entry.texture)
      if (!loading) {
        loading = Promise.resolve().then(() => parser.getDependency('texture', entry.texture)).catch(() => null)
        textures.set(entry.texture, loading)
      }
      const texture = await loading
      if (!texture) continue
      geometry = buildParticleGeometry(entry).geometry
      for (const orientation of orientations) {
        const material = makeParticleMaterial({ ...entry, orientation }, texture,
          entry.spawnWindow ? entry.duration : instances / entry.count)
        const mesh = new THREE.Mesh(geometry, material)
        mesh.position.set(...entry.position)
        // The vertex shader owns spawn placement and motion.
        mesh.frustumCulled = false
        meshes.push(mesh)
      }
      for (const mesh of meshes) {
        group.add(mesh)
        materials.push(mesh.material)
      }
      remaining -= cost
    } catch {
      geometry?.dispose()
      for (const mesh of meshes) mesh.material.dispose()
    }
  }
  return { group, materials }
}