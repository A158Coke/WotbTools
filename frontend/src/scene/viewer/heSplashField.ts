import * as THREE from 'three'
import { RC_GLSL_CONST, RC_GLSL_FUNCS } from '../armorCollisionPack.js'
import { HE_SAMPLE, HE_SAMPLE_DIRECTIONS } from '../heSplash.js'

// ==== GPU 逐顶点 HE 溅射场 ====
// 替代 CPU worker 逐顶点渐进方案（hePrediction.worker 梯子）：片元计算 pass 对
// 每个细分唯一顶点沿 K 个方向做网格 DDA 累加（heSampleFromHits 口径），得到该顶点
// 的着色值，颜色 pass 按顶点属性 aFieldUv 采样后光栅化插值进片元——无 worker、
// 无调度/收敛；值只随几何位姿与弹种变化（表面法向外移起测，与相机/eye 无关），
// 仅在输入变化时重算（见 hePredictionView.update）。方向集 = HE_SAMPLE_DIRECTIONS
// (20×40=800) 的远点采样子集（与原 CPU 梯子同序），实测 K=32 对 800 全量 max
// 在类坦克几何上最大偏差 ~5% 满刻度（均值 ~1%）；起测点 = 表面法向外移
// HE_SAMPLE.ORIGIN_OFFSET（0.1m）。
export const RC_HE_DIRS = 32

// 远点采样排序：与 CPU 渐进梯子同一算法（farthest remaining），保证前 K 个方向
// 是对整球覆盖最均匀的子集（K 实验数据见上）。
export const heFieldDirections = (() => {
    const distance = new Float64Array(HE_SAMPLE_DIRECTIONS.length).fill(Infinity)
    const order: THREE.Vector3[] = []
    let next = 0
    while (order.length < HE_SAMPLE_DIRECTIONS.length) {
        const current = HE_SAMPLE_DIRECTIONS[next]
        order.push(current)
        distance[next] = -1
        let farthest = -1
        for (let i = 0; i < HE_SAMPLE_DIRECTIONS.length; i++) {
            distance[i] = Math.min(distance[i], current.distanceToSquared(HE_SAMPLE_DIRECTIONS[i]))
            if (distance[i] > farthest) { next = i; farthest = distance[i] }
        }
    }
    return order
})().slice(0, RC_HE_DIRS)

const fmt = (v: number) => v.toFixed(7)
const dirLiteral = (v: { x: number; y: number; z: number }) => `vec3(${fmt(v.x)}, ${fmt(v.y)}, ${fmt(v.z)})`

export const HE_FIELD_DIR_GLSL = `
#define RC_HE_DIRS ${RC_HE_DIRS}
const vec3 HE_DIRS[RC_HE_DIRS] = vec3[RC_HE_DIRS](
${heFieldDirections.map(dirLiteral).join(',\n')}
);
`

