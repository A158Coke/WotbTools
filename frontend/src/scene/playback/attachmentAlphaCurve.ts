import * as THREE from 'three'

export type AlphaSegments = {
  keys: [number, number, number, number][]
  hold: number[]
}

export function validAlphaSegments(value: unknown): value is AlphaSegments {
  if (!value || typeof value !== 'object') return false
  const { keys, hold } = value as AlphaSegments
  return Array.isArray(keys) && keys.length >= 1 && keys.length <= 64
    && keys.every((key, i) => Array.isArray(key) && key.length === 4 && key.every(Number.isFinite)
      && key[0] >= 0 && (i === 0 || keys[i - 1][0] <= key[0]))
    && Array.isArray(hold) && hold.length === keys.length && hold.every(v => v === 0 || v === 1)
}

export function curveValue(curve: AlphaSegments, time: number) {
  const { lerp } = THREE.MathUtils
  const { keys, hold } = curve
  const next = keys.findIndex(key => time < key[0])
  const a = keys[next < 0 ? keys.length - 1 : Math.max(0, next - 1)]
  if (next <= 0 || hold[next - 1]) return a[1]
  const b = keys[next], d = b[0] - a[0], t = (time - a[0]) / d
  const p = a[1] + d * a[2] / 3, q = b[1] - d * a[3] / 3
  const mid = lerp(p, q, t)
  return lerp(lerp(lerp(a[1], p, t), mid, t), lerp(mid, lerp(q, b[1], t), t), t)
}

export function alphaSegmentUniforms(curve?: AlphaSegments): Record<string, THREE.IUniform> {
  return curve ? {
    uSegmentAlpha: { value: curve.keys.map(key => new THREE.Vector4(...key)) },
    uSegmentHold: { value: curve.hold },
  } : {}
}

export const alphaSegmentsGlsl = `
  #if ALPHA_SEGMENTS > 0
    uniform vec4 uSegmentAlpha[ALPHA_SEGMENTS];
    uniform int uSegmentHold[ALPHA_SEGMENTS];

    float segmentedAlpha(float t) {
      if (t < uSegmentAlpha[0].x) return uSegmentAlpha[0].y;
      for (int i = 1; i < ALPHA_SEGMENTS; i++) {
        vec4 a = uSegmentAlpha[i - 1];
        vec4 b = uSegmentAlpha[i];
        // An authored jump can have two keys at one time. The zero-duration
        // segment contributes no interpolation and the next key takes over.
        if (t < b.x) {
          if (uSegmentHold[i - 1] != 0) return a.y;
          float d = b.x - a.x;
          float u = (t - a.x) / d;
          float p = a.y + d * a.z / 3.0;
          float q = b.y - d * a.w / 3.0;
          float mid = mix(p, q, u);
          return mix(mix(mix(a.y, p, u), mid, u), mix(mid, mix(q, b.y, u), u), u);
        }
      }
      return uSegmentAlpha[ALPHA_SEGMENTS - 1].y;
    }
  #endif
`

export function spriteSegmentCode(name: string, curve?: AlphaSegments) {
  if (!curve) return ''
  return alphaSegmentsGlsl.replaceAll('ALPHA_SEGMENTS', String(curve.keys.length))
    .replaceAll('uSegmentAlpha', 'uSegment' + name)
    .replaceAll('uSegmentHold', 'uSegment' + name + 'Hold')
    .replaceAll('segmentedAlpha', 'segmented' + name)
}

// Expand the existing native cubic curve evaluator for each property.
export function spriteSegmentUniforms(name: string, curve?: AlphaSegments): Record<string, THREE.IUniform> {
  if (!curve) return {}
  return {
    ['uSegment' + name]: { value: curve.keys.map(key => new THREE.Vector4(...key)) },
    ['uSegment' + name + 'Hold']: { value: curve.hold },
  }
}
