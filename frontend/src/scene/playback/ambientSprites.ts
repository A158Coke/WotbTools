import * as THREE from 'three'
import { alphaSegmentsGlsl, alphaSegmentUniforms, validAlphaSegments } from './attachmentAlphaCurve.js'
import type { AlphaSegments } from './attachmentAlphaCurve.js'
import type { ParsedGltf } from '../sceneryAssembly.js'
import { isFuseBlendEdges, isParticleBlend, particleBlendOutput, particleBlendState, particleBlendUniforms } from './particleBlending.js'
import type { ParticleBlend } from './particleBlending.js'
import { softParticleDistance, softParticleFragment, softParticleOutput,
  softParticleUniforms, softParticleVertex } from './softParticleShader.js'

type Pair = [number, number]
type SizeKey = [number, number, number, number]
type Vec3 = [number, number, number]
type Axis = 'camera' | 'x' | 'y' | 'z'
type Lod = { distances: number[]; active: boolean[] }

interface AmbientSprite {
  texture: number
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
  fuseBlendEdges?: [number, number]
  lod?: Lod
  nativeLife?: boolean
  sortOrigin?: Vec3
  fresnel?: Pair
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
  follow?: { step: number; keys: Vec3[] }
}

const axes = { camera: 0, x: 1, y: 2, z: 3 }
const vector = (v: unknown, length: number) => Array.isArray(v) && v.length === length && v.every(Number.isFinite)
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const ramp = (keys: unknown): keys is SizeKey[] =>
  Array.isArray(keys) && keys.length >= 1 && keys.length <= 8
    && keys.every((key, i) => vector(key, 4) && (i === 0 || key[0] > keys[i - 1][0]))

function rampUniform(keys?: SizeKey[]) {
  if (!keys) return []
  const values = keys.map(key => new THREE.Vector4(...key))
  return Array.from({ length: 8 }, (_, index) => values[Math.min(index, values.length - 1)])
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
    && (p.rotation === undefined || finite(p.rotation))
    && (p.nativeRotation === undefined || vector(p.nativeRotation, 3))
    && (p.prewarm === undefined || (Number.isFinite(p.prewarm) && p.prewarm >= 0))
    && (p.repeatCount === undefined || (Number.isSafeInteger(p.repeatCount) && p.repeatCount > 0))
    && (p.playOnce === undefined || typeof p.playOnce === 'boolean')
    && (p.alphaSegments === undefined || validAlphaSegments(p.alphaSegments))
    && (p.frameSpeed === undefined || (validAlphaSegments(p.frameSpeed) && p.frameSpeed.keys.every(key => key[1] >= 0)))
    && (p.alphaRamp === undefined || (ramp(p.alphaRamp) && Number.isInteger(p.alphaSteps)
      && p.alphaSteps! >= 0 && p.alphaSteps! < 1 << (p.alphaRamp.length - 1)))
    && (p.randomFrameOnStart === undefined || typeof p.randomFrameOnStart === 'boolean')
    && (!p.randomFrameOnStart || (Number.isSafeInteger(p.randomFrameSeed) && p.randomFrameSeed! >= 0))
    && (p.sizeRamp === undefined || (Array.isArray(p.sizeRamp) && p.sizeRamp.length === 2
      && p.sizeRamp.every(ramp)))
    && (p.colorRamp === undefined || (Array.isArray(p.colorRamp) && p.colorRamp.length > 0
      && p.colorRamp.length <= 24 && p.colorRamp.every((key, i) =>
        vector(key, 4) && (i === 0 || key[0] > p.colorRamp![i - 1][0]))))
    && (p.follow === undefined || (p.follow && Number.isFinite(p.follow.step) && p.follow.step > 0
      && Array.isArray(p.follow.keys) && p.follow.keys.length >= 2 && p.follow.keys.length <= 361
      && p.follow.keys.every(key => vector(key, 3))))
    && (p.pivot === undefined || vector(p.pivot, 2))
    && (p.offset === undefined || (finite(p.offset) && p.offset >= 0))
    && (p.emitterOffset === undefined || (p.ignoreWorldScale === true && vector(p.emitterOffset, 3)))
    && (p.ignoreWorldScale === undefined || typeof p.ignoreWorldScale === 'boolean')
    && (p.fuseBlendEdges === undefined || (p.blend === 'fuse-add' && isFuseBlendEdges(p.fuseBlendEdges)))
    && (p.softDepthSlope === undefined || (finite(p.softDepthSlope) && p.softDepthSlope > 0))
    && (p.basis === undefined || vector(p.basis, 4))
    && (p.lod === undefined || (!!p.lod && vector(p.lod.distances, 4)
      && Array.isArray(p.lod.active) && p.lod.active.length === 4
      && p.lod.active.every((active) => typeof active === 'boolean')))
}

