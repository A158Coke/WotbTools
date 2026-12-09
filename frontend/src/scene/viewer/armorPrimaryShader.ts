import { RC_GLSL_CONST, RC_GLSL_FUNCS } from '../armorCollisionPack.js'

export const PBR_VERT = `
    #include <common>
    #include <logdepthbuf_pars_vertex>
    varying highp vec3 vNormal;
    varying highp vec3 vViewPos;
    void main() {
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      vViewPos = mv.xyz;
      vNormal = normalMatrix * normal;
      gl_Position = projectionMatrix * mv;
      #include <logdepthbuf_vertex>
    }
`;
export const PBR_FRAG = `
    precision highp float;
    varying highp vec3 vNormal;
    varying highp vec3 vViewPos;
    uniform float thickness;
    uniform float penetration;
    uniform float caliber;
    uniform float ricochet;
    uniform float normalization;
    uniform float opacity;
    uniform bool isExplosive;   // HEAT 或 HE（BlitzKit isExplosive）
    uniform bool canSplash;     // 仅 HE（BlitzKit canSplash）
    uniform float damage;
    uniform float explosionRadius;
    // HE 溅射热力图：爆点（世界系）+ 每块板自身的局部伤害。
    // 颜色 = 该像素自己的 thickness+spacedThick 与到爆点距离算出的伤害。
    uniform bool heActive;
    uniform highp vec3 heCenter;
    // true = 击穿视图（热力图模式）：把 HE 的可直穿像素盖白（渐变照画）；false = 默认视图。
    uniform bool heatmapMask;
    uniform bool greenPenetration;
    uniform bool advancedHighlighting;
    uniform bool opaque;
    uniform vec2 resolution;
    uniform float metersPerUnit;   // 视空间单位 → 米（场景原生米制，恒为 1，保留 uniform 兼容热力图管线）
    uniform sampler2D spacedArmorBuffer;   // R=外部/间隙甲 thickness/penetration, B=模块 flat, alpha!=0 表示有覆盖
    uniform highp sampler2D spacedArmorDepth; // 最近一层间隙甲/模块的深度（HE 溅射用）
    uniform highp sampler2D spacedSecondDepth; // 第二近层的深度（HEAT 逐 gap 衰减用）
    uniform float spacedSecondValid;           // 0 = 未渲染第二层（回放/旧路径），退回单 gap 衰减
    // 最近层/第二近层各自的消耗（层选择 pass 写入）：R=该层总消耗/P（模块 flat 也计入 R）。
    uniform sampler2D spacedLayerNear;
    uniform sampler2D spacedLayerSecond;
    uniform float spacedLayersValid;           // 0 = 无层消耗通道（回放/8 位回退），按聚合厚度回退
    uniform sampler2D spacedStateBuffer;      // RT1 状态通道：R=首层跳弹标志, G=续飞结果编码
    uniform float spacedSatGuard;
    // 辅助 RT 在整幅画面里的归一化矩形（x0,y0,w,h，原点左下）：3D 回放按目标屏幕矩形分配
    // RT 时，buffer 采样从全画面 UV（gl_FragCoord/resolution）映射到 **rect 局部 RT UV**
    //（scBuf = (sc − xy) / zw：rect 左下角 → (0,0)，右上角 → (1,1)——辅助 RT 由
    // setViewOffset 把该 rect 拉伸铺满，局部 UV 才是 buffer 的采样坐标）。默认 (0,0,1,1)
    // = 全屏恒等，装甲查看器（不设置该 uniform）逐字节等价于旧行为。
    uniform vec4 spacedRect;             // 8 位回退格式（无半浮点 RT）：R 饱和(>=1)时按整穿深保守处理；半浮点下恒 0
    uniform mat4 inverseProjectionMatrix;
    #include <logdepthbuf_pars_fragment>
    #include <clipping_planes_pars_fragment>
    float getDist(vec2 coord, float depth) {
      vec4 clip = vec4(coord * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
      vec4 eye = inverseProjectionMatrix * clip;
      return length(eye.xyz / eye.w);
    }
    vec3 getPenetrationColor(bool isThreeCalibersRule, bool couldHaveRicochet) {
      if (advancedHighlighting && couldHaveRicochet) {
        return vec3(0.0, 1.0, isThreeCalibersRule ? 1.0 : 0.0);
      }
      return vec3(0.0, 1.0, 0.0);
    }
    // Armor Inspector HE 伤害渐变：0 = 暗红/无伤害，1 = 绿（满溅射）。
    vec3 heDamageRamp(float t) {
      vec3 dark = vec3(0.20, 0.0, 0.0);
      vec3 red = vec3(0.90, 0.08, 0.0);
      vec3 orange = vec3(1.0, 0.45, 0.0);
      vec3 yellow = vec3(1.0, 0.90, 0.0);
      vec3 green = vec3(0.20, 0.90, 0.25);
      if (t < 0.25) return mix(dark, red, t / 0.25);
      if (t < 0.50) return mix(red, orange, (t - 0.25) / 0.25);
      if (t < 0.75) return mix(orange, yellow, (t - 0.50) / 0.25);
      return mix(yellow, green, (t - 0.75) / 0.25);
    }
    ${RC_GLSL_CONST}
    ${RC_GLSL_FUNCS}
    void main() {
      #include <logdepthbuf_fragment>
      #include <clipping_planes_fragment>
      vec2 sc = gl_FragCoord.xy / resolution;
      vec2 scBuf = (sc - spacedRect.xy) / spacedRect.zw;
      vec4 spacedData = texture2D(spacedArmorBuffer, scBuf);
      vec4 spacedState = texture2D(spacedStateBuffer, scBuf);
      bool underSpaced = spacedData.a != 0.0;
      // RT1.A = 1：最近覆盖层是外部模块（moduleStateMaterial 写；间隙甲写 0）。
      // 模块在前时，其后间隙板不得跳弹/续飞（用户 2026-10-17）。
      bool moduleInFront = spacedState.a > 0.5;
      bool gapRicochet = underSpaced && spacedState.r > 0.5 && !moduleInFront;   // 首层跳弹标志（RT1，最近板独占）
      highp vec3 viewDir = normalize(vViewPos);
      // 装甲几何在加载时 toNonIndexed + computeVertexNormals ⇒ vNormal 已是逐面
      // 几何法线，与点击判定 hit.face.normal 同源。不得改用 dFdx/dFdy(vViewPos)：
      // 几何输入与运算全程 highp，避免法线/穿深先量化再提升精度；仍使用碰撞逐面
      // 法线，不改为屏幕导数。500 m 视空间 length() 在 mediump 下会溢出。
      highp vec3 nFace = normalize(vNormal);
      // 双面材质（间隙甲）：背面命中把法线翻向相机来向，与点击链 classifyHit 同口径；
      // 正面命中不受影响。
      if (!gl_FrontFacing) nFace = -nFace;
      highp float angle = acos(clamp(dot(nFace, -viewDir), -1.0, 1.0));

      highp mat3 vRotT = transpose(mat3(viewMatrix));
      highp vec3 wPosR = vRotT * (vViewPos - viewMatrix[3].xyz);
      highp vec3 incR = viewDir;
      highp vec3 nVR = nFace;
      highp vec3 rVR = incR - 2.0 * dot(incR, nVR) * nVR;
      highp vec3 reflR = normalize(vRotT * rVR);
      bool threeCal = caliber > thickness * 3.0;
      // 跳弹抑制：真实 3× 口径，或此前已有任何命中层（外部模块/间隙甲）。炮弹穿过
      // 外部模块后沿原方向继续，不再跳弹（用户 2026-10-17 裁示）。
      bool noRicochet = threeCal || underSpaced;
      bool mayRicochet = angle >= ricochet;
      float penChance = -1.0;
      float splashChance = 0.0;
      float heDamageNorm = 0.0;
      // HE 白色遮罩（击穿视图）判定结果；渐变的 heArmor 在各自分支内自算。
      float hePenMask = 0.0;
      bool ricocheted = false;
      bool contPen = false;
      int contCls = 0;
      highp float contChance = 0.0;
      highp float rcDiag = 0.0;
      if (gapRicochet) {
        // 首层间隙板跳弹：炮弹不再接触本主装甲（与点击链同结果）。续飞已由**间隙板
        // 着色器**在其自身几何（真实起点/法线）上算毕并编码进 B——此处只解读，
        // 不得在本面重算（review 2026-10-13：两块板无平行约束）。
        //   0.0 = 无续飞结果 → 维持紫；(0.2,0.8) = 续飞击穿（概率带）；1.0 = 续飞被挡 → 红
        rcDiag = floor(spacedState.b * 255.0 + 0.5);
        float code = spacedState.g;
        if (code <= 0.0) {
          penChance = 0.0; ricocheted = true;
        } else if (code >= 1.0) {
          penChance = 0.0; ricocheted = false;
        } else {
          penChance = clamp((code - 0.2) / 0.6, 0.0, 1.0);
          ricocheted = false;
          contPen = true;
        }
      } else if (!noRicochet && mayRicochet) {
        penChance = 0.0; ricocheted = true;
        // 跳弹续飞（GPU 求交）：反射线在打包碰撞几何上做出射段判定，
        // 语义 = 点击判定跳弹后的 judgePenetration 二次判定（强制不跳弹）。
        // 仅动能弹可入本分支（爆炸弹 ricochet=90°）。v5.3 全分辨率逐像素：
        //   rcMode>=1 —— 网格 DDA 求交（与原热力图同精度、同帧计算）；
        //   rcMode=0 —— 关闭（维持紫）。
        // 注：入射侧无消耗可言——有覆盖(underSpaced)时 noRicochet 恒真进不了本分支，
        // 故续飞初始穿深恒为 penetration×0.75，与点击链首层跳弹精确一致。
        // 全分辨率逐像素续飞（v5.3）：网格 DDA + 取数预算把单像素求交压回
        // 原热力图量级，不再需要低清类通道中转（与原热力图同精度、同帧计算）
        if (rcMode >= 1) {
          contCls = rcContinue(wPosR, reflR, penetration * RC_RICO_MUL, contChance, rcDiag);
          if (contCls == 1) { penChance = contChance; ricocheted = false; contPen = true; }   // 续飞击穿→绿
          else if (contCls == 2) {
            ricocheted = false;
            // 名义被挡但 1–99%：显示概率带，不写死红色（与结果卡一致）。
            float p = clamp(contChance, 0.0, 1.0);
            float pct = floor(p * 100.0 + 0.5);
            if (pct >= 1.0 && pct <= 99.0) penChance = p;
          }
        }
      } else {
        float ratio = thickness > 0.0 ? caliber / thickness : 0.0;
        bool twoCal = ratio > 2.0;
        // BlitzKit：主装甲对自身厚度/角度独立套用转正；前置间隙甲/外部模块
        // 不会取消它的 normalization（逐层，不继承首层状态）。
        float norm = twoCal
          ? (1.4 * normalization * caliber) / (2.0 * thickness)
          : normalization;
        // 掠射角保护：mediump 下 cos 可能为 0/负，必须与 resolveLayerGeometry 的
        // 1e-6 下界一致，否则会写入 inf/负厚度并反向扣减覆盖（review 2026-10-18）。
        highp float finalThick = thickness / max(cos(max(0.0, angle - norm)), 1e-6);
        float rem = penetration;
        highp float spacedEff = 0.0;
        // 8 位回退格式 R 饱和：累计值只知 >=1，真实消耗未知；不得当成恰好
        // 一份穿深去算高斯 CDF（200mm 间隙甲/100mm 穿深会被算成 14%）。
        // fail-closed：直接按 blocked 概率处理。
        bool spacedSatBlocked = false;
        // 间隙甲 CDF 的区间基准：若 RT1 最近覆盖层是外部模块，模块 flat 在
        // 间隙甲之前消耗，间隙层 CDF 必须用 P−moduleFlat；否则用原始 P。
        // 均值必须保留符号：模块厚于穿深时区间仍可能保留正向尾部
        // （P199/chassis200/spaced1/hull1 → 均值−1，5.0% 仍可穿），
        // 不得用 max(0, ·) 截断（review 2026-10-18 第二反例）。
        highp float spacedProbBase = penetration;
        // Armor Inspector 概率区间：±5% = ±3σ；两端一起平移，σ 保持不变。
        highp float pMin = penetration * 0.95;
        highp float pMax = penetration * 1.05;
        if (underSpaced) {
          // RT0.R = 各间隙板/模块的逐层 actual effective / penetration 累加
          // （SPACED_FRAG 与 EXTERNAL_FRAG 同口径）；不再用 RT1 最近层差额修正。
          // 累计值可能 >1：半浮点 RT 保留；8 位回退在 R 饱和时按整穿深保守处理。
          highp float rawTotal = spacedData.r;
          spacedSatBlocked = spacedSatGuard > 0.5 && rawTotal >= 1.0;
          highp float totalConsume = spacedSatBlocked ? 1.0 : max(0.0, rawTotal);
          // B = 外部模块 flat 消耗；从总消费中分离间隙甲 normalized effective。
          highp float moduleFlat = max(0.0, spacedData.b * penetration);
          spacedEff = max(0.0, totalConsume * penetration - moduleFlat);
          spacedProbBase = moduleInFront ? (penetration - moduleFlat) : penetration;
          float spacedThick = totalConsume * penetration;
          // 判定/热力图按实际等效厚度消耗一次（与 penetration.js 的
          // remainingPen -= effective 一致）；不能用 3× 概率区间把确定性的
          // 穿透判成红色。Armor Inspector 概率只作为结果卡上的补充数值。
          pMin -= totalConsume * penetration;
          pMax -= totalConsume * penetration;
          rem -= spacedThick;
          // HE（canSplash）即使 rem<=0 也走 SPLASH/BLOCKED，不能落进贯穿 CDF；
          // HEAT 没有溅射，名义 rem 耗尽时随机区间仍可能有正尾，必须继续 gap
          // 衰减并进入 CDF（review 2026-10-18：spaced100→0.1m→hull1 卡片 13.19%）。
          if (isExplosive) {
            float spacedDist = getDist(sc, texture2D(spacedArmorDepth, scBuf).r);
            // 主甲距离直接取视空间：gl_FragCoord.z 在对数深度下不能按标准投影反算；
            // 间隙甲辅助 RT 恒为标准深度，getDist 口径不变。投影到 highp viewDir 而不用
            // length()：与本文件其它距离同口径，避开 500 m 处 mediump 溢出。
            highp float primaryDist = dot(vViewPos, viewDir);
            // 深度反投影得到视空间距离；场景原生米制，metersPerUnit=1（恒等）
            float distArmor = (primaryDist - spacedDist) * metersPerUnit;
            if (canSplash) {
              // Armor Inspector HE 热力图：以爆点为圆心的距离衰减 + 名义装甲，
              // 输出连续伤害渐变（不再用 0/1 的 splashChance 二值橙色）。
              // 没有爆点（尚未点击）时保持透明，不拿间隙距离伪造分布。
              if (heActive) {
                // 8 位 RT 的 R 饱和：累计间隙甲厚度只知 >=1 倍穿深，真实装甲未知；
                // HE 热力图必须按 0 伤害端 fail-closed，不能用 penetration 冒充
                // 实际厚度去画正值（评审 P2）。
                if (spacedSatBlocked) {
                  splashChance = 0.0;
                  heDamageNorm = 0.0;
                } else {
                  // Armor Inspector HE 热力图（shader 67）：满伤距离衰减 − 1.3×装甲，
                  // 按满伤归一。与面板 0.5·D·(0.75/1.25) − Σ名义装甲是两条路径；
                  // 热力图用 1.3 的装甲系数和满伤基准，薄板/近爆点才会明显发热。
                  float heArmor = (thickness + spacedThick) * 1.3;
                  float heDist = length(wPosR - heCenter);
                  float splashDamage = damage * (1.0 - heDist / max(explosionRadius, 1e-3)) - heArmor;
                  splashChance = step(0.0, splashDamage);
                  heDamageNorm = clamp(splashDamage / max(damage, 1e-3), 0.0, 1.0);
                }
              } else {
                splashChance = 0.0;
                heDamageNorm = 0.0;
              }
              penChance = 0.0;
            } else {
              // HEAT gap decay：与 penetration.js 同一 0.5/m，并按同一顺序重放：
              //   剩余 = P − c1; ×f(gap1); − c2; ×f(gap2); − 其余聚合厚度
              // c1/c2 = 最近层/第二近层各自的总消耗（层选择 pass 的 R 通道；模块 flat 已含在 R）；
              // 其余层（第二层之后 / 未被选择通道覆盖）合并到最后扣除。
              // 单层（无第二层）即 (P−c1)·f，与点击链的「先扣板再衰减」一致；
              // 层消耗通道缺失（3D 回放/8 位回退）才退回聚合厚度的一次扣除。
              float gapLoss;
              highp float f1 = 1.0;
              highp float f2 = 1.0;
              bool hasSecond = false;
              if (spacedSecondValid > 0.5) {
                highp float secondLayerDist = getDist(sc, texture2D(spacedSecondDepth, scBuf).r);
                if (secondLayerDist > spacedDist + 1e-3 && secondLayerDist < primaryDist - 1e-3) {
                  f1 = max(0.0, 1.0 - 0.5 * (secondLayerDist - spacedDist));
                  f2 = max(0.0, 1.0 - 0.5 * (primaryDist - secondLayerDist));
                  hasSecond = true;
                } else {
                  f1 = max(0.0, 1.0 - 0.5 * distArmor);
                }
              } else {
                f1 = max(0.0, 1.0 - 0.5 * distArmor);
              }
              gapLoss = hasSecond ? f1 * f2 : f1;
              highp float consumed = totalConsume * penetration;
              if (spacedLayersValid > 0.5) {
                highp vec4 nearLayer = texture2D(spacedLayerNear, scBuf);
                highp float c1 = nearLayer.r * penetration; // R = 该层总消耗（已含模块 flat；B 是其子集，不能再加）
                highp float c2 = 0.0;
                if (hasSecond) {
                  highp vec4 secondLayer = texture2D(spacedLayerSecond, scBuf);
                  c2 = secondLayer.r * penetration;
                }
                highp float cRest = max(0.0, consumed - c1 - c2);
                highp float pMinPre = pMin + consumed;
                highp float pMaxPre = pMax + consumed;
                if (hasSecond) {
                  pMin = ((pMinPre - c1) * f1 - c2) * f2 - cRest;
                  pMax = ((pMaxPre - c1) * f1 - c2) * f2 - cRest;
                } else {
                  pMin = (pMinPre - c1) * f1 - cRest;
                  pMax = (pMaxPre - c1) * f1 - cRest;
                }
              } else if (hasSecond) {
                // 8 位回退且确有第二层：拿不到各层厚度，旧式 (P−Σt)·f1·f2 会把
                // 第二层厚度多衰减一次、系统性高估（例如 200/10+100/0.5+0.5/50
                // 桌上 50.6mm vs 逐层 31.9mm）。改用对任意层厚拆分都不大于逐层
                // 剩余的顺序：全部间隙衰减作用在未扣厚度上，再一次性扣总消耗。
                highp float pMinPre = pMin + consumed;
                highp float pMaxPre = pMax + consumed;
                pMin = pMinPre * gapLoss - consumed;
                pMax = pMaxPre * gapLoss - consumed;
              } else {
                // 单层与旧回放：无第二层时 (P−c1)·f 与逐层顺序一致，保持现状。
                pMin *= gapLoss;
                pMax *= gapLoss;
              }
            }
          }
        }
        // HE 白色遮罩 = 点击卡片的「击穿」（PENETRATION）判定，逐条与判定链同源：
        //   ① 该像素射线上主装必须是**第一层**：履带/炮管/间隙甲在前时，判定链对 HE
        //      首面非主装一律 penetrated=false（卡片走 SPLASH/BLOCKED），不算击穿——
        //      即被前置层提前挡下。RT0 有任何覆盖（underSpaced）正对该情形。
        //   ② 等效厚度必须落在穿深浮动区间下端以内：卡片的概率链 CDF 只在
        //      thickness <= 0.95×穿深 时夹到 100%（标题 PENETRATION）；区间内的
        //      「可能击穿」（1–99%）不着白，区间外（BLOCKED）也不着白。
        //   ③ 穿深为 0（数据缺失）：判定链给 0%，同样不亮（cdfForInterval 的
        //      min===max 分支返回 0，不能靠 thickness<=pMin 的等号蒙混）。
        if (canSplash && !underSpaced && penetration > 0.0 && finalThick <= pMin) {
          hePenMask = 1.0;
        }
        if (penChance < 0.0) {
          // 均值与宽度同时传播：σ = (max-min)/6，不得按扣减后的 rem 重算。
          if (spacedSatBlocked) {
            // 8 位 R 饱和：真实累计厚度未知，按 blocked 处理（fail-closed）。
            penChance = 0.0;
          } else if (pMax <= 0.0) {
            penChance = 0.0;
          } else {
            highp float sigma = max((pMax - pMin) / 6.0, 1e-4);
            highp float mu = 0.5 * (pMin + pMax);
            penChance = clamp(aiNormalCdf((mu - finalThick) / sigma), 0.0, 1.0);
            // 间隙甲层也参与 CDF：GPU additive 只有总 normalized 厚度，
            // 用聚合厚度乘一次 CDF。前置模块用 spacedProbBase 先平移区间；
            // 单间隙层精确，多层仍为同向近似（RT0 无法恢复逐层顺序）。
            if (spacedEff > 0.0) {
              highp float sSigma = max(penetration * 0.05 / 3.0, 1e-4);
              penChance *= clamp(aiNormalCdf((spacedProbBase - spacedEff) / sSigma), 0.0, 1.0);
            }
          }
          if (canSplash) {
            if (heActive) {
              // 同 shader 67 的热力图口径（满伤衰减 − 1.3×装甲，满伤归一）。
              float heArmor2 = thickness * 1.3;
              float heDist2 = length(wPosR - heCenter);
              float splash = damage * (1.0 - heDist2 / max(explosionRadius, 1e-3)) - heArmor2;
              splashChance = step(0.0, splash);
              heDamageNorm = clamp(splash / max(damage, 1e-3), 0.0, 1.0);
            } else {
              splashChance = 0.0;
              heDamageNorm = 0.0;
            }
          }
        }
      }
      float alpha = opaque ? 1.0 : 0.5;
      vec3 base = vec3(1.0, splashChance * 0.392, 0.0);
      if (advancedHighlighting && ricocheted) base = vec3(1.0, base.g, 1.0);
      if (canSplash) {
        // 溅射伤害渐变（点击判定口径）在**两个视图都保留**：默认视图就是它本身；
        // 击穿视图在渐变之上把「可直穿」像素盖成白色。注意白色优先级高于渐变：
        // 白 = 该处 HE 打得穿（与结果卡 PENETRATION 同源），比该点的伤害读数更关键；
        // 其余像素仍按 heDamageNorm 走暗红→绿与 0.18–0.95 alpha 渐变。
        // 每块板自身的局部伤害：thickness+spacedThick 与到爆点距离。
        vec3 heColor = heDamageRamp(heDamageNorm);
        // 零伤害仍是热力图的 0 端（暗红），不能整块透明——只有未激活/无爆点
        // 才透明；否则无法区分“零伤害的装甲”和“没开热力图”（评审 P2）。
        float heAlpha = heActive ? mix(0.18, 0.95, heDamageNorm) : 0.0;
        if (heatmapMask && hePenMask > 0.5) {
          // 白色提示不依赖点击（选弹种即显示）；点击后只是把该像素的渐变盖住。
          heColor = vec3(1.0);
          heAlpha = 0.95;
        }
        gl_FragColor = vec4(heColor, heAlpha);
      } else if (greenPenetration || advancedHighlighting) {
        // 概率色带：红 → 橙 → 黄 → 绿；高概率端保留 overmatch 青蓝/续飞纯绿。
        // 旧的 base/penColor 二次混合在 30%–60% 之间几乎都是暗红/橄榄色，
        // 这里加入橙/黄中间色相，让相邻概率段的颜色差异一眼可辨。
        vec3 penColor = contPen ? vec3(0.0, 1.0, 0.0) : getPenetrationColor(threeCal, mayRicochet);
        float p = clamp(penChance, 0.0, 1.0);
        vec3 orange = vec3(1.0, 0.45, 0.0);
        vec3 yellow = vec3(1.0, 0.90, 0.0);
        vec3 heat;
        if (p < 0.34) {
          heat = mix(base, orange, p / 0.34);
        } else if (p < 0.67) {
          heat = mix(orange, yellow, (p - 0.34) / 0.33);
        } else {
          heat = mix(yellow, penColor, (p - 0.67) / 0.33);
        }
        gl_FragColor = vec4(heat, alpha);
      } else {
        gl_FragColor = vec4(base, (1.0 - penChance) * alpha);
      }
      // 防编译器消除 rcContinue 调用：out 参数副作用必须可能被观测
      if (rcDiag > 1e30) gl_FragColor = vec4(0.0, 0.0, 0.0, 0.0);
      gl_FragColor.a *= opacity;
    }
`;