// 击穿视图溅射 RT pass 的片元主体：对当前装甲像素取 K 方向溅射最大值。
// 调用方须先声明：uniform float damage; uniform float explosionRadius;
// 以及 RC_GLSL_FUNCS 引用的 caliber/normalization/ricochet（语义未用，占位），
// 和 varyings vWorldPos / vWorldNormal。输出 = (value, valid, 0, 1)。
export const HE_FIELD_FRAG = `
${HE_FIELD_DIR_GLSL}
#define HE_ORIGIN_OFFSET ${HE_SAMPLE.ORIGIN_OFFSET.toFixed(6)}
#define HE_UPPER ${HE_SAMPLE.UPPER.toFixed(3)}
#define HE_LOWER ${HE_SAMPLE.LOWER.toFixed(3)}
#define HE_MAX_LAYERS 16

// 双面命中变体：spaced 板按点击链 twoSidedSpaced=true 口径双面计入，
// 其余 section 保持绕序正面剔除（Raycaster FrontSide 同口径）。
bool heTriHit(int slot, vec3 ro, vec3 rd, float tLo, float tHi, bool twoSided, out float tHit) {
    vec3 a = rcVertW(slot * 3), b = rcVertW(slot * 3 + 1), c = rcVertW(slot * 3 + 2);
    vec3 e1 = b - a, e2 = c - a;
    float side = dot(cross(e1, e2), rd);
    if (!twoSided && side >= 0.0) return false;
    vec3 pv = cross(rd, e2);
    float det = dot(e1, pv);
    if (abs(det) < 1e-9) return false;
    float invD = 1.0 / det;
    vec3 tv = ro - a;
    float u = dot(tv, pv) * invD;
    if (u < 0.0 || u > 1.0) return false;
    vec3 qv = cross(tv, e1);
    float v = dot(rd, qv) * invD;
    if (v < 0.0 || u + v > 1.0) return false;
    float t = dot(e2, qv) * invD;
    if (t <= tLo || t > tHi) return false;
    tHit = t;
    return true;
}

// 单方向 HE 采样（口径 = heSplash.ts heSampleFromHits）：名义厚度累加
// （thickness*rcThickMul，无转正/CDF），同板重合去重（同 section 且 t 重合，
// quad 对角线口径），gun_mask 裁切只作用于 gunBarrel，tEnd = min(网格出口, radius)，
// 首个主装甲（hull/turret/gun，含其自身厚度）终止并记录 dist。
// 取数预算 RC_BUDGET、步数 RC_MAX_STEPS（每次调用自包含）。
void heSampleDir(vec3 ro, vec3 rd, float radius, out float armorSum, out float distOut, out float hitPrimary) {
    armorSum = 0.0;
    distOut = radius;
    hitPrimary = 0.0;
    ivec3 dims = ivec3(rcGridDimsF);
    vec3 gMax = rcGridMin + rcGridDimsF * rcCell;
    vec3 ginv = 1.0 / rd;
    vec3 ga = (rcGridMin - ro) * ginv;
    vec3 gb = (gMax - ro) * ginv;
    vec3 gsm = min(ga, gb), gbg = max(ga, gb);
    float tEnd = min(min(gbg.x, gbg.y), gbg.z);
    float tStart = max(max(gsm.x, gsm.y), gsm.z);
    tEnd = min(tEnd, radius);                       // 溅射半径硬截断（heSampleFromHits dist<R 口径）
    if (tEnd <= RC_TSKIP || tStart >= tEnd) return;
    tStart = max(tStart, RC_TSKIP);
    vec3 p0 = ro + rd * (tStart + RC_ADV_EPS * 4.0);
    ivec3 cell = clamp(ivec3(floor((p0 - rcGridMin) / rcCell)), ivec3(0), dims - ivec3(1));
    ivec3 stp = ivec3(rd.x > 0.0 ? 1 : (rd.x < 0.0 ? -1 : 0),
                      rd.y > 0.0 ? 1 : (rd.y < 0.0 ? -1 : 0),
                      rd.z > 0.0 ? 1 : (rd.z < 0.0 ? -1 : 0));
    vec3 nb = rcGridMin + (vec3(cell) + max(vec3(stp), vec3(0.0))) * rcCell;
    vec3 tMax = vec3(1e30);
    if (stp.x != 0) tMax.x = (nb.x - ro.x) / rd.x;
    if (stp.y != 0) tMax.y = (nb.y - ro.y) / rd.y;
    if (stp.z != 0) tMax.z = (nb.z - ro.z) / rd.z;
    vec3 tDelta = abs(rcCell / rd);
    float tCur = tStart;
    int prevTri = -1;
    int prevSec = -1;
    float prevT = -1.0;
    int layers = 0;
    int budget = RC_BUDGET;
    for (int s = 0; s < RC_MAX_STEPS; s++) {
        if (budget <= 0) return;                    // 预算耗尽 → 保留已累计部分（fail-soft）
        float tCell = min(min(tMax.x, tMax.y), tMax.z);
        float hi = min(tCell + RC_ADV_EPS, tEnd);
        vec4 cel = rcCellAt(cell.x + dims.x * (cell.y + dims.y * cell.z));
        int cnt = int(cel.y + 0.5);
        int off = int(cel.x + 0.5);
        for (int l = 0; l < HE_MAX_LAYERS; l++) {
            float bestT = hi;
            int bestSlot = -1;
            vec4 bestEnt = vec4(0.0);
            for (int e = 0; e < RC_MAX_CELL; e++) {
                if (e >= cnt) break;
                budget -= 1;
                if (budget < 0) return;
                vec4 ent = rcEntryAt(off + e);
                int slot = int(ent.x + 0.5);
                if (slot == prevTri) continue;
                int sec = int(ent.y + 0.5);
                float tHit;
                if (!heTriHit(slot, ro, rd, tCur, hi, sec == RC_SEC_SPACED, tHit)) continue;
                // gun_mask 裁切面负侧的炮管后段不是外部模块层（与点击链同判据）
                if (rcClipEnabled && sec == RC_SEC_GUN_BARREL) {
                    vec3 clipPoint = ro + rd * tHit;
                    if (dot(rcClipPlane.xyz, clipPoint) + rcClipPlane.w < 0.0) continue;
                }
                if (bestSlot < 0 || tHit < bestT) { bestT = tHit; bestSlot = slot; bestEnt = ent; }
            }
            if (bestSlot < 0) break;
            prevTri = bestSlot;
            int sec = int(bestEnt.y + 0.5);
            float th = bestEnt.z * rcThickMul;
            // 同板重合去重：quad 对角线的两个三角形在同 section 同 t 上重复计层
            if (sec == prevSec && abs(bestT - prevT) < 1e-5) { tCur = bestT + RC_ADV_EPS; continue; }
            armorSum += th;
            prevSec = sec;
            prevT = bestT;
            if (sec <= 2) {                          // 首个主装甲（含自身厚度）终止
                distOut = bestT;
                hitPrimary = 1.0;
                return;
            }
            tCur = bestT + RC_ADV_EPS;
            layers++;
            if (layers >= HE_MAX_LAYERS) return;     // 层数兜底（fail-soft，保留已累计）
        }
        // 前进到下一 cell（与 rcSegment 同步进结构）
        if (tMax.x <= tMax.y && tMax.x <= tMax.z) { cell.x += stp.x; tCur = max(tCur, tMax.x); tMax.x += tDelta.x; }
        else if (tMax.y <= tMax.z) { cell.y += stp.y; tCur = max(tCur, tMax.y); tMax.y += tDelta.y; }
        else { cell.z += stp.z; tCur = max(tCur, tMax.z); tMax.z += tDelta.z; }
        if (cell.x < 0 || cell.x >= dims.x || cell.y < 0 || cell.y >= dims.y || cell.z < 0 || cell.z >= dims.z || tCur >= tEnd) return;
    }
}

// K 方向聚合：value = (maxLower + maxUpper) / damage（heSampleFromHits 双 roll 上界
// 各自取最大；无有效方向的点保持 value=0 → 深棕 = 零伤害端）。
vec4 heFieldSample(vec3 worldPos, vec3 worldNormal, float damage, float explosionRadius) {
    vec3 origin = worldPos + normalize(worldNormal) * HE_ORIGIN_OFFSET;
    float maxLower = 0.0;
    float maxUpper = 0.0;
    float valid = 0.0;
    for (int i = 0; i < RC_HE_DIRS; i++) {
        float armor = 0.0;
        float dist = 0.0;
        float hit = 0.0;
        heSampleDir(origin, HE_DIRS[i], explosionRadius, armor, dist, hit);
        if (hit < 0.5) continue;
        valid = 1.0;
        float falloff = 1.0 - dist / max(explosionRadius, 1e-3);
        float upper = 0.5 * damage * HE_UPPER * falloff - armor;
        float lower = 0.5 * damage * HE_LOWER * falloff - armor;
        maxUpper = max(maxUpper, upper);
        maxLower = max(maxLower, lower);
    }
    return vec4((maxLower + maxUpper) / max(damage, 1e-3), valid, 0.0, 1.0);
}
`

