import * as THREE from 'three'
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { particleBlendState } from '../playback/particleBlending.js'
import { alphaSegmentsGlsl, alphaSegmentUniforms, validAlphaSegments, type AlphaSegments } from '../playback/attachmentAlphaCurve.js'
import { softParticleDistance, softParticleFragment, softParticleOutput, softParticleUniforms } from '../playback/softParticleShader.js'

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
type MeshParticle = {
  name: string
  mesh: number
  texture: number
  matrix: number[]
  sortOrigin?: Vec3
  rect: Vec4
  single?: boolean
  fps?: number
  loopFrames?: boolean
  blendFrames?: boolean
  frames?: Vec4[]
  mask?: { texture: number; frames: Vec4[]; scale?: number[] }
  noise?: { texture: number; rect: Vec4; frames?: Vec4[]; speed: number[]; strength: number }
  vertexAnimation?: VertexAnimation
  vertexBirth?: { amplitude: number; maskScaleVariation: number[]; frameSeed: number }
  uvScale?: number[]
  softDepthSlope?: number
  doubleSided?: boolean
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
  start: number
  end: number
  duration: number
  offset: number
  playOnce: boolean
  repeatCount?: number
  prewarm?: number
  motion?: { step: number; keys: number[][]; facing: number[] | null }
  blend: 'additive' | 'premultiplied' | 'alpha'
  lod?: { distances: Vec4; active: [boolean, boolean, boolean, boolean] }
}

const vector = (value: unknown, length: number): value is number[] =>
  Array.isArray(value) && value.length === length && value.every(Number.isFinite)

function isMeshParticle(value: unknown): value is MeshParticle {
  if (!value || typeof value !== 'object') return false
  const p = value as MeshParticle
  return typeof p.name === 'string'
    && [p.mesh, p.texture, p.alphaSteps].every(n => Number.isInteger(n) && n >= 0)
    && vector(p.matrix, 16) && vector(p.color, 3) && vector(p.rect, 4)
    && (p.sortOrigin === undefined || vector(p.sortOrigin, 3))
    && (p.single === undefined || typeof p.single === 'boolean')
    && (p.fps === undefined || (Number.isFinite(p.fps) && p.fps >= 0))
    && (p.frames === undefined || (Array.isArray(p.frames) && p.frames.length >= 1
      && p.frames.length <= 64 && p.frames.every(frame => vector(frame, 4))))
    && (p.fixedBasis === undefined || vector(p.fixedBasis, 9))
    && (p.flow === undefined || (p.flow && Number.isInteger(p.flow.texture) && p.flow.texture >= 0
      && vector(p.flow.rect, 4) && [p.flow.speed, p.flow.strength].every(Number.isFinite)
      && vector(p.flow.uvScale, 2) && vector(p.flow.uvSpeed, 2)))
    && (p.alphaSegments === undefined || validAlphaSegments(p.alphaSegments))
    && (p.uvScale === undefined || vector(p.uvScale, 2))
    && (p.vertexColors === undefined || typeof p.vertexColors === 'boolean')
    && (p.fresnel === undefined || (vector(p.fresnel, 2) && p.fresnel[0] >= 0 && p.fresnel[0] <= 1 && p.fresnel[1] > 0))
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
    && (p.prewarm === undefined || (Number.isFinite(p.prewarm) && p.prewarm >= 0))
    && (p.repeatCount === undefined || (Number.isSafeInteger(p.repeatCount) && p.repeatCount > 0))
    && typeof p.playOnce === 'boolean' && (p.blend === 'additive' || p.blend === 'premultiplied' || p.blend === 'alpha')
    && (p.motion === undefined || (p.motion && Number.isFinite(p.motion.step) && p.motion.step > 0
      && Array.isArray(p.motion.keys) && p.motion.keys.length >= 2 && p.motion.keys.length <= 361
      && [9, 13].includes(p.motion.keys[0]?.length)
      && p.motion.keys.every(key => vector(key, p.motion!.keys[0].length))
      && (p.motion.facing === null || vector(p.motion.facing, 9))))
    && Array.isArray(p.alphaRamp) && p.alphaRamp.length > 0 && p.alphaRamp.length <= 8
    && p.alphaRamp.every((key, index) => vector(key, 4) && (index === 0 || p.alphaRamp[index - 1][0] < key[0]))
    && (p.lod === undefined || (p.lod && vector(p.lod.distances, 4)
      && Array.isArray(p.lod.active) && p.lod.active.length === 4 && p.lod.active.every(v => typeof v === 'boolean')))
}

