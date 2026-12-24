import * as THREE from 'three'
import { RC_GLSL_CONST, RC_GLSL_FUNCS } from '../armorCollisionPack.js'
import { HE_SAMPLE, HE_SAMPLE_DIRECTIONS } from '../heSplash.js'

// ==== GPU 逐顶点 HE 溅射场 ====
// 口径与点击判定（heSplash.ts sampleHeSplash → computeHeSplash）逐项对齐：
// - 方向集：完整 HE_SAMPLE_DIRECTIONS（20×40 网格）去重后的全部唯一方向；
//   极点重复方向对 max/min 无影响（按 1e-5 量化去重后仍覆盖 800 方向集合）。
//   仅靠远点子集（K=32/400）在薄炮管与遮挡缝隙处会漏掉窄方向峰（实测误差最高
//   ~17% 满刻度）。方向按远点序排列，前 HE_PREVIEW_DIRS 个是均匀预览子集。
// - 起测点：命中外向方向（点击射线反向；相机点击 = 顶点指向相机）外移
//   HE_SAMPLE.ORIGIN_OFFSET（0.1m），与点击判定 heOutsideDir 同口径。
// - 单方向 heSampleDir：网格 DDA + 名义厚度累加（heSampleFromHits 口径），
//   gun_mask 裁切只过滤 gunBarrel，首个主装甲终止并记录距离。
// - 聚合：maxLower/maxUpper 各自取最大并截零后相加 / damage，与点击
//   avg/(½×damage) 一致（场值归一到图例 0 … ½×伤害）。
// 计算管线（hePredictionView）：每个片元只算 1 个（顶点, 方向）射线 → 归约片元
// 对每个顶点求全部方向 max，输出 (value*valid, valid) 到 HalfFloat 场 RT；
// 颜色 pass 顶点着色器按 aFieldUv 采样场 RT 插值进片元。完整方向集单帧开销大
// （iGPU ~0.2s），视图按“预览子集 → 分块精确”渐进收敛，交互期间不阻塞。
export const heFieldDirections = (() => {
    const unique: THREE.Vector3[] = []
    const seen = new Set<string>()
    for (const d of HE_SAMPLE_DIRECTIONS) {
        const key = `${Math.round(d.x * 1e5)},${Math.round(d.y * 1e5)},${Math.round(d.z * 1e5)}`
        if (seen.has(key)) continue
        seen.add(key)
        unique.push(d)
    }
    const distance = new Float64Array(unique.length).fill(Infinity)
    const order: THREE.Vector3[] = []
    let next = 0
    while (order.length < unique.length) {
        const current = unique[next]
        order.push(current)
        distance[next] = -1
        let farthest = -1
        for (let i = 0; i < unique.length; i++) {
            distance[i] = Math.min(distance[i], current.distanceToSquared(unique[i]))
            if (distance[i] > farthest) { next = i; farthest = distance[i] }
        }
    }
    return order
})()
export const RC_HE_DIRS = heFieldDirections.length
export const HE_PREVIEW_DIRS = Math.min(32, RC_HE_DIRS)
export const HE_DIRECTION_TEX_W = RC_HE_DIRS
export const HE_INVALID = -30000

