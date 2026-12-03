import * as THREE from 'three'
import type { ParsedGltf } from '../sceneryAssembly.js'

type Pair = [number, number]
type Vec3 = [number, number, number]
type Axis = 'camera' | 'x' | 'y' | 'z'
type Lod = { distances: number[]; active: boolean[] }

interface AmbientSprite {
  texture: number
  frames: number[][]
  position: Vec3
  mdVariant?: string
  size: Pair
  axes: Axis
  blend: 'alpha' | 'additive'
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
  lod?: Lod
}

const axes = { camera: 0, x: 1, y: 2, z: 3 }
const vector = (v: unknown, length: number) => Array.isArray(v) && v.length === length && v.every(Number.isFinite)
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

function ambientSprite(value: unknown): value is AmbientSprite {
  if (!value || typeof value !== 'object') return false
  const p = value as AmbientSprite
  return Number.isSafeInteger(p.texture) && p.texture >= 0
    && Array.isArray(p.frames) && p.frames.length > 0 && p.frames.length <= 64
    && p.frames.every((f) => vector(f, 8))
    && vector(p.position, 3) && vector(p.size, 2) && p.size.every((v) => v > 0)
    && Object.prototype.hasOwnProperty.call(axes, p.axes)
    && (p.blend === 'alpha' || p.blend === 'additive') && vector(p.color, 3)
    && [p.duration, p.life, p.start, p.end, p.fps].every(finite)
    && p.duration > 0 && p.life > 0 && p.start >= 0 && p.end > p.start && p.fps >= 0
    && typeof p.loopFrames === 'boolean' && typeof p.blendFrames === 'boolean'
    && (finite(p.alpha) || (Array.isArray(p.alpha) && p.alpha.length > 0
      && p.alpha.length <= 16 && p.alpha.every((k) => vector(k, 2))))
    && (p.pivot === undefined || vector(p.pivot, 2))
    && (p.offset === undefined || (finite(p.offset) && p.offset >= 0))
    && (p.lod === undefined || (!!p.lod && vector(p.lod.distances, 4)
      && Array.isArray(p.lod.active) && p.lod.active.length === 4
      && p.lod.active.every((active) => typeof active === 'boolean')))
}

function makeMaterial(p: AmbientSprite, texture: THREE.Texture): THREE.ShaderMaterial {
  const curve = Array.isArray(p.alpha) ? p.alpha : [[0, p.alpha]]
  texture.colorSpace = THREE.NoColorSpace
  return new THREE.ShaderMaterial({
    defines: { FRAME_COUNT: p.frames.length, FADE_KEYS: curve.length, DISPLAY_LOD: p.lod ? 1 : 0 },
    uniforms: {
      uTime: { value: 0 },
      uSprite: { value: texture },
      uSize: { value: new THREE.Vector2(...p.size) },
      uPivot: { value: new THREE.Vector2(...(p.pivot ?? [0, 0])) },
      uColor: { value: new THREE.Vector3(...p.color) },
      uAtlas: { value: p.frames.map((frame) => new THREE.Vector4(frame[0], frame[1], frame[2], frame[3])) },
      uTrim: { value: p.frames.map((frame) => new THREE.Vector4(frame[4], frame[5], frame[6], frame[7])) },
      uAlpha: { value: curve.map(([t, value]) => new THREE.Vector2(t, value)) },
      uDuration: { value: p.duration },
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
      uniform float uTime;
      uniform float uDuration;
      uniform float uLife;
      uniform float uOffset;
      uniform vec2 uInterval;
      uniform float uFps;
      uniform float uLoopFrames;
      uniform float uBlendFrames;
      uniform int uAxis;
      uniform vec2 uSize;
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

      void main() {
        float effectTime = mod(max(uTime - uOffset, 0.0), uDuration);
        float layerTime = max(effectTime - uInterval.x, 0.0);
        float age = mod(layerTime, uLife);
        vec4 center = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        vOpacity = (uTime >= uOffset && effectTime >= uInterval.x && effectTime < uInterval.y)
          ? opacityAt(age / uLife) : 0.0;
        #if DISPLAY_LOD == 1
          float dist = length(center.xyz);
          int lod = dist < uLodDistances.x ? 0 : dist < uLodDistances.y ? 1 : dist < uLodDistances.z ? 2 : 3;
          vOpacity *= uLodMask[lod];
        #endif
        float frameNumber = floor(age * uFps);
        int frame = int(uLoopFrames > 0.5 ? mod(frameNumber, float(FRAME_COUNT)) : min(frameNumber, float(FRAME_COUNT - 1)));
        vec2 corner = vec2(uv.x, 1.0 - uv.y);
        vAtlasUv = uAtlas[frame].xy + corner * uAtlas[frame].zw;
        int nextFrame = uLoopFrames > 0.5 ? (frame + 1) % FRAME_COUNT : min(frame + 1, FRAME_COUNT - 1);
        vNextUv = uAtlas[nextFrame].xy + corner * uAtlas[nextFrame].zw;
        vFrameBlend = fract(age * uFps) * uBlendFrames;
        vec2 pos = (uTrim[frame].xy + corner * uTrim[frame].zw - 0.5 - 0.5 * uPivot) * uSize;
        if (uAxis == 0) center.xy += vec2(pos.x, -pos.y);
        else if (uAxis == 1) center += modelViewMatrix * vec4(0.0, -pos.x, pos.y, 0.0);
        else if (uAxis == 2) center += modelViewMatrix * vec4(-pos.x, 0.0, pos.y, 0.0);
        else center += modelViewMatrix * vec4(pos.y, -pos.x, 0.0, 0.0);
        gl_Position = projectionMatrix * center;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: `
      uniform sampler2D uSprite;
      uniform vec3 uColor;
      varying vec2 vAtlasUv;
      varying vec2 vNextUv;
      varying float vFrameBlend;
      varying float vOpacity;
      #include <logdepthbuf_pars_fragment>
      void main() {
        if (vOpacity <= 0.0) discard;
        #include <logdepthbuf_fragment>
        vec4 sprite = mix(texture2D(uSprite, vAtlasUv), texture2D(uSprite, vNextUv), vFrameBlend);
        gl_FragColor = vec4(sprite.rgb * uColor, sprite.a * vOpacity);
      }`,
    blending: p.blend === 'additive' ? THREE.AdditiveBlending : THREE.NormalBlending,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
}

export async function buildAmbientSprites(gltf: ParsedGltf, activeVariant: string | null = null) {
  const entries: unknown = gltf.scene.userData.ambientSprites
  const group = new THREE.Group()
  group.name = 'AmbientSprites'
  const materials: THREE.ShaderMaterial[] = []
  const parser = gltf.parser
  if (!parser || !Array.isArray(entries)) return { group, materials }
  const textures = new Map<number, Promise<THREE.Texture | null>>()
  for (const entry of entries.filter(ambientSprite).filter(entry => entry.mdVariant === undefined || entry.mdVariant === activeVariant)) {
    let loading = textures.get(entry.texture)
    if (!loading) {
      loading = parser.getDependency('texture', entry.texture).catch(() => null)
      textures.set(entry.texture, loading)
    }
    const texture = await loading
    if (!texture) continue
    const material = makeMaterial(entry, texture)
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(), material)
    mesh.position.set(...entry.position)
    // The vertex shader owns the trimmed sprite size and orientation.
    mesh.frustumCulled = false
    group.add(mesh)
    materials.push(material)
  }
  return { group, materials }
}
