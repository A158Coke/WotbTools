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
// - 单方向 heSampleDir：网格 DDA 按射线 t 区间分段，每 cell 收齐本区间命中后
//   按 t 稳定升序排序并按 heLayersFromHits 口径去重/累加；gun_mask 裁切只过滤
//   gunBarrel，首个主装甲终止并记录距离。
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
#define HE_INVALID ${HE_INVALID.toFixed(1)}

// 双面命中变体：spaced 板按点击链 twoSidedSpaced=true 口径双面计入，
// 其余 section 保持绕序正面剔除（Raycaster FrontSide 同口径）。
// 全局严格跳过 t <= RC_TSKIP（CPU tMin）；tLo/tHi 可按 cell 区间边界控制包含性。
bool heTriHit(int slot, vec3 ro, vec3 rd, float tLo, float tHi,
              bool loInc, bool hiInc, bool twoSided, out float tHit) {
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
    if (t <= RC_TSKIP) return false;
    if (loInc ? (t < tLo) : (t <= tLo)) return false;
    if (hiInc ? (t > tHi) : (t >= tHi)) return false;
    tHit = t;
    return true;
}

// 命中 + gun_mask 裁切过滤（裁切只过滤 gunBarrel，与点击链 isClippedModuleHit 同口径）。
bool heCubeHit(int slot, int sec, vec3 ro, vec3 rd, float tLo, float tHi,
               bool loInc, bool hiInc, out float tHit) {
    if (!heTriHit(slot, ro, rd, tLo, tHi, loInc, hiInc, sec == RC_SEC_SPACED, tHit)) return false;
    if (rcClipEnabled && sec == RC_SEC_GUN_BARREL) {
        vec3 clipPoint = ro + rd * tHit;
        if (dot(rcClipPlane.xyz, clipPoint) + rcClipPlane.w < 0.0) return false;
    }
    return true;
}

// 单方向 HE 采样（口径 = heSplash.ts sampleHeSplash → raycastGridAll →
// heLayersFromHits → computeHeSplash）：
// - DDA 按射线 t 区间分段拥有命中：cell 区间 [cellLow, cellHi)（末端/网格出口
//   包含高界），相邻 cell 在边界处不重不漏；三角形只在其命中点所在 cell 被消费，
//   因此不需要跨 cell 槽位 seen 集合，也不会因 cell 推进跳过同距/近距层。
// - 每个 cell 一次性扫描全部条目（每条目仅扣 1 点预算），把本 cell 命中按 t
//   稳定升序插入（同 t 保持条目遍历顺序），扫描完整个 cell 后再按 CPU
//   heLayersFromHits 口径消费：同 section 且 |Δt|<1e-6 只计一层、半径守卫、
//   名义厚度×rcThickMul 累加到首个主装甲（hull/turret/gun，含自身厚度）终止。
//   先完整收集本 cell 再消费，非距离序条目（如 A, A', ... , B 且 tA<tB<tA'）
//   不会因提前压缩改变最终层序。
// - 每 cell 条目数上限 RC_MAX_CELL=256，本 cell 命中数组大小即该语义上界；
//   预算 RC_BUDGET 耗尽时 fail-closed 视为无效方向。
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
    tEnd = min(tEnd, radius + RC_ADV_EPS);              // CPU raycast tMax = radius + 1e-4
    float tStart = max(max(max(gsm.x, gsm.y), gsm.z), RC_TSKIP);
    if (tEnd <= RC_TSKIP || tStart >= tEnd) return;
    // 与 CPU raycastGridAll startT = t0 + min(1e-7, (t1-t0)*0.5) 同口径
    vec3 p0 = ro + rd * (tStart + min(1e-7, (tEnd - tStart) * 0.5));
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

    int prevSec = -1;
    float prevT = -1.0;
    float lastDist = 0.0;
    int budget = RC_BUDGET;
    float cellLow = RC_TSKIP;
    vec2 hit[RC_MAX_CELL];                              // x = t，y = 条目下标
    for (int s = 0; s < RC_MAX_STEPS; s++) {
        float tExit = min(min(tMax.x, tMax.y), tMax.z);
        float cellHi = min(tExit, tEnd);
        // 高界归属匹配建网格 floor：坐标较高一侧 cell 拥有边界平面。
        // 射线沿正轴出 cell 时高界属于下一 cell（排除）；沿负轴出 cell 时
        // 边界坐标是当前 cell 的下界（floor 仍为当前 cell，包含）。
        bool hiInc = (tExit >= tEnd);
        if (!hiInc) {
            bool negOnly = true;
            if (tMax.x == tExit && stp.x > 0) negOnly = false;
            if (tMax.y == tExit && stp.y > 0) negOnly = false;
            if (tMax.z == tExit && stp.z > 0) negOnly = false;
            hiInc = negOnly;
        }
        vec4 cel = rcCellAt(cell.x + dims.x * (cell.y + dims.y * cell.z));
        int cnt = int(cel.y + 0.5);
        int off = int(cel.x + 0.5);
        int hitCount = 0;
        for (int e = 0; e < RC_MAX_CELL; e++) {
            if (e >= cnt) break;
            budget -= 1;
            if (budget < 0) return;                    // fail-closed：预算耗尽方向无效
            vec4 ent = rcEntryAt(off + e);
            int slot = int(ent.x + 0.5);
            int sec = int(ent.y + 0.5);
            float tHit;
            if (!heCubeHit(slot, sec, ro, rd, cellLow, cellHi, true, hiInc, tHit)) continue;
            int ins = hitCount;
            for (int j = 0; j < hitCount; j++) {
                if (tHit < hit[j].x) { ins = j; break; }
            }
            for (int j = hitCount; j > ins; j--) hit[j] = hit[j - 1];
            hit[ins] = vec2(tHit, float(off + e));
            hitCount++;
        }
        // 本 cell 全部条目收齐后再按最终 t 顺序消费（与 CPU 排序后层序一致）
        for (int i = 0; i < hitCount; i++) {
            vec4 ent = rcEntryAt(int(hit[i].y + 0.5));
            int sec = int(ent.y + 0.5);
            float tHit = hit[i].x;
            if (sec == prevSec && abs(tHit - prevT) < 1e-6) continue;
            if (!(lastDist < radius)) return;          // CPU computeHeSplash 半径守卫
            armorSum += ent.z * rcThickMul;
            prevSec = sec;
            prevT = tHit;
            lastDist = tHit;
            if (sec <= 2) {                            // 首个主装甲（含自身厚度）终止
                distOut = tHit;
                hitPrimary = 1.0;
                return;
            }
        }
        if (!(lastDist < radius)) return;              // 更远 cell 同样不会计入
        if (!(tExit <= tEnd)) break;
        if (tMax.x <= tMax.y && tMax.x <= tMax.z) {
            if (stp.x == 0) break;
            cell.x += stp.x; tMax.x += tDelta.x;
        } else if (tMax.y <= tMax.z) {
            if (stp.y == 0) break;
            cell.y += stp.y; tMax.y += tDelta.y;
        } else {
            if (stp.z == 0) break;
            cell.z += stp.z; tMax.z += tDelta.z;
        }
        if (cell.x < 0 || cell.x >= dims.x || cell.y < 0 || cell.y >= dims.y || cell.z < 0 || cell.z >= dims.z) break;
        cellLow = tExit;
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