// 场计算 pass 片元着色器：所有装甲面的细分唯一顶点拼成一张全局顶点表
// （hePredictionSurface/hePredictionView 提供位置+法线+所属面索引与面矩阵表），
// 用 heFieldSample 在片元管线里批量算场值（片元吞吐远高于顶点管线）。
// 输出 (value*valid, valid, 0, 1)。只在位姿/弹种/网格等输入变化时由视图重算
// （见 hePredictionView.update）。
export const HE_FIELD_COMPUTE_FRAG = `
precision highp float;
uniform highp sampler2D hePointPos;     // (x,y,z, surfaceIndex)
uniform highp sampler2D hePointNormal;  // (x,y,z)
uniform highp sampler2D heMatrixTex;    // 4 texels/面 = 列主序 matrixWorld 四列
uniform float fieldW;
uniform float fieldH;
uniform float pointCount;
uniform float caliber;
uniform float normalization;
uniform float ricochet;
uniform float damage;
uniform float explosionRadius;
${RC_GLSL_CONST}
${RC_GLSL_FUNCS}
${HE_FIELD_FRAG}
mat4 heSurfaceMatrix(int si) {
    return mat4(
        texelFetch(heMatrixTex, ivec2(0, si), 0),
        texelFetch(heMatrixTex, ivec2(1, si), 0),
        texelFetch(heMatrixTex, ivec2(2, si), 0),
        texelFetch(heMatrixTex, ivec2(3, si), 0));
}
void main() {
    ivec2 c = ivec2(gl_FragCoord.xy);
    if (float(c.x) + float(c.y) * fieldW >= pointCount) discard;
    vec4 pt = texelFetch(hePointPos, c, 0);
    vec3 ln = texelFetch(hePointNormal, c, 0).xyz;
    mat4 mm = heSurfaceMatrix(int(pt.w + 0.5));
    vec3 wp = (mm * vec4(pt.xyz, 1.0)).xyz;
    vec3 wn = normalize(mat3(mm) * ln);
    vec4 f = heFieldSample(wp, wn, damage, explosionRadius);
    gl_FragColor = vec4(f.x * f.y, f.y, 0.0, 1.0);
}
`

export const HE_FIELD_QUAD_VERT = `
void main() {
    gl_Position = vec4(position.xy, 0.0, 1.0);
}
`
