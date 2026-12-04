import * as THREE from 'three'

type Rect = [number, number, number, number]
type AtlasKey = [number, number, number, number, number, number, number, number, number]
type Uniforms = Record<string, THREE.IUniform>

// The exporter bounds a native flow lifetime to 12 s on the client's 60 Hz
// step (ceil(12 / (1 / 60)) + 1 keys), so a longer table is malformed.
const MAX_ATLAS_KEYS = 721

export type NativeParticleAtlas = {
  flowTexture: number
  flowFrames: Rect[]
  flowOffset: number
  maskTexture?: number
  maskFrames?: Rect[]
  step: number
  keys: AtlasKey[]
}

function isIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isRectList(value: unknown): value is Rect[] {
  return Array.isArray(value) && value.length >= 1 && value.length <= 64
    && value.every(rect => Array.isArray(rect) && rect.length === 4 && rect.every(Number.isFinite)
      && rect[2] > 0 && rect[3] > 0)
}

export function isNativeParticleAtlas(value: unknown, albedoFrames: number): value is NativeParticleAtlas {
  if (!value || typeof value !== 'object') return false
  const atlas = value as NativeParticleAtlas
  if (!isIndex(atlas.flowTexture) || !isRectList(atlas.flowFrames) || !Number.isFinite(atlas.flowOffset)
      || !Number.isFinite(atlas.step) || atlas.step <= 0
      || !Array.isArray(atlas.keys) || atlas.keys.length < 2 || atlas.keys.length > MAX_ATLAS_KEYS
      || !atlas.keys.every(key => Array.isArray(key) && key.length === 9 && key.every(Number.isFinite) && key[0] >= 0)) {
    return false
  }
  if (atlas.maskTexture === undefined ? atlas.maskFrames !== undefined
    : !isIndex(atlas.maskTexture) || !isRectList(atlas.maskFrames)) return false
  const compatible = (length: number) => length === 1 || length >= albedoFrames
  return compatible(atlas.flowFrames.length) && compatible(atlas.maskFrames?.length ?? 1)
}

export function nativeParticleAtlasUniforms(): Uniforms {
  return {
    uNativeAlbedoRect: { value: new THREE.Vector4() },
    uNativeAlbedoNextRect: { value: new THREE.Vector4() },
    uNativeFlowRect: { value: new THREE.Vector4() },
    uNativeFlowNextRect: { value: new THREE.Vector4() },
    uNativeMaskRect: { value: new THREE.Vector4() },
    uNativeFlowBlend: { value: new THREE.Vector2() },
  }
}

export function applyNativeParticleAtlas(uniforms: Uniforms, atlas: NativeParticleAtlas,
  albedo: Rect[], age: number, loop: boolean): void {
  const keyPosition = THREE.MathUtils.clamp(age / atlas.step, 0, atlas.keys.length - 1)
  const key = Math.floor(keyPosition)
  const a = atlas.keys[key]
  const b = atlas.keys[Math.min(key + 1, atlas.keys.length - 1)]
  const axis = (index: number) => THREE.MathUtils.lerp(a[index], b[index], keyPosition - key)
  const framePosition = axis(0)
  const frame = framePosition > atlas.keys[0][0]
    ? Math.ceil(framePosition) - 1 : Math.floor(framePosition)
  // The albedo sprite owns the frame clock. The flow sprite selects its
  // next rectangle independently, so a static albedo can still crossfade flow.
  const limit = (index: number) => loop ? index % albedo.length : Math.min(index, albedo.length - 1)
  const current = limit(frame)
  const next = limit(frame + 1)
  const rectFor = (table: Rect[], index: number) => table[table.length === 1 ? 0 : index]
  const [x, y, width, height] = rectFor(albedo, current)
  uniforms.uNativeAlbedoRect.value.set(x + axis(3), y + axis(4), width * axis(1), height * axis(2))
  // The shipped animated-flow path sends the next albedo rectangle unchanged.
  uniforms.uNativeAlbedoNextRect.value.fromArray(rectFor(albedo, next))
  uniforms.uNativeFlowRect.value.fromArray(rectFor(atlas.flowFrames, current))
  uniforms.uNativeFlowNextRect.value.fromArray(atlas.flowFrames[(current + 1) % atlas.flowFrames.length])
  uniforms.uNativeFlowBlend.value.set(framePosition - frame, atlas.flowOffset)
  if (atlas.maskFrames) {
    const [maskX, maskY, maskWidth, maskHeight] = rectFor(atlas.maskFrames, current)
    uniforms.uNativeMaskRect.value.set(maskX + axis(7), maskY + axis(8), maskWidth * axis(5), maskHeight * axis(6))
  }
}