export function makeMeshParticleMaterial(p: MeshParticle, texture: THREE.Texture, mask: THREE.Texture | null = null,
  flow: THREE.Texture | null = null, noise: THREE.Texture | null = null,
  vertexTexture: THREE.Texture | null = null) {
  const keys = p.alphaRamp.map(key => new THREE.Vector4(...key))
  const frames = (p.frames ?? [p.rect]).map(rect => new THREE.Vector4(...rect))
  return new THREE.ShaderMaterial({
    name: 'AttachmentMeshParticle',
    defines: {
      ALPHA_KEYS: keys.length,
      ALPHA_SEGMENTS: p.alphaSegments?.keys.length ?? 0,
      MESH_NOISE: p.noise && noise ? 1 : 0,
      MESH_VERTEX_ANIMATION: p.vertexAnimation && vertexTexture ? 1 : 0,
      MESH_VERTEX_ANIMATION_MASK: p.vertexAnimation?.masked ? 1 : 0,
      MESH_VERTEX_COLOR: p.vertexColors ? 1 : 0,
      MESH_FRESNEL: p.fresnel ? 1 : 0,
      MESH_NO_SCALE: p.ignoreWorldScale ? 1 : 0,
      MESH_WORLD_FACING: p.worldFacing ? 1 : 0,
      SOFT_PARTICLES: p.softDepthSlope === undefined ? 0 : 1,
      MESH_MOTION: p.motion ? 1 : 0,
      MESH_FIXED_BASIS: p.fixedBasis ? 1 : 0,
      MESH_FLOW: p.flow && flow ? 1 : 0,
      MESH_CAMERA_FACING: p.motion?.facing === null ? 1 : 0,
      FRAME_COUNT: frames.length,
      SINGLE_MESH_PARTICLE: p.single ? 1 : 0,
      MASK_FRAMES: mask ? p.mask?.frames.length ?? 0 : 0,
      MESH_PREMULTIPLIED: p.blend === 'premultiplied' ? 1 : 0,
      PLAY_ONCE: p.playOnce ? 1 : 0,
    },
    uniforms: {
      ...alphaSegmentUniforms(p.alphaSegments),
      ...softParticleUniforms(p.softDepthSlope),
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
      uAlpha: { value: keys },
      uAlphaSteps: { value: p.alphaSteps },
      uTiming: { value: new THREE.Vector4(p.start, Math.min(p.end, p.duration), p.life, p.rate) },
      uDuration: { value: p.duration },
      uRepeatCount: { value: p.repeatCount ?? 0 },
      uPrewarm: { value: p.prewarm ?? 0 },
      uOffset: { value: p.offset },
      uTime: { value: 0 },
      uLodDistances: { value: new THREE.Vector3().fromArray(p.lod?.distances ?? [0, 0, 0]) },
      uLodMask: { value: new THREE.Vector4().fromArray(p.lod?.active.map(Number) ?? [1, 1, 1, 1]) },
    },
    vertexShader: `

      uniform vec3 uLodDistances;
      uniform vec3 uMotionDisplacement;
      uniform mat3 uMotionBasis;
      uniform mat3 uFixedBasis;
      uniform vec4 uLodMask;
      varying vec2 vAtlasUv;
      varying float vLodActive;
      #if MESH_VERTEX_ANIMATION
        uniform sampler2D uVertexTexture;
        uniform vec4 uVertexRect;
        uniform float uVertexAmplitude;
      #endif
      #if MESH_VERTEX_COLOR
        varying vec4 vMeshVertexColor;
      #endif
      #if MESH_FRESNEL
        varying float vMeshFresnel;
        uniform vec2 uFresnel;
      #endif
      #include <common>
      #include <logdepthbuf_pars_vertex>
      ${softParticleDistance}
      void main() {
        vAtlasUv = uv;
        #if MESH_VERTEX_COLOR
          vMeshVertexColor = color;
        #endif
        #if MESH_FRESNEL
          vec3 localNormal = uMotionBasis * normal;
          #if MESH_WORLD_FACING
            vec3 viewNormal = mat3(viewMatrix) * vec3(localNormal.x, localNormal.z, -localNormal.y);
          #elif MESH_CAMERA_FACING
            vec3 viewNormal = localNormal;
          #else
            vec3 viewNormal = mat3(modelViewMatrix) * localNormal;
          #endif
          // The shipped mesh shader passes the signed dot with the camera's forward direction.
          float normalDotCamera = -normalize(viewNormal).z;
          vMeshFresnel = mix(uFresnel.x, 1.0, pow(max(0.0, 1.0 - normalDotCamera), uFresnel.y));
        #endif
        float distanceToEmitter = length(modelViewMatrix[3].xyz);
        int lod = distanceToEmitter < uLodDistances.x ? 0 : distanceToEmitter < uLodDistances.y ? 1
          : distanceToEmitter < uLodDistances.z ? 2 : 3;
        vLodActive = uLodMask[lod];
        vec3 modelPos = position;
        #if MESH_VERTEX_ANIMATION
          vec2 animationUv = uVertexRect.xy + uv * uVertexRect.zw;
          float displacement = textureLod(uVertexTexture, animationUv, 0.0).r * 2.0 - 1.0;
          #if MESH_VERTEX_COLOR && MESH_VERTEX_ANIMATION_MASK
            displacement *= color.r;
          #endif
          modelPos += normal * (displacement * uVertexAmplitude);
        #endif
        vec4 center;
        #if MESH_MOTION
          center = modelViewMatrix * vec4(uMotionDisplacement, 1.0);
          vec3 local = uMotionBasis * modelPos;
          #if MESH_CAMERA_FACING && MESH_NO_SCALE
            center.xyz += local;
          #elif MESH_CAMERA_FACING
            center.xyz += local * length(modelViewMatrix[0].xyz);
          #elif MESH_WORLD_FACING
            center.xyz += mat3(viewMatrix) * vec3(local.x, local.z, -local.y);
          #elif MESH_NO_SCALE
            mat3 socket = mat3(normalize(modelViewMatrix[0].xyz), normalize(modelViewMatrix[1].xyz),
                               normalize(modelViewMatrix[2].xyz));
            center.xyz += socket * local;
          #else
            center.xyz += mat3(modelViewMatrix) * local;
          #endif
        #elif MESH_FIXED_BASIS
          center = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          mat3 socket = mat3(normalize(modelViewMatrix[0].xyz), normalize(modelViewMatrix[1].xyz),
                             normalize(modelViewMatrix[2].xyz));
          center.xyz += socket * uFixedBasis * position;
        #else
          center = modelViewMatrix * vec4(position, 1.0);
        #endif
        #if SOFT_PARTICLES
          vSoftDistance = -center.z;
        #endif
        gl_Position = projectionMatrix * center;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: `
      uniform sampler2D uSprite;
      uniform vec2 uMeshUvScale;
      uniform vec2 uMaskUvScale;
      uniform vec4 uUvMotion;
      #if MESH_NOISE
        uniform sampler2D uNoise;
        uniform vec4 uNoiseRect;
        uniform vec2 uNoiseSpeed;
        uniform float uNoiseStrength;
      #endif
      #if MESH_FLOW
        uniform sampler2D uFlow;
        uniform vec4 uFlowRect;
        uniform vec2 uFlowRateAndStrength;
        uniform vec2 uFlowUvScale;
        uniform vec2 uFlowUvSpeed;
      #endif
      uniform vec4 uRects[FRAME_COUNT];
      uniform int uVertexFrame;
      uniform float uFps;
      uniform float uLoopFrames;
      uniform float uBlendFrames;
      #if MASK_FRAMES > 0
        uniform sampler2D uMask;
        uniform vec4 uMaskRects[MASK_FRAMES];
      #endif
      uniform vec3 uColor;
      uniform vec4 uAlpha[ALPHA_KEYS];
      uniform int uAlphaSteps;
      uniform vec4 uTiming;
      uniform float uDuration;
      uniform float uRepeatCount;
      uniform float uPrewarm;
      uniform float uOffset;
      uniform float uTime;
      varying vec2 vAtlasUv;
      varying float vLodActive;
      #if MESH_VERTEX_COLOR
        varying vec4 vMeshVertexColor;
      #endif
      #if MESH_FRESNEL
        varying float vMeshFresnel;
        uniform vec2 uFresnel;
      #endif
      #include <logdepthbuf_pars_fragment>
      ${softParticleFragment}
      ${alphaSegmentsGlsl}

      float opacityAt(float t) {
        if (t <= uAlpha[0].x) return uAlpha[0].y;
        for (int i = 1; i < ALPHA_KEYS; i++) {
          vec4 a = uAlpha[i - 1];
          vec4 b = uAlpha[i];
          if (t < b.x) {
            if ((uAlphaSteps & (1 << (i - 1))) != 0) return a.y;
            float d = b.x - a.x;
            float u = (t - a.x) / d;
            float p = a.y + d * a.z / 3.0;
            float q = b.y - d * a.w / 3.0;
            return mix(mix(mix(a.y, p, u), mix(p, q, u), u),
                       mix(mix(p, q, u), mix(q, b.y, u), u), u);
          }
        }
        return uAlpha[ALPHA_KEYS - 1].y;
      }

      float birthsAt(float time) {
        return floor(max(0.0, min(time, uTiming.y) - uTiming.x) * uTiming.w);
      }

      void main() {
        float elapsed = uTime - uOffset + uPrewarm;
        if (uTime < uOffset || vLodActive < 0.5 || (uRepeatCount > 0.0 && elapsed >= uDuration * uRepeatCount)) discard;
        #if PLAY_ONCE
          float phase = elapsed;
        #else
          float phase = mod(elapsed, uDuration);
        #endif
        #if SINGLE_MESH_PARTICLE
          if (phase < uTiming.x) discard;
          float birth = uTiming.x + floor((phase - uTiming.x) / uTiming.z) * uTiming.z;
          if (birth >= uTiming.y) discard;
          float age = phase - birth;
          float count = 1.0;
        #else
          float born = birthsAt(phase);
          float count = born - birthsAt(phase - uTiming.z);
          if (count < 1.0) discard;
          float age = phase - uTiming.x - born / uTiming.w;
        #endif
        #include <logdepthbuf_fragment>
        float frameAt = age * uFps;
        float frameNumber = floor(frameAt);
        int frame = int(uLoopFrames > 0.5 ? mod(frameNumber, float(FRAME_COUNT))
          : min(frameNumber, float(FRAME_COUNT - 1)));
        #if MESH_VERTEX_ANIMATION
          frame = uVertexFrame;
        #endif
        vec4 rect = uRects[frame];
        vec2 albedoUv = rect.xy + vAtlasUv * rect.zw * uMeshUvScale + uUvMotion.xy;
        #if MESH_NOISE
          float rawNoise = texture2D(uNoise, uNoiseRect.xy + vAtlasUv * uNoiseRect.zw + age * uNoiseSpeed).r;
        #endif
        #if MESH_FLOW
          vec2 uv = rect.xy + (albedoUv - rect.xy) * uFlowUvScale + age * uFlowUvSpeed;
          vec2 direction = texture2D(uFlow, uFlowRect.xy + vAtlasUv * uFlowRect.zw).rg * 2.0 - 1.0;
          #if MESH_NOISE
            direction *= rawNoise * uNoiseStrength;
          #endif
          vec2 flowPhases = fract(age * uFlowRateAndStrength.x + vec2(0.0, 0.5)) - 0.5;
          vec2 offsets = flowPhases * uFlowRateAndStrength.y;
          vec4 sprite = mix(texture2D(uSprite, uv + direction * offsets.x),
                            texture2D(uSprite, uv + direction * offsets.y), abs(flowPhases.x * 2.0));
        #else
          #if MESH_NOISE
            albedoUv += vec2((rawNoise * 2.0 - 1.0) * uNoiseStrength);
          #endif
          vec4 sprite = texture2D(uSprite, albedoUv);
        #endif
        #if FRAME_COUNT > 1
          if (uBlendFrames > 0.5) {
            int nextFrame = uLoopFrames > 0.5 ? (frame + 1) % FRAME_COUNT : min(frame + 1, FRAME_COUNT - 1);
            vec4 nextRect = uRects[nextFrame];
            sprite = mix(sprite, texture2D(uSprite, nextRect.xy + vAtlasUv * nextRect.zw), fract(frameAt));
          }
        #endif
        #if ALPHA_SEGMENTS > 0
          float opacity = segmentedAlpha(age / uTiming.z);
        #else
          float opacity = opacityAt(age / uTiming.z);
        #endif
        vec4 color = sprite * vec4(uColor, clamp(opacity, 0.0, 1.0));
        #if MESH_VERTEX_COLOR
          #if MESH_VERTEX_ANIMATION_MASK
            color.a *= vMeshVertexColor.a;
          #else
            color *= vMeshVertexColor;
          #endif
        #endif
        #if MESH_FRESNEL
          color.a *= vMeshFresnel;
        #endif
        #if MASK_FRAMES > 0
          vec4 maskRect = uMaskRects[min(frame, MASK_FRAMES - 1)];
          color *= texture2D(uMask, maskRect.xy + vAtlasUv * maskRect.zw * uMaskUvScale + uUvMotion.zw);
        #endif
        #if MESH_PREMULTIPLIED
          // The mesh shader uses ONE, INV_SRC_ALPHA without the sprite shader's fuse step.
          // Composite identical stationary births as a geometric series.
          if (count > 1.0) {
            float coverage = 1.0 - pow(1.0 - color.a, count);
            color.rgb *= color.a > 0.0 ? coverage / color.a : count;
            color.a = coverage;
          }
        #else
          color.rgb *= count;
        #endif
        gl_FragColor = color;
        ${softParticleOutput(p.blend)}
      }`,
    ...particleBlendState(p.blend),
    side: p.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
    vertexColors: p.vertexColors === true,
    transparent: true,
    depthWrite: false,
    depthFunc: THREE.LessDepth,
  })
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

function bindMeshMotion(mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>, p: MeshParticle) {
  if (!p.motion) return
  const { step, keys, facing } = p.motion
  const basis = facing && !p.worldFacing && new THREE.Matrix3().fromArray(facing)
  const angles = new THREE.Euler(0, 0, 0, 'ZYX')
  const rotation = new THREE.Matrix4()
  const rotationBasis = new THREE.Matrix3()
  const pose = new THREE.Matrix3()
  const values = new Array<number>(keys[0].length)
  const { uniforms } = mesh.material
  const animation = p.vertexAnimation
  const birth = p.vertexBirth
  const frameCount = p.frames?.length ?? 1
  const initialFrame = animation?.randomFrameOnStart && birth ? birth.frameSeed % frameCount : 0
  if (p.mask && birth) uniforms.uMaskUvScale.value.add(new THREE.Vector2().fromArray(birth.maskScaleVariation))
  mesh.frustumCulled = false
  mesh.onBeforeRender = () => {
    const elapsed = Math.max(0, uniforms.uTime.value - p.offset) + (p.prewarm ?? 0)
    const phase = p.playOnce ? elapsed : elapsed % p.duration
    const age = THREE.MathUtils.clamp(phase - p.start, 0, p.life)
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

export async function buildAttachmentMeshParticles({ scene, parser }: { scene: THREE.Object3D; parser?: GLTF['parser'] }) {
  const group = new THREE.Group()
  group.name = 'AttachmentMeshParticles'
  const materials: THREE.ShaderMaterial[] = []
  const rows: unknown = scene.userData.ambientMeshParticles
  if (!parser || !Array.isArray(rows)) return { group, materials }
  const meshes = await Promise.all(rows.filter(isMeshParticle).map(async p => {
    const [source, texture, mask, flow, noise, vertex] = await Promise.all([
      parser.getDependency('mesh', p.mesh).catch(() => null),
      parser.getDependency('texture', p.texture).catch(() => null),
      p.mask ? parser.getDependency('texture', p.mask.texture).catch(() => null) : null,
      p.flow ? parser.getDependency('texture', p.flow.texture).catch(() => null) : null,
      p.noise ? parser.getDependency('texture', p.noise.texture).catch(() => null) : null,
      p.vertexAnimation ? parser.getDependency('texture', p.vertexAnimation.texture).catch(() => null) : null,
    ])
    if (!(source instanceof THREE.Mesh) || !source.geometry.hasAttribute('uv') || !texture
      || (p.mask && !mask) || (p.flow && !flow) || (p.noise && !noise)
      || (p.vertexAnimation && (!vertex || !source.geometry.hasAttribute('normal')))
      || (p.vertexColors && source.geometry.getAttribute('color')?.itemSize !== 4)) return null
    const material = makeMeshParticleMaterial(p, texture, mask, flow, noise, vertex)
    const mesh = new THREE.Mesh(source.geometry, material)
    mesh.name = p.name
    mesh.matrixAutoUpdate = false
    mesh.matrix.fromArray(p.matrix)
    bindMeshMotion(mesh, p)
    if (p.sortOrigin) mesh.userData.attachmentParticleSortOrigin = new THREE.Vector3().fromArray(p.sortOrigin)
    return mesh
  }))
  for (const mesh of meshes) {
    if (!mesh) continue
    group.add(mesh)
    materials.push(mesh.material)
  }
  return { group, materials }
}