// 单方向采样与命中测试（共享给单射线 pass）。调用方须先声明：
// uniform float damage/explosionRadius/caliber/normalization/ricochet、
// highp sampler2D RC 网格纹理与 rcGrid* uniforms。
export const HE_FIELD_COMMON = `
#define HE_ORIGIN_OFFSET ${HE_SAMPLE.ORIGIN_OFFSET.toFixed(6)}
#define HE_UPPER ${HE_SAMPLE.UPPER.toFixed(3)}
#define HE_LOWER ${HE_SAMPLE.LOWER.toFixed(3)}
#define HE_MAX_LAYERS 16
#define HE_INVALID ${HE_INVALID.toFixed(1)}

// 双面命中变体：spaced 板按点击链 twoSidedSpaced=true 口径双面计入，
// 其余 section 保持绕序正面剔除（Raycaster FrontSide 同口径）。
// tLo 可为包含（同距离层分组扫描）或不包含（推进到下一距离组）；t <= RC_TSKIP
// 永远拒绝（与 CPU raycastGridAll 的 tMin=RC.MIN_CONTINUATION_T 严格下界一致）。
bool heTriHit(int slot, vec3 ro, vec3 rd, float tLo, float tHi, bool twoSided, bool includeLo, out float tHit) {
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
    if (t <= RC_TSKIP || t > tHi) return false;
    if (includeLo ? (t < tLo) : (t <= tLo)) return false;
    tHit = t;
    return true;
}

// 命中 + gun_mask 裁切过滤（裁切只过滤 gunBarrel，与点击链 isClippedModuleHit 同口径）。
bool heCubeHit(int slot, int sec, vec3 ro, vec3 rd, float tLo, float tHi, bool includeLo, out float tHit) {
    if (!heTriHit(slot, ro, rd, tLo, tHi, sec == RC_SEC_SPACED, includeLo, tHit)) return false;
    if (rcClipEnabled && sec == RC_SEC_GUN_BARREL) {
        vec3 clipPoint = ro + rd * tHit;
        if (dot(rcClipPlane.xyz, clipPoint) + rcClipPlane.w < 0.0) return false;
    }
    return true;
}

// 单方向 HE 采样（口径 = heSplash.ts sampleHeSplash → heLayersFromHits →
// computeHeSplash）：名义厚度累加（thickness*rcThickMul，无转正/CDF），同 section
// 且在 1e-6 内重合的命中只计一层（quad 对角线口径），gun_mask 裁切只作用于
// gunBarrel，tEnd = min(网格出口, 溅射半径 + 1e-4)（CPU raycastGridAll tMax），
// 首个主装甲（hull/turret/gun，含其自身厚度）终止并记录 dist。
// 同距离分组：先取最小 t 命中，再把 [bestT, bestT+1e-6] 内其余不同层全部按入口
// 顺序计入，之后才把下界推进到 groupEnd（不再用 RC_ADV_EPS 跳过相距 <0.1mm 的
// 不同装甲层）。半径守卫与 CPU computeHeSplash 相同：上一层已接受距离 >= radius
// 时不再处理后续层，但可见层的首个命中可到 radius + 1e-4。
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
    tEnd = min(tEnd, radius + RC_ADV_EPS);          // CPU raycast tMax = radius + 1e-4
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
    float tFloor = RC_TSKIP;                        // 起始命中下界独立于网格入口（入口平面可命中）
    float lastDist = 0.0;                           // 上一层已接受距离（CPU computeHeSplash 半径守卫）
    int prevSec = -1;
    float prevT = -1.0;
    int layers = 0;
    int budget = RC_BUDGET;
    for (int s = 0; s < RC_MAX_STEPS; s++) {
        if (budget <= 0) return;                    // 预算耗尽 → 保留已累计部分（fail-soft）
        float tCell = min(min(tMax.x, tMax.y), tMax.z);
        float hi = min(tCell + RC_ADV_EPS, tEnd);
        if (hi > tFloor) {
            vec4 cel = rcCellAt(cell.x + dims.x * (cell.y + dims.y * cell.z));
            int cnt = int(cel.y + 0.5);
            int off = int(cel.x + 0.5);
            for (int l = 0; l < HE_MAX_LAYERS; l++) {
                if (!(lastDist < radius)) return;
                float bestT = 1e30;
                float secondT = 1e30;
                vec4 bestEnt = vec4(0.0);
                int bestE = -1;
                for (int e = 0; e < RC_MAX_CELL; e++) {
                    if (e >= cnt) break;
                    budget -= 1;
                    if (budget < 0) return;
                    vec4 ent = rcEntryAt(off + e);
                    int slot = int(ent.x + 0.5);
                    int sec = int(ent.y + 0.5);
                    float tHit;
                    if (!heCubeHit(slot, sec, ro, rd, tFloor, hi, false, tHit)) continue;
                    if (bestE < 0 || tHit < bestT) {
                        secondT = min(secondT, bestT);
                        bestT = tHit;
                        bestEnt = ent;
                        bestE = e;
                    } else if (tHit < secondT) {
                        secondT = tHit;
                    }
                }
                if (bestE < 0) break;
                int bestSec = int(bestEnt.y + 0.5);
                float bestTh = bestEnt.z * rcThickMul;
                if (!(bestSec == prevSec && abs(bestT - prevT) < 1e-6)) {
                    armorSum += bestTh;
                    prevSec = bestSec;
                    prevT = bestT;
                    lastDist = bestT;
                    if (bestSec <= 2) {              // 首个主装甲（含自身厚度）终止
                        distOut = bestT;
                        hitPrimary = 1.0;
                        return;
                    }
                    layers++;
                    if (layers >= HE_MAX_LAYERS) return;
                }
                float groupEnd = bestT + 1e-6;
                if (secondT <= groupEnd) {
                    // 同距离（1e-6 内）其余层：按 (t, 入口序号) 升序逐个取出，
                    // 与 CPU 稳定排序后的层序一致（不同 section 均计入；同 section
                    // 且 |dt|<1e-6 仍只计一层）。
                    float lastT = bestT;
                    int lastE = bestE;
                    for (int g = 0; g < HE_MAX_LAYERS; g++) {
                        float candT = 1e30;
                        int candE = -1;
                        vec4 candEnt = vec4(0.0);
                        for (int e = 0; e < RC_MAX_CELL; e++) {
                            if (e >= cnt) break;
                            budget -= 1;
                            if (budget < 0) return;
                            vec4 ent = rcEntryAt(off + e);
                            int slot = int(ent.x + 0.5);
                            int sec = int(ent.y + 0.5);
                            float tHit;
                            if (!heCubeHit(slot, sec, ro, rd, bestT, groupEnd, true, tHit)) continue;
                            if (!(tHit > lastT || (tHit == lastT && e > lastE))) continue;
                            if (candE < 0 || tHit < candT) { candT = tHit; candE = e; candEnt = ent; }
                        }
                        if (candE < 0) break;
                        lastT = candT;
                        lastE = candE;
                        if (!(lastDist < radius)) return;
                        int candSec = int(candEnt.y + 0.5);
                        if (candSec == prevSec && abs(candT - prevT) < 1e-6) continue;
                        armorSum += candEnt.z * rcThickMul;
                        prevSec = candSec;
                        prevT = candT;
                        lastDist = candT;
                        if (candSec <= 2) {
                            distOut = candT;
                            hitPrimary = 1.0;
                            return;
                        }
                        layers++;
                        if (layers >= HE_MAX_LAYERS) return;
                    }
                }
                tFloor = groupEnd;
            }
        }
        // 前进到下一 cell（与 rcSegment 同步进结构）
        if (tMax.x <= tMax.y && tMax.x <= tMax.z) { cell.x += stp.x; tCur = max(tCur, tMax.x); tMax.x += tDelta.x; }
        else if (tMax.y <= tMax.z) { cell.y += stp.y; tCur = max(tCur, tMax.y); tMax.y += tDelta.y; }
        else { cell.z += stp.z; tCur = max(tCur, tMax.z); tMax.z += tDelta.z; }
        if (cell.x < 0 || cell.x >= dims.x || cell.y < 0 || cell.y >= dims.y || cell.z < 0 || cell.z >= dims.z || tCur >= tEnd) return;
    }
}

`

