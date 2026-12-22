import * as THREE from 'three'
import { AI_NORMAL_CDF_GLSL } from '../armorInspectorChance.js'
import { isPrimary } from '../penetration.js'
import { PBR_VERT } from './armorPrimaryShader.js'

// Match the ordinary penetration overlay. A colorless depth pass selects the
// first contact even while its splash sample is pending, so rear plates cannot
// bleed through tracks. Both passes must use identical barrel clipping.
const HE_CLIP = `
  uniform bool clipBarrel;
  uniform vec4 clipEquation;
  bool clipped() {
    if (!clipBarrel) return false;
    vec3 world = transpose(mat3(viewMatrix)) * (vViewPos - viewMatrix[3].xyz);
    return dot(clipEquation, vec4(world,1.)) < 0.;
  }
`

const HE_DEPTH_FRAG = `
  precision highp float;
  varying highp vec3 vViewPos;
  #include <logdepthbuf_pars_fragment>
  ${HE_CLIP}
  void main() {
    #include <logdepthbuf_fragment>
    if (clipped()) discard;
    gl_FragColor = vec4(0.);
  }
`

export const HE_PREDICTION_FRAG = `
  precision highp float;
  varying highp vec3 vNormal;
  varying highp vec3 vViewPos;
  varying highp vec2 vSplash;
  uniform float thickness;
  uniform float penetration;
  uniform float normalization;
  uniform float caliber;
  uniform bool primaryPlate;
  uniform bool unavailable;
  ${HE_CLIP}
  #include <logdepthbuf_pars_fragment>
  ${AI_NORMAL_CDF_GLSL}
  vec3 splashRamp(float s) {
    vec3 a = vec3(77.,27.,8.), b = vec3(166.,58.,14.), c = vec3(239.,121.,38.);
    vec3 d = vec3(255.,180.,94.), e = vec3(255.,218.,150.);
    float t = clamp(s, 0., 1.) * 4.;
    return (t < 1. ? mix(a,b,t) : t < 2. ? mix(b,c,t-1.) :
            t < 3. ? mix(c,d,t-2.) : mix(d,e,t-3.)) / 255.;
  }
  void main() {
    #include <logdepthbuf_fragment>
    if (clipped()) discard;
    float p = 0.;
    if (primaryPlate && penetration > 0.) {
      float cosine = dot(normalize(vNormal), -normalize(vViewPos));
      float norm = thickness > 0. && caliber > 2. * thickness
        ? 1.4 * normalization * caliber / (2. * thickness) : normalization;
      float angle = max(acos(clamp(cosine, -1., 1.)) - norm, 0.);
      float effective = thickness / max(cos(angle), 1.e-6);
      if (effective <= .95 * penetration) p = 1.;
      else if (effective < 1.05 * penetration)
        p = aiNormalCdf((penetration - effective) / (penetration / 60.));
    }
    // Blend the two outcomes in premultiplied alpha. At p=0 the orange
    // is exactly the same on both sides of the penetration boundary.
    vec4 splash = vec4(0.);
    if (unavailable) {
      if (mod(gl_FragCoord.x + gl_FragCoord.y, 8.) >= 4.) splash = vec4(vec3(.48), 1.) * 0.5;
    } else if (vSplash.y > 0.) {
      splash = vec4(splashRamp(vSplash.x / vSplash.y), 1.) * 0.5;
    }
    gl_FragColor = mix(splash, vec4(0.95), p);
  }
`

export function makeSurface(src: THREE.Mesh, edge: number) {
  const source = src.geometry
  const pos = source.getAttribute('position')
  const positions: number[] = [], ids: number[] = []
  const points: THREE.Vector3[] = []
  const byPosition = new Map<string, number>()
  function emit(point: THREE.Vector3) {
    const key = point.toArray().join(',')
    let id = byPosition.get(key)
    if (id === undefined) {
      id = points.length
      byPosition.set(key, id)
      points.push(point)
    }
    ids.push(id)
    positions.push(point.x, point.y, point.z)
  }
  // Longest-edge bisection in rigid model space. Never share interpolation
  // primitives between separate meshes or across empty screen space.
  function split(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, depth = 0) {
    const ab = a.distanceToSquared(b), bc = b.distanceToSquared(c), ca = c.distanceToSquared(a)
    const longest = Math.max(ab, bc, ca)
    if (longest <= edge * edge || depth >= 12) {
      emit(a); emit(b); emit(c)
      return
    }
    if (longest === bc) [a,b,c] = [b,c,a]
    else if (longest === ca) [a,b,c] = [c,a,b]
    const mid = a.clone().lerp(b, .5)
    split(a, mid, c, depth + 1)
    split(mid, b, c, depth + 1)
  }
  const vertex = (i: number) => new THREE.Vector3().fromBufferAttribute(pos, source.index?.getX(i) ?? i)
  const count = source.index?.count ?? pos.count
  for (let i = 0; i + 2 < count; i += 3) split(vertex(i), vertex(i+1), vertex(i+2))
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.computeVertexNormals()
  const splash = new THREE.BufferAttribute(new Float32Array(ids.length * 2), 2).setUsage(THREE.DynamicDrawUsage)
  geometry.setAttribute('heSample', splash)
  const section = src.userData.armorSection
  const uniforms = {
    primaryPlate: { value: isPrimary(section) },
    thickness: { value: 0 }, penetration: { value: 0 },
    normalization: { value: 0 }, caliber: { value: 0 },
    unavailable: { value: false }, clipBarrel: { value: false },
    clipEquation: { value: new THREE.Vector4() },
  }
  const side = section === 'spaced' || src.userData.moduleDoubleSided ? THREE.DoubleSide : THREE.FrontSide
  const depth = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
    side, colorWrite: false, depthWrite: true, toneMapped: false,
    uniforms: { clipBarrel: uniforms.clipBarrel, clipEquation: uniforms.clipEquation },
    vertexShader: PBR_VERT, fragmentShader: HE_DEPTH_FRAG,
  }))
  depth.matrixAutoUpdate = false
  const material = new THREE.ShaderMaterial({
    uniforms, toneMapped: false,
    side, transparent: true, premultipliedAlpha: true, depthWrite: false, depthFunc: THREE.EqualDepth,
    forceSinglePass: true,
    vertexShader: 'attribute vec2 heSample; varying highp vec2 vSplash;\n' +
      PBR_VERT.replace('void main() {', 'void main() { vSplash = heSample;'),
    fragmentShader: HE_PREDICTION_FRAG,
  })
  const mesh = new THREE.Mesh(geometry, material)
  mesh.matrixAutoUpdate = false
  return { src, mesh, depth, uniforms, points, ids, splash }
}
