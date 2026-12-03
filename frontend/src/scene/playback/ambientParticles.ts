import * as THREE from 'three'
import type { ParsedGltf } from '../sceneryAssembly.js'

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
  mdVariant?: string
  frames: Frame[]
  rectSize?: Vec3
  sphereSurface?: boolean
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
  blend: 'alpha' | 'additive'
  color: Vec3
  alpha: number
  alphaOverLife: Pair[]
  sizeOverLife: Pair[]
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
  lod?: { distances: number[]; active: boolean[] }
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const pair = (v: unknown): v is Pair => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite)
const triple = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)
const CURVE_KEYS = 8
const MAX_FRAMES = 64
const MAX_WINDS = 4
const SHAPES: ReadonlySet<string> = new Set(['point', 'disc', 'ring', 'rect', 'sphere'])

function curve(keys: unknown, high = Infinity): keys is Pair[] {
  return Array.isArray(keys) && keys.length >= 1 && keys.length <= CURVE_KEYS
    && keys.every(key => pair(key) && key[0] >= 0 && key[1] >= 0 && key[1] <= high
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
    && (p.blend === 'alpha' || p.blend === 'additive') && triple(p.color)
    && curve(p.alphaOverLife, 1) && curve(p.sizeOverLife, 1e6)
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
  const data = new Float32Array(frames.length * 4)
  frames.forEach((frame, i) => data.set(frame.slice(0, 4), i * 4))
  const texture = new THREE.DataTexture(data, frames.length, 1, THREE.RGBAFormat, THREE.FloatType)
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
    defines: { DISPLAY_LOD: p.lod ? 1 : 0 },
    uniforms: {
      uTime: { value: 0 },
      uSprite: { value: texture },
      uFrameRects: { value: frameTex },
      uFrameCount: { value: p.frames.length },
      uHasFrameAnim: { value: (p.frameFPS ?? 0) > 0 ? 1 : 0 },
      uFrameFPS: { value: p.frameFPS ?? 0 },
      uLoopFrames: { value: p.loopFrames === false ? 0 : 1 },
      uHasBlendFrames: { value: p.blendFrames ? 1 : 0 },
      uCycle: { value: cycle },
      uOffset: { value: p.offset },
      uDuration: { value: p.duration },
      uColor: { value: new THREE.Vector3(...p.color) },
      uHasColorCurve: { value: p.colorOverLife ? 1 : 0 },
      uColorCurveR: { value: curveUniform(p.colorOverLife?.[0] ?? identity) },
      uColorCurveG: { value: curveUniform(p.colorOverLife?.[1] ?? identity) },
      uColorCurveB: { value: curveUniform(p.colorOverLife?.[2] ?? identity) },
      uAlpha: { value: p.alpha },
      uAlphaCurve: { value: curveUniform(p.alphaOverLife) },
      uSizeCurve: { value: curveUniform(p.sizeOverLife) },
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
      attribute vec3 aSpawn;
      attribute vec4 aMotion;   // xyz: unit cone direction, w: authored speed
      attribute vec4 aState;    // x: spawn phase (s), y: life (s), z: size, w: initial rotation
      attribute float aSpin;    // rad/s
      attribute float aFrame;   // initial sprite frame (randomFrameOnStart)
      uniform float uTime;
      uniform float uCycle;
      uniform float uOffset;
      uniform float uDuration;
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
      void main() {
        vec4 center = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        float effectTime = max(uTime - uOffset, 0.0);
        float age = effectTime >= aState.x ? mod(effectTime - aState.x, uCycle) : uCycle;
        float overLife = age / aState.y;
        vOverLife = overLife;
        vOpacity = (overLife < 1.0) ? curveAt(uAlphaCurve, overLife) : 0.0;
        #if DISPLAY_LOD == 1
          float dist = length(center.xyz);
          int lod = dist < uLodDistances.x ? 0 : dist < uLodDistances.y ? 1 : dist < uLodDistances.z ? 2 : 3;
          vOpacity *= uLodMask[lod];
        #endif
        if (vOpacity <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
        float velocityFactor = curveIntegral(uVelocityCurve, overLife);
        vec3 displacement = aMotion.xyz * (aMotion.w * aState.y * velocityFactor);
        vec3 windDisp = vec3(0.0);
        for (int i = 0; i < ${MAX_WINDS}; i++) {
          if (i >= uWindCount) break;
          float windAge = clamp(uWindEnd[i] - effectTime + age, 0.0, age);
          windDisp += uWindDir[i] * (uWindGain[i] * windAge * windAge * 0.5);
        }
        center = modelViewMatrix * vec4(aSpawn + displacement + windDisp, 1.0);
        float size = aState.z * curveAt(uSizeCurve, overLife);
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
        float angle = -aState.w - aSpin * age;
        float sinAngle = sin(angle);
        float cosAngle = cos(angle);
        vCornerUv = vec2(uv.x, 1.0 - uv.y);
        vec2 corner = (vCornerUv - 0.5) * uBaseSize * size;
        vec2 rotated = vec2(corner.x * cosAngle - corner.y * sinAngle,
                            corner.x * sinAngle + corner.y * cosAngle);
        center.xy += vec2(rotated.x, -rotated.y);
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
      ${CURVE_GLSL}
      vec4 frameRect(float frame) {
        return texture2D(uFrameRects, vec2((frame + 0.5) / uFrameCount, 0.5));
      }
      void main() {
        if (vOpacity <= 0.0) discard;
        #include <logdepthbuf_fragment>
        vec4 rect = frameRect(vFrame);
        vec4 sprite = texture2D(uSprite, vCornerUv * rect.zw + rect.xy);
        if (uHasBlendFrames > 0.5) {
          vec4 nextRect = frameRect(vNextFrame);
          vec4 nextSprite = texture2D(uSprite, vCornerUv * nextRect.zw + nextRect.xy);
          sprite = mix(sprite, nextSprite, vFrameBlend);
        }
        vec3 color = uColor;
        if (uHasColorCurve > 0.5) {
          color = vec3(curveAt(uColorCurveR, vOverLife),
                       curveAt(uColorCurveG, vOverLife),
                       curveAt(uColorCurveB, vOverLife));
        }
        gl_FragColor = vec4(sprite.rgb * color, sprite.a * uAlpha * vOpacity);
      }`,
    blending: p.blend === 'additive' ? THREE.AdditiveBlending : THREE.NormalBlending,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
}

export function buildParticleGeometry(p: AmbientParticles) {
  const maxLife = p.life + p.lifeVariation
  const instances = Math.max(1, Math.ceil(p.count * maxLife))
  const spawn = new Float32Array(instances * 3)
  const motion = new Float32Array(instances * 4)
  const state = new Float32Array(instances * 4)
  const spin = new Float32Array(instances)
  const frame = new Float32Array(instances)
  const quaternion = p.basis && p.basis.every(Number.isFinite)
    ? new THREE.Quaternion(p.basis[0], p.basis[1], p.basis[2], p.basis[3]).normalize() : null
  const vector = new THREE.Vector3()
  for (let i = 0; i < instances; i++) {
    // ParticleEffectSystem::PrepareEmitterParameters spawn sampling.
    if (p.shape === 'rect') {
      const size = p.rectSize ?? [0, 0, 0]
      vector.set(size[0] * (vanDerCorput(i, 3) - 0.5),
        size[1] * (vanDerCorput(i, 2) - 0.5),
        size[2] * (vanDerCorput(i, 5) - 0.5))
    } else if (p.shape === 'sphere') {
      const theta = Math.PI * 0.5 * vanDerCorput(i, 3)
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
    if (quaternion) vector.applyQuaternion(quaternion)
    spawn.set([vector.x, vector.y, vector.z], i * 3)
    // Speed cone through emissionRange (lines 1217-1223).
    if (p.range > 0) {
      const theta = vanDerCorput(i, 3) * p.range
      const phi = vanDerCorput(i, 4) * Math.PI * 2
      vector.set(Math.cos(phi) * Math.sin(theta), Math.sin(phi) * Math.sin(theta), Math.cos(theta))
    } else {
      vector.set(0, 0, 1)
    }
    if (quaternion) vector.applyQuaternion(quaternion)
    motion.set([vector.x, vector.y, vector.z, p.speed + p.speedVariation * hash(i)], i * 4)
    state.set([
      i / p.count,
      p.life + p.lifeVariation * hash(i),
      p.size[0] + p.sizeVariation[0] * hash(i),
      p.rotation + p.rotationVariation * hash(i),
    ], i * 4)
    let spinValue = p.spinVariation === undefined
      ? p.spin * hash(i)
      : p.spin + p.spinVariation * hash(i)
    if (p.randomSpinDirection && hash(i + 0.5) < 0.5) spinValue = -spinValue
    spin[i] = spinValue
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

// Early Normandy exports used the default size key directly instead of a
// one-key list. Normalize that earlier shape before validating the entry.
function normalizeParticleSize(value: unknown): unknown {
  if (!value || typeof value !== 'object' || !('sizeOverLife' in value)) return value
  const size = value.sizeOverLife
  return pair(size) && size[0] === 0 && size[1] === 1 ? { ...value, sizeOverLife: [size] } : value
}

export async function buildAmbientParticles(gltf: ParsedGltf, activeVariant: string | null = null) {
  const entries: unknown = gltf.scene.userData.ambientParticles
  const group = new THREE.Group()
  group.name = 'AmbientParticles'
  const materials: THREE.ShaderMaterial[] = []
  const parser = gltf.parser
  if (!parser || !Array.isArray(entries)) return { group, materials }
  const textures = new Map<number, Promise<THREE.Texture | null>>()
  for (const raw of entries.map(normalizeParticleSize).filter(particlesEntry).filter(entry => entry.mdVariant === undefined || entry.mdVariant === activeVariant)) {
    const entry: AmbientParticles = raw
    let loading = textures.get(entry.texture)
    if (!loading) {
      loading = parser.getDependency('texture', entry.texture).catch(() => null)
      textures.set(entry.texture, loading)
    }
    const texture = await loading
    if (!texture) continue
    const { geometry, instances } = buildParticleGeometry(entry)
    const mesh = new THREE.Mesh(geometry, makeParticleMaterial(entry, texture, instances / entry.count))
    mesh.position.set(...entry.position)
    // The vertex shader owns spawn placement, wind and billboarding.
    mesh.frustumCulled = false
    group.add(mesh)
    materials.push(mesh.material as THREE.ShaderMaterial)
  }
  return { group, materials }
}