// 单射线 pass：每个片元算 1 个 (顶点, 方向)。x = 点表局部索引（+heChunkStart），
// y = 方向索引（heDirTex 行）。输出 (upper, lower)；无主装命中写 HE_INVALID 哨兵。
export const HE_FIELD_RAY_FRAG = `
precision highp float;
uniform highp sampler2D hePointPos;     // (x,y,z, surfaceIndex)
uniform highp sampler2D hePointNormal;  // (x,y,z)
uniform highp sampler2D heMatrixTex;    // 4 texels/面 = 列主序 matrixWorld 四列
uniform highp sampler2D heDirTex;       // 方向表（xyz, row 0）
uniform int heFieldW;
uniform int heChunkStart;
uniform int hePointCount;
uniform int heDirCount;
uniform highp sampler2D heVisibleTex;  // 可见顶点列表（R = 全局顶点索引；每行 heVisibleW）
uniform int heVisibleW;
uniform int heVisibleCount;
uniform float heUseVisibleMap;         // 1 = 精确 pass（按可见列表压紧，x 为可见槽位）
uniform vec3 heCamPos;
uniform vec3 heRayOutDir;
uniform float heOriginFromCamera;       // 1 = 顶点→相机视图方向，0 = heRayOutDir
uniform float caliber;
uniform float normalization;
uniform float ricochet;
uniform float damage;
uniform float explosionRadius;
${RC_GLSL_CONST}
${RC_GLSL_FUNCS}
${HE_FIELD_COMMON}
mat4 heRaySurfaceMatrix(int si) {
    return mat4(
        texelFetch(heMatrixTex, ivec2(0, si), 0),
        texelFetch(heMatrixTex, ivec2(1, si), 0),
        texelFetch(heMatrixTex, ivec2(2, si), 0),
        texelFetch(heMatrixTex, ivec2(3, si), 0));
}
void main() {
    int di = int(gl_FragCoord.y);
    if (di >= heDirCount) discard;
    int p;
    if (heUseVisibleMap > 0.5) {
        int s = int(gl_FragCoord.x) + heChunkStart;
        if (s >= heVisibleCount) discard;
        p = int(texelFetch(heVisibleTex, ivec2(s % heVisibleW, s / heVisibleW), 0).r + 0.5);
    } else {
        p = int(gl_FragCoord.x) + heChunkStart;
        if (p >= hePointCount) discard;
    }
    ivec2 pc = ivec2(p % heFieldW, p / heFieldW);
    vec4 pt = texelFetch(hePointPos, pc, 0);
    vec3 ln = texelFetch(hePointNormal, pc, 0).xyz;
    mat4 mm = heRaySurfaceMatrix(int(pt.w + 0.5));
    vec3 wp = (mm * vec4(pt.xyz, 1.0)).xyz;
    vec3 wn = normalize(mat3(mm) * ln);
    vec3 dir = texelFetch(heDirTex, ivec2(di, 0), 0).xyz;
    vec3 od = normalize(wn);
    if (heOriginFromCamera > 0.5) {
        vec3 rel = heCamPos - wp;
        float rl = length(rel);
        if (rl > 1e-6) od = rel / rl;
    } else {
        od = heRayOutDir;
    }
    vec3 origin = wp + od * HE_ORIGIN_OFFSET;
    float armor = 0.0;
    float dist = 0.0;
    float hit = 0.0;
    heSampleDir(origin, dir, explosionRadius, armor, dist, hit);
    vec2 v = vec2(HE_INVALID);
    if (hit > 0.5) {
        float falloff = 1.0 - dist / max(explosionRadius, 1e-3);
        v = vec2(0.5 * damage * HE_UPPER * falloff - armor,
                 0.5 * damage * HE_LOWER * falloff - armor);
    }
    gl_FragColor = vec4(v, 0.0, 1.0);
}
`