function nativeSpriteBasis(axis: Axis, [x, y, z]: Vec3): THREE.Matrix3 {
  const [cx, cy, cz] = [Math.cos(x), Math.cos(y), Math.cos(z)]
  const [sx, sy, sz] = [Math.sin(x), Math.sin(y), Math.sin(z)]
  const rotation = new THREE.Matrix3().set(
    cx * cz, cy * sz + sy * cz * sx, sy * sz - cy * cz * sx,
    -cx * sz, cy * cz - sy * sz * sx, sy * cz + cy * sz * sx,
    sx, -sy * cx, cy * cx,
  )
  // AppendSimpleParticles uses the unswapped basis table. The mesh particle
  // path requests the other order for Y and Z, so its basis cannot be reused.
  const basis = new THREE.Matrix3()
  if (axis === 'x') basis.set(0, 0, 1, 1, 0, 0, 0, 1, 0)
  else if (axis === 'y') basis.set(1, 0, 0, 0, 0, -1, 0, 1, 0)
  else if (axis === 'z') basis.set(0, 1, 0, 1, 0, 0, 0, 0, -1)
  else basis.set(-1, 0, 0, 0, -1, 0, 0, 0, 1)
  return basis.multiply(rotation)
}

export function makeSpriteMaterial(p: AmbientSprite, texture: THREE.Texture): THREE.ShaderMaterial {
  const curve = Array.isArray(p.alpha) ? p.alpha : [[0, p.alpha]]
  texture.colorSpace = THREE.NoColorSpace
  return new THREE.ShaderMaterial({
    defines: {
      SOFT_PARTICLES: p.softDepthSlope === undefined ? 0 : 1,
      NATIVE_LIFE: p.nativeLife ? 1 : 0, COLOR_KEYS: p.colorRamp?.length ?? 0,
      FRAME_COUNT: p.frames.length, FADE_KEYS: curve.length, DISPLAY_LOD: p.lod ? 1 : 0,
      FRESNEL_ALPHA: p.fresnel ? 1 : 0, RANDOM_FRAME: p.randomFrameOnStart ? 1 : 0,
      SIZE_KEYS: p.sizeRamp ? 8 : 0, ALPHA_RAMP: p.alphaRamp ? 1 : 0,
      ALPHA_SEGMENTS: p.alphaSegments?.keys.length ?? 0,
      NATIVE_ROTATION: p.nativeRotation ? 1 : 0, PLAY_ONCE: p.playOnce ? 1 : 0,
      FRAME_SPEED_KEYS: p.frameSpeed?.keys.length ?? 0,
      IGNORE_WORLD_SCALE: p.ignoreWorldScale ? 1 : 0,
    },
    uniforms: {
      ...softParticleUniforms(p.softDepthSlope),
      ...alphaSegmentUniforms(p.alphaSegments),
      ...(p.frameSpeed ? {
        uFrameSpeed: { value: p.frameSpeed.keys.map(key => new THREE.Vector4(...key)) },
        uFrameSpeedHold: { value: p.frameSpeed.hold },
      } : {}),
      ...particleBlendUniforms(p.blend, p.fuseBlendEdges),
      uTime: { value: 0 },
      uEmitterOffset: { value: new THREE.Vector3(...(p.emitterOffset ?? [0, 0, 0])) },
      uFollowOffset: { value: new THREE.Vector3() },
      uSprite: { value: texture },
      uSize: { value: new THREE.Vector2(...p.size) },
      uFresnel: { value: new THREE.Vector2(...(p.fresnel ?? [0, 1])) },
      uSizeRampX: { value: rampUniform(p.sizeRamp?.[0]) },
      uSizeRampY: { value: rampUniform(p.sizeRamp?.[1]) },
      uAlphaRamp: { value: rampUniform(p.alphaRamp) },
      uAlphaRampCount: { value: p.alphaRamp?.length ?? 0 },
      uAlphaSteps: { value: p.alphaSteps ?? 0 },
      uSizeKeyCount: { value: new THREE.Vector2(p.sizeRamp?.[0].length ?? 0, p.sizeRamp?.[1].length ?? 0) },
      uFrameSeed: { value: p.randomFrameSeed ?? 0 },
      uRotation: { value: p.rotation ?? 0 },
      uNativeBasis: { value: nativeSpriteBasis(p.axes, p.nativeRotation ?? [0, 0, 0]) },
      uPivot: { value: new THREE.Vector2(...(p.pivot ?? [0, 0])) },
      uColor: { value: new THREE.Vector3(...p.color) },
      uColorRamp: { value: p.colorRamp?.map(key => new THREE.Vector4(...key)) ?? [] },
      uAtlas: { value: p.frames.map((frame) => new THREE.Vector4(frame[0], frame[1], frame[2], frame[3])) },
      uTrim: { value: p.frames.map((frame) => new THREE.Vector4(frame[4], frame[5], frame[6], frame[7])) },
      uAlpha: { value: curve.map(([t, value]) => new THREE.Vector2(t, value)) },
      uDuration: { value: p.duration },
      uRepeatCount: { value: p.repeatCount ?? 0 },
      uPrewarm: { value: p.prewarm ?? 0 },
      uLife: { value: p.life },
      uOffset: { value: p.offset ?? 0 },
      uInterval: { value: new THREE.Vector2(p.start, p.end) },
      uFps: { value: p.fps },
      uLoopFrames: { value: Number(p.loopFrames) },
      uBlendFrames: { value: Number(p.blendFrames) },
      uAxis: { value: axes[p.axes] },
      uLodDistances: { value: new THREE.Vector4(...(p.lod?.distances ?? [0, 0, 0, 0])) },
      uLodMask: { value: new THREE.Vector4(...(p.lod?.active.map(Number) ?? [1, 1, 1, 1])) },
    },
    vertexShader: `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      ${softParticleDistance}
      uniform float uTime;
      uniform vec3 uEmitterOffset;
      uniform vec3 uFollowOffset;
      uniform float uDuration;
      uniform float uRepeatCount;
      uniform float uPrewarm;
      uniform float uLife;
      uniform float uOffset;
      uniform vec2 uInterval;
      uniform float uFps;
      uniform float uLoopFrames;
      uniform float uBlendFrames;
      uniform int uAxis;
      #if COLOR_KEYS > 0
        uniform vec4 uColorRamp[COLOR_KEYS];
        varying vec3 vColor;
      #endif
      uniform vec2 uSize;
      #if NATIVE_ROTATION
        uniform mat3 uNativeBasis;
      #else
        uniform float uRotation;
      #endif
      #if FRESNEL_ALPHA
        uniform vec2 uFresnel;
      #endif
      #if RANDOM_FRAME
        uniform float uFrameSeed;
      #endif
      #if SIZE_KEYS > 0
        uniform vec4 uSizeRampX[SIZE_KEYS];
        uniform vec4 uSizeRampY[SIZE_KEYS];
        uniform vec2 uSizeKeyCount;
      #endif
      #if ALPHA_RAMP
        uniform vec4 uAlphaRamp[8];
        uniform int uAlphaRampCount;
        uniform int uAlphaSteps;
      #endif
      #if SIZE_KEYS > 0 || ALPHA_RAMP
        float nativeCurveAt(vec4 keys[8], int count, int steps, float t) {
          if (t <= keys[0].x || count == 1) return keys[0].y;
          for (int i = 1; i < 8; i++) {
            vec4 a = keys[i - 1];
            vec4 b = keys[i];
            if (i == count) return a.y;
            if (t < b.x) {
              if ((steps & (1 << (i - 1))) != 0) return a.y;
              float d = b.x - a.x;
              float u = (t - a.x) / d;
              float p = a.y + d * a.z / 3.0;
              float q = b.y - d * a.w / 3.0;
              float lo = mix(mix(a.y, p, u), mix(p, q, u), u);
              float hi = mix(mix(p, q, u), mix(q, b.y, u), u);
              return mix(lo, hi, u);
            }
          }
          return keys[7].y;
        }
      #endif
      ${alphaSegmentsGlsl}
      uniform vec2 uPivot;
      uniform vec4 uAtlas[FRAME_COUNT];
      uniform vec4 uTrim[FRAME_COUNT];
      uniform vec2 uAlpha[FADE_KEYS];
      uniform vec4 uLodDistances;
      uniform vec4 uLodMask;
      varying vec2 vAtlasUv;
      varying vec2 vNextUv;
      varying float vFrameBlend;
      varying float vOpacity;

      float opacityAt(float t) {
        float alpha = uAlpha[0].y;
        for (int i = 1; i < FADE_KEYS; i++) {
          vec2 a = uAlpha[i - 1];
          vec2 b = uAlpha[i];
          alpha = mix(a.y, b.y, clamp((t - a.x) / (b.x - a.x), 0.0, 1.0));
          if (t < b.x) break;
        }
        return alpha;
      }

      #if FRAME_SPEED_KEYS > 0
        uniform vec4 uFrameSpeed[FRAME_SPEED_KEYS];
        uniform int uFrameSpeedHold[FRAME_SPEED_KEYS];

        float frameSpeedIntegral(float t) {
          float total = min(t, uFrameSpeed[0].x) * uFrameSpeed[0].y;
          for (int i = 1; i < FRAME_SPEED_KEYS; i++) {
            vec4 a = uFrameSpeed[i - 1];
            vec4 b = uFrameSpeed[i];
            float span = b.x - a.x;
            float covered = clamp(t - a.x, 0.0, span);
            if (covered <= 0.0) continue;
            if (uFrameSpeedHold[i - 1] != 0) {
              total += a.y * covered;
            } else {
              float u = covered / span;
              float p = a.y + span * a.z / 3.0;
              float q = b.y - span * a.w / 3.0;
              total += covered * (a.y + u * (1.5 * (p - a.y)
                + u * (a.y - 2.0 * p + q + u * 0.25 * (b.y - a.y + 3.0 * (p - q)))));
            }
          }
          vec4 lastKey = uFrameSpeed[FRAME_SPEED_KEYS - 1];
          return total + max(t - lastKey.x, 0.0) * lastKey.y;
        }
      #endif

      void main() {
        float elapsed = max(uTime - uOffset, 0.0) + uPrewarm;
        #if PLAY_ONCE
          float effectTime = elapsed;
        #else
          float effectTime = mod(elapsed, uDuration);
        #endif
        float layerTime = max(effectTime - uInterval.x, 0.0);
        float age = mod(layerTime, uLife);
        vec4 center = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        mat3 viewBasis = mat3(modelViewMatrix);
        #if IGNORE_WORLD_SCALE
          viewBasis = mat3(normalize(viewBasis[0]), normalize(viewBasis[1]), normalize(viewBasis[2]));
          center.xyz += viewBasis * uEmitterOffset;
        #endif
        center.xyz += viewBasis * uFollowOffset;
        #if NATIVE_LIFE
          // The layer end time gates births. Its last live particle completes its life.
          bool activeLayer = uInterval.x + floor(layerTime / uLife) * uLife < min(uInterval.y, uDuration);
        #else
          bool activeLayer = effectTime < uInterval.y;
        #endif
        #if ALPHA_SEGMENTS > 0
          float opacity = segmentedAlpha(age / uLife);
        #elif ALPHA_RAMP
          float opacity = nativeCurveAt(uAlphaRamp, uAlphaRampCount, uAlphaSteps, age / uLife);
        #else
          float opacity = opacityAt(age / uLife);
        #endif
        bool playing = uRepeatCount == 0.0 || elapsed < uDuration * uRepeatCount;
        vOpacity = (playing && uTime >= uOffset && effectTime >= uInterval.x && activeLayer)
          ? clamp(opacity, 0.0, 1.0) : 0.0;
        #if COLOR_KEYS > 0
          float normalizedAge = age / uLife;
          vColor = uColorRamp[0].yzw;
          for (int i = 1; i < COLOR_KEYS; i++) {
            vec4 a = uColorRamp[i - 1];
            vec4 b = uColorRamp[i];
            vColor = mix(a.yzw, b.yzw, clamp((normalizedAge - a.x) / (b.x - a.x), 0.0, 1.0));
            if (normalizedAge < b.x) break;
          }
        #endif
        #if DISPLAY_LOD == 1
          float dist = length(center.xyz);
          int lod = dist < uLodDistances.x ? 0 : dist < uLodDistances.y ? 1 : dist < uLodDistances.z ? 2 : 3;
          vOpacity *= uLodMask[lod];
        #endif
        float frameClock = age * uFps;
        #if FRAME_SPEED_KEYS > 0
          frameClock = max(0.0, frameSpeedIntegral(age / uLife) * uLife * uFps);
        #endif
        float frameNumber = floor(frameClock);
        #if RANDOM_FRAME
          // The client picks one random starting frame per birth. A seeded
          // draw gives each preview a reproducible frame when it is replayed.
          float spawn = floor(layerTime / uLife);
          float effectCycle = floor(max(uTime - uOffset, 0.0) / uDuration);
          float frameRandom = fract(sin(dot(vec3(uFrameSeed, spawn, effectCycle), vec3(12.9898, 78.233, 23.014))) * 43758.5453);
          frameNumber += floor(frameRandom * float(FRAME_COUNT));
        #endif
        int frame = int(uLoopFrames > 0.5 ? mod(frameNumber, float(FRAME_COUNT)) : min(frameNumber, float(FRAME_COUNT - 1)));
        vec2 corner = vec2(uv.x, 1.0 - uv.y);
        vAtlasUv = uAtlas[frame].xy + corner * uAtlas[frame].zw;
        int nextFrame = uLoopFrames > 0.5 ? (frame + 1) % FRAME_COUNT : min(frame + 1, FRAME_COUNT - 1);
        vNextUv = uAtlas[nextFrame].xy + corner * uAtlas[nextFrame].zw;
        vFrameBlend = fract(frameClock) * uBlendFrames;
        vec2 size = uSize;
        #if SIZE_KEYS > 0
          float normalizedSizeAge = age / uLife;
          size *= vec2(nativeCurveAt(uSizeRampX, int(uSizeKeyCount.x), 0, normalizedSizeAge),
                       nativeCurveAt(uSizeRampY, int(uSizeKeyCount.y), 0, normalizedSizeAge));
        #endif
        vec2 trimPosition = uTrim[frame].xy + corner * uTrim[frame].zw - 0.5;
        #if NATIVE_ROTATION
          mat3 basis = uNativeBasis;
          vec2 pos = (trimPosition - 0.5 * uPivot) * size;
          if (uAxis != 0) {
            basis = viewBasis * basis;
            // Native fixed sprites add the X pivot to the left extent and
            // subtract the Y pivot from the first V edge.
            pos.y = (-trimPosition.y - 0.5 * uPivot.y) * size.y;
          }
          center.xyz += basis * vec3(-pos.x, pos.y, 0.0);
          #if FRESNEL_ALPHA
            float facing = abs(normalize(basis[2]).z);
          #endif
        #else
          vec2 pos = (trimPosition - 0.5 * uPivot) * size;
          float c = cos(uRotation);
          float s = sin(uRotation);
          pos = vec2(c * pos.x - s * pos.y, s * pos.x + c * pos.y);
          if (uAxis == 0) center.xy += vec2(pos.x, -pos.y);
          else if (uAxis == 1) center.xyz += viewBasis * vec3(0.0, -pos.x, pos.y);
          else if (uAxis == 2) center.xyz += viewBasis * vec3(-pos.x, 0.0, pos.y);
          else center.xyz += viewBasis * vec3(pos.y, -pos.x, 0.0);
          #if FRESNEL_ALPHA
            vec3 axis = uAxis == 1 ? vec3(1.0, 0.0, 0.0)
              : uAxis == 2 ? vec3(0.0, 1.0, 0.0) : vec3(0.0, 0.0, 1.0);
            float facing = uAxis == 0 ? 1.0 : abs(normalize(viewBasis * axis).z);
          #endif
        #endif
        #if FRESNEL_ALPHA
          // ParticleRenderObject passes 1 - abs(cameraForward · normal) to
          // Schlick, and particle-materials-vp.sl multiplies the result.
          vOpacity *= (uFresnel.x + (1.0 - uFresnel.x) * pow(clamp(facing, 0.0, 1.0), uFresnel.y));
        #endif
        ${softParticleVertex}
        gl_Position = projectionMatrix * center;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: `
      uniform sampler2D uSprite;
      uniform vec3 uColor;
      #if COLOR_KEYS > 0
        varying vec3 vColor;
      #endif
      varying vec2 vAtlasUv;
      varying vec2 vNextUv;
      varying float vFrameBlend;
      varying float vOpacity;
      #include <logdepthbuf_pars_fragment>
      ${softParticleFragment}
      uniform vec2 uFuseBlendEdges;
      void main() {
        if (vOpacity <= 0.0) discard;
        #include <logdepthbuf_fragment>
        vec4 sprite = mix(texture2D(uSprite, vAtlasUv), texture2D(uSprite, vNextUv), vFrameBlend);
        #if COLOR_KEYS > 0
          gl_FragColor = vec4(sprite.rgb * vColor, sprite.a * vOpacity);
        #else
          gl_FragColor = vec4(sprite.rgb * uColor, sprite.a * vOpacity);
        #endif
        ${softParticleOutput(p.blend)}
        ${particleBlendOutput(p.blend)}
      }`,
    ...particleBlendState(p.blend),
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
}

export async function buildAmbientSprites(gltf: ParsedGltf) {
  const entries: unknown = gltf.scene.userData.ambientSprites
  const group = new THREE.Group()
  group.name = 'AmbientSprites'
  const materials: THREE.ShaderMaterial[] = []
  const parser = gltf.parser
  if (!parser || !Array.isArray(entries)) return { group, materials }
  const textures = new Map<number, Promise<THREE.Texture | null>>()
  for (const entry of entries.filter(ambientSprite)) {
    let loading = textures.get(entry.texture)
    if (!loading) {
      loading = parser.getDependency('texture', entry.texture).catch(() => null)
      textures.set(entry.texture, loading)
    }
    const texture = await loading
    if (!texture) continue
    const material = makeSpriteMaterial(entry, texture)
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(), material)
    mesh.position.set(...entry.position)
    if (entry.basis) mesh.quaternion.fromArray(entry.basis)
    if (entry.follow) {
      const { step, keys } = entry.follow
      const { uTime, uFollowOffset } = material.uniforms
      mesh.onBeforeRender = () => {
        const elapsed = Math.max(0, uTime.value - (entry.offset ?? 0))
        const age = entry.playOnce ? elapsed : elapsed % entry.duration
        const f = Math.min(age / step, keys.length - 1)
        const i = Math.floor(f)
        const a = keys[i]
        const b = keys[Math.min(i + 1, keys.length - 1)]
        uFollowOffset.value.set(THREE.MathUtils.lerp(a[0], b[0], f - i),
          THREE.MathUtils.lerp(a[1], b[1], f - i), THREE.MathUtils.lerp(a[2], b[2], f - i))
        material.uniformsNeedUpdate = true
      }
    }
    if (entry.sortOrigin) mesh.userData.attachmentParticleSortOrigin = new THREE.Vector3().fromArray(entry.sortOrigin)
    // The vertex shader owns the trimmed sprite size and orientation.
    mesh.frustumCulled = false
    group.add(mesh)
    materials.push(material)
  }
  return { group, materials }
}
