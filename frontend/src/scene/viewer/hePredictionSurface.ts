import * as THREE from 'three'
import { AI_NORMAL_CDF_GLSL } from '../armorInspectorChance.js'
import { isPrimary } from '../penetration.js'
import { PBR_VERT } from './armorPrimaryShader.js'

// 击穿视图 HE 预测面：GPU 逐顶点溅射场。
// - 场计算 pass（片元管线，按需，见 hePredictionView）：所有装甲面的细分唯一顶点
//   拼成全局顶点表，经各自面矩阵转到世界系后跑 heSplashField 的单射线 DDA + 归约，
//   输出 (value*valid, valid) 到 HalfFloat 场 RT
// - 主装甲颜色 pass：顶点着色器按 aFieldUv 采样场 RT → vSplash 光栅化插值进片元，
//   片元保留逐像素白色击穿概率 p + splashRamp + EqualDepth 混合
// 与旧 CPU worker 版的差异：全方向集在 GPU 上完成（预览子集→分块精确收敛）——
// 无 worker/Object 回写；起测方向与点击判定同口径（相机点击=顶点→相机，弹道=射线反向）。
// 细分几何（最长边二分）沿用旧版：它只服务顶点插值精度，几何与装甲模型同位姿。

// 与旧版一致：无色深度 pass 先写首触面，颜色 pass 仅在相同深度混合，
// 避免前后装甲连续叠色；两者必须使用同一炮管裁切。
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
    vec3 a = vec3(32.,6.,0.), b = vec3(144.,42.,0.), c = vec3(248.,110.,0.);
    vec3 d = vec3(255.,179.,52.), e = vec3(255.,241.,184.);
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

// 颜色 pass 顶点着色器：保留 PBR_VERT 的 vNormal/vViewPos（击穿概率 p 用），
// 开头按顶点属性 aFieldUv 采样全局场 RT 写入 vSplash（(value*valid, valid)；
// invalid 顶点为 (0,0) → 片元不绘制溅射，与旧 CPU 逐顶点场同口径）。
export const HE_PREDICTION_VERT = `
attribute vec2 aFieldUv;
varying highp vec2 vSplash;
uniform highp sampler2D heFieldTex;
uniform bool unavailable;
${PBR_VERT.replace('void main() {', `void main() {
      vSplash = unavailable ? vec2(0.0) : texture2D(heFieldTex, aFieldUv).rg;`)}
`

// 全局场 RT 的固定列宽（texel 网格 = HE_FIELD_TEX_W × fieldH，末行补零由
// pointCount 裁掉；各面唯一顶点按面序依次排入）。
export const HE_FIELD_TEX_W = 256

export interface FieldSharedUniforms {
    damage: { value: number }
    explosionRadius: { value: number }
    clipEquation: { value: THREE.Vector4 }
    unavailable: { value: boolean }
    heFieldTex: { value: THREE.Texture | null }
}

export function makeFieldUniforms(): FieldSharedUniforms {
    return {
        damage: { value: 0 },
        explosionRadius: { value: 0 },
        clipEquation: { value: new THREE.Vector4() },
        unavailable: { value: false },
        heFieldTex: { value: null },
    }
}

export interface FieldSurface {
    src: THREE.Mesh
    depth: THREE.Mesh
    mesh: THREE.Mesh
    uniforms: {
        thickness: { value: number }
        penetration: { value: number }
        normalization: { value: number }
        caliber: { value: number }
        primaryPlate: { value: boolean }
        clipBarrel: { value: boolean }
    }
    // 全局场顶点表的输入（视图拼装 pos/norm DataTexture 与 aFieldUv）
    points: THREE.Vector3[]
    normals: THREE.Vector3[]
    ids: number[]
    doubleSided: boolean
}

// 原始装甲网格 → 预测面（细分几何归预测面所有，dispose 释放）：
// depth = 无色深度先导（首触面选择），mesh = 画布颜色 pass（顶点采样场 RT）。
export function makeFieldSurface(
    src: THREE.Mesh,
    edge: number,
    shared: FieldSharedUniforms,
): FieldSurface {
    const { geometry, points, ids, normals } = subdivideGeometry(src.geometry, edge)
    const section = src.userData.armorSection
    const side = section === 'spaced' || src.userData.moduleDoubleSided ? THREE.DoubleSide : THREE.FrontSide
    const clipBarrel = { value: false }
    const uniforms = {
        thickness: { value: 0 },
        penetration: { value: 0 },
        normalization: { value: 0 },
        caliber: { value: 0 },
        primaryPlate: { value: isPrimary(section) },
        clipBarrel,
    }
    const depth = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
        side, colorWrite: false, depthWrite: true, toneMapped: false,
        uniforms: {
            clipBarrel, clipEquation: shared.clipEquation,
        },
        vertexShader: PBR_VERT, fragmentShader: HE_DEPTH_FRAG,
    }))
    const mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
        uniforms: {
            ...uniforms,
            clipEquation: shared.clipEquation,
            unavailable: shared.unavailable,
            heFieldTex: shared.heFieldTex,
        },
        toneMapped: false,
        side, transparent: true, premultipliedAlpha: true, depthWrite: false, depthFunc: THREE.EqualDepth,
        forceSinglePass: true,
        vertexShader: HE_PREDICTION_VERT, fragmentShader: HE_PREDICTION_FRAG,
    }))
    for (const node of [depth, mesh]) {
        node.matrixAutoUpdate = false
        node.userData._src = src
    }
    return { src, depth, mesh, uniforms, points, normals, ids, doubleSided: side === THREE.DoubleSide }
}