// 归约 pass：每个顶点读入该 chunk 的所有方向结果，求 maxUpper/maxLower、各自截零
// 后相加归一到 damage，写出 (value*valid, valid)。无有效方向 valid=0（不叠色）。
export const HE_FIELD_REDUCE_FRAG = `
precision highp float;
uniform highp sampler2D heRayTex;
uniform highp sampler2D heSlotTex;     // 与场 RT 同布局：R = 可见槽位+1（0 = 不可见/不写）
uniform float heUseSlotMap;            // 1 = 精确 pass（块范围按可见槽位）
uniform int heDirCount;
uniform int heChunkStart;
uniform int heChunkSize;
uniform int heFieldW;
uniform int hePointCount;
uniform float damage;
#define HE_REDUCE_INVALID ${HE_INVALID.toFixed(1)}
void main() {
    ivec2 c = ivec2(gl_FragCoord.xy);
    int local;
    if (heUseSlotMap > 0.5) {
        int raw = int(texelFetch(heSlotTex, c, 0).r + 0.5);
        if (raw <= 0) discard;
        int s = raw - 1;
        if (s < heChunkStart || s >= heChunkStart + heChunkSize) discard;
        local = s - heChunkStart;
    } else {
        int p = c.x + c.y * heFieldW;
        if (p >= hePointCount) discard;
        local = p - heChunkStart;
        if (local < 0 || local >= heChunkSize) discard;
    }
    float maxU = HE_REDUCE_INVALID;
    float maxL = HE_REDUCE_INVALID;
    float valid = 0.0;
    for (int i = 0; i < ${RC_HE_DIRS}; i++) {
        if (i >= heDirCount) break;
        vec2 v = texelFetch(heRayTex, ivec2(local, i), 0).rg;
        if (v.x > -29000.0) {
            valid = 1.0;
            maxU = max(maxU, v.x);
            maxL = max(maxL, v.y);
        }
    }
    float value = (max(maxL, 0.0) + max(maxU, 0.0)) / max(damage, 1e-3);
    gl_FragColor = vec4(valid > 0.5 ? value : 0.0, valid, 0.0, 1.0);
}
`

export const HE_FIELD_QUAD_VERT = `
void main() {
    gl_Position = vec4(position.xy, 0.0, 1.0);
}
`