interface Subdivided {
    geometry: THREE.BufferGeometry
    points: THREE.Vector3[]
    ids: number[]
    normals: THREE.Vector3[]
}

// 最长边二分（rigid model space）+ 唯一顶点去重（旧 CPU makeSurface 同款）：
// 几何顶点序列 ids 指向唯一顶点表 points；法线由细分后几何计算并按顶点累加。
function subdivideGeometry(source: THREE.BufferGeometry, edge: number): Subdivided {
    const pos = source.getAttribute('position')
    const positions: number[] = []
    const ids: number[] = []
    const points: THREE.Vector3[] = []
    const byPosition = new Map<string, number>()
    function emit(point: THREE.Vector3) {
        const key = point.toArray().join(',')
        let id = byPosition.get(key)
        if (id === undefined) {
            id = points.length
            byPosition.set(key, id)
            points.push(point.clone())
        }
        ids.push(id)
        positions.push(point.x, point.y, point.z)
    }
    function split(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, depth = 0) {
        const ab = a.distanceToSquared(b), bc = b.distanceToSquared(c), ca = c.distanceToSquared(a)
        const longest = Math.max(ab, bc, ca)
        if (longest <= edge * edge || depth >= 12) {
            emit(a); emit(b); emit(c)
            return
        }
        if (longest === bc) [a, b, c] = [b, c, a]
        else if (longest === ca) [a, b, c] = [c, a, b]
        const mid = a.clone().lerp(b, .5)
        split(a, mid, c, depth + 1)
        split(mid, b, c, depth + 1)
    }
    const vertex = (i: number) => new THREE.Vector3().fromBufferAttribute(pos, source.index?.getX(i) ?? i)
    const count = source.index?.count ?? pos.count
    for (let i = 0; i + 2 < count; i += 3) split(vertex(i), vertex(i + 1), vertex(i + 2))
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    geometry.computeVertexNormals()
    const nrm = geometry.getAttribute('normal')
    const accum = points.map(() => new THREE.Vector3())
    for (let i = 0; i < ids.length; i++) {
        accum[ids[i]].x += nrm.getX(i); accum[ids[i]].y += nrm.getY(i); accum[ids[i]].z += nrm.getZ(i)
    }
    const normals = accum.map(n => {
        if (n.lengthSq() < 1e-12) return new THREE.Vector3(0, 1, 0)
        return n.normalize()
    })
    return { geometry, points, ids, normals }
}
