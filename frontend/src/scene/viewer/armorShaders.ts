import * as THREE from 'three'
import type { Plane, Side, ShaderMaterial } from 'three'
import { RC_GLSL_CONST, RC_GLSL_FUNCS } from '../armorCollisionPack.js'
import { PBR_FRAG, PBR_VERT } from './armorPrimaryShader.js'
export { PBR_FRAG, PBR_VERT }

const EXTERNAL_VERT = `
    #include <clipping_planes_pars_vertex>
    void main() {
      #include <begin_vertex>
      #include <project_vertex>
      #include <clipping_planes_vertex>
    }
`;
const EXTERNAL_FRAG = `
    uniform float thickness;
    uniform float penetration;
    uniform sampler2D layerSelectDepth;
    uniform float layerSelectEnabled;
    uniform float layerSelectClass;
    uniform sampler2D layerSelectNearClass;
    uniform float layerSelectClassDedup;
    uniform vec2 resolution;
    #include <clipping_planes_pars_fragment>
    void main() {
      #include <clipping_planes_fragment>
      // 层选择 pass：只保留深度等于目标层的片元，把该层的消耗写进独立通道。
      // 阈值与第二近层 pass 的 1e-6 一致：secondDepth 保证 > near+1e-6，
      // 因此 near/second 两个选择带互斥，同一片元不会同时写进两层。
      if (layerSelectEnabled > 0.5) {
        float sd = texture2D(layerSelectDepth, gl_FragCoord.xy / resolution).r;
        if (abs(gl_FragCoord.z - sd) > 1e-6) discard;
        // 第二层消耗选择复用第二近层深度 pass 的模块排除条件：最近层是履带/炮管时，
        // 同种类的重复表面即使落在第二层的 ±1e-6 深度窗口内也不得计入 c2
        // （模块消耗材质不写深度，无法靠深度测试遮挡）。
        if (layerSelectClassDedup > 0.5) {
          float nc = texture2D(layerSelectNearClass, gl_FragCoord.xy / resolution).a;
          if (nc > 0.1 && abs(nc - layerSelectClass) < 0.05) discard;
        }
      }
      // R = 该层总消耗（模块 flat 也计入 R）；B 仅标记模块子集，供 RT1 读取。
      // A = 模块种类（1=履带/chassis，2=炮管/gun，0=装甲板），只在层选择 pass 写入：
      // 第二近层 pass 据此丢弃与最近层同种类的模块表面——点击链 collectFilteredHits
      // 对同一 moduleVariant 只保留首次命中，履带背/侧面不是独立层，也不能把
      // 其后 gap 拆成两段（0.5/m 的乘积会放大穿透）。
      gl_FragColor = vec4(thickness / penetration, 0.0, thickness / penetration,
                          layerSelectEnabled > 0.5 ? layerSelectClass : 1.0);
    }
`;
export function standardDepthMaterial(side: Side = THREE.FrontSide): ShaderMaterial {
    return new THREE.ShaderMaterial({
        vertexShader: EXTERNAL_VERT, fragmentShader: DEPTH_ONLY_FRAG,
        colorWrite: false, depthTest: true, depthWrite: true, side, clipping: true,
    });
}
export function createDepthStencilTexture(width: number, height: number): THREE.DepthTexture {
    const depth = new THREE.DepthTexture(width, height);
    depth.format = THREE.DepthStencilFormat;
    depth.type = THREE.UnsignedInt248Type;
    return depth;
}
export function externalMaterial(thickness: number, penetration: number | null | undefined, clip: Plane | null | undefined): ShaderMaterial {
    return new THREE.ShaderMaterial({
        vertexShader: EXTERNAL_VERT, fragmentShader: EXTERNAL_FRAG,
        depthWrite: false, depthTest: true,
        blending: THREE.AdditiveBlending,
        ...(clip != null ? { clipping: true, clippingPlanes: [clip] } : {}),
        uniforms: {
            thickness: { value: thickness }, penetration: { value: penetration || 200 },
            layerSelectDepth: { value: null }, layerSelectEnabled: { value: 0 },
            layerSelectClass: { value: 0 },
            layerSelectNearClass: { value: null }, layerSelectClassDedup: { value: 0 },
            resolution: { value: new THREE.Vector2(1, 1) },
        },
    });
}
const SPACED_VERT = `
    varying highp vec3 vNormal;
    varying highp vec3 vViewPos;
    void main() {
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      vViewPos = mv.xyz;
      vNormal = normalMatrix * normal;
      gl_Position = projectionMatrix * mv;
    }
`;
const DEPTH_ONLY_FRAG = `
    #include <clipping_planes_pars_fragment>
    void main() {
      #include <clipping_planes_fragment>
      gl_FragColor = vec4(0.0);
    }
`;
const SPACED_FRAG = `
    precision highp float;
    varying highp vec3 vNormal;
    varying highp vec3 vViewPos;
    uniform float thickness;
    uniform float penetration;
    uniform float caliber;
    uniform float ricochet;
    uniform float normalization;
    uniform sampler2D layerSelectDepth;
    uniform float layerSelectEnabled;
    uniform float layerSelectClass;
    uniform sampler2D layerSelectNearClass;
    uniform float layerSelectClassDedup;
    uniform vec2 resolution;
    void main() {
      if (layerSelectEnabled > 0.5) {
        float sd = texture2D(layerSelectDepth, gl_FragCoord.xy / resolution).r;
        if (abs(gl_FragCoord.z - sd) > 1e-6) discard;
      }
      highp vec3 viewDir = normalize(vViewPos);
      // 同一 flat vNormal 面法线；不要用 dFdx/dFdy(vViewPos)（移动端 mediump 导数会错乱）。
      // 视线方向用 highp：500 m 处 mediump length() 会在平方时溢出。
      highp vec3 nFace = normalize(vNormal);
      // BackSide clone（开放板出射面）：three 以翻转 gl.frontFace 实现 BackSide，
      // 被保留的背面片元在 GL 里是 front-facing（gl_FrontFacing == true）。必须按
      // FLIP_SIDED 显式翻回几何法线——否则入射角变成 π−θ、cos 落 1e-6 下界，
      // 等效厚度爆炸（20mm 背面屏会被算成 2e7mm）。
      #ifdef FLIP_SIDED
        nFace = -nFace;
      #endif
      // 双面材质（间隙甲）：背面命中把法线翻向相机来向，与点击链 classifyHit 同口径；
      // 正面命中不受影响。
      if (!gl_FrontFacing) nFace = -nFace;
      highp float angle = acos(clamp(dot(nFace, -viewDir), -1.0, 1.0));
      // RT1 只对最近的间隙板做跳弹判定；本 additive 通道只累计各层
      // normalized effective，后续高倾角间隙板不能被写成 R=1（CPU layerIndex>0 已抑制跳弹）。
      bool twoCal = caliber > thickness * 2.0 && thickness > 0.0;
      float finalNorm = twoCal
        ? (1.4 * normalization * caliber) / (2.0 * thickness)
        : normalization;
      // 与 resolveLayerGeometry 同一 1e-6 余弦下界，防掠射角 inf/负厚度。
      highp float finalThick = thickness / max(cos(max(0.0, angle - finalNorm)), 1e-6);
      gl_FragColor = vec4(finalThick / penetration, 1.0, 0.0,
                          layerSelectEnabled > 0.5 ? layerSelectClass : 1.0);
    }
`;
const SPACED_STATE_FRAG = `
    precision highp float;
    varying highp vec3 vNormal;
    varying highp vec3 vViewPos;
    uniform float thickness;
    uniform float penetration;
    uniform float caliber;
    uniform float ricochet;
    uniform float normalization;
    ${RC_GLSL_CONST}
    ${RC_GLSL_FUNCS}
    void main() {
      highp vec3 viewDir = normalize(vViewPos);
      // 同一 flat vNormal 面法线；不要用 dFdx/dFdy(vViewPos)（移动端 mediump 导数会错乱）。
      // 视线方向用 highp：500 m 处 mediump length() 会在平方时溢出。
      highp vec3 nFace = normalize(vNormal);
      // 双面材质（间隙甲）：背面命中把法线翻向相机来向，与点击链 classifyHit 同口径；
      // 正面命中不受影响。
      if (!gl_FrontFacing) nFace = -nFace;
      highp float angle = acos(clamp(dot(nFace, -viewDir), -1.0, 1.0));
      bool threeCal = caliber > thickness * 3.0;
      bool ricocheted = !threeCal && angle >= ricochet;
      // R 通道已逐层写 normalized effective；状态通道不再需要 normalization 差额。
      float bCode = 0.0;
      highp float rcDiag = 0.0;
      if (ricocheted && rcMode >= 1) {
        highp mat3 vRotT = transpose(mat3(viewMatrix));
        highp vec3 wPosR = vRotT * (vViewPos - viewMatrix[3].xyz);
        highp vec3 incR = viewDir;
        highp vec3 nVR = nFace;
        highp vec3 rVR = incR - 2.0 * dot(incR, nVR) * nVR;
        highp vec3 reflR = normalize(vRotT * rVR);
        highp float contChance = 0.0;
        int contCls = rcContinue(wPosR, reflR, penetration * RC_RICO_MUL, contChance, rcDiag);
        if (contCls == 1) bCode = 0.2 + 0.6 * clamp(contChance, 0.0, 1.0);
        else if (contCls == 2) {
          // 名义被挡但概率为 1–99%：编码概率带（与卡片“可能击穿 p%”一致）；
          // 0%/100% 仍编码 1.0 = 硬红（卡片隐藏概率、显示 BLOCKED）。
          float p = clamp(contChance, 0.0, 1.0);
          float pct = floor(p * 100.0 + 0.5);
          bCode = (pct >= 1.0 && pct <= 99.0) ? 0.2 + 0.6 * p : 1.0;
        }
        // 防编译器消除 rcContinue 调用：out 参数副作用必须可能被观测
        if (rcDiag > 1e30) bCode = -1.0;
      }
      // A=0：本片元是间隙甲（不是外部模块）；模块状态材质写 A=1，PBR 据此抑制
      // 「模块在前」时其后间隙板的跳弹/续飞。
      gl_FragColor = vec4(ricocheted ? 1.0 : 0.0, bCode, rcDiag / 255.0, 0.0);
    }
`;
const MODULE_STATE_FRAG = `
    #include <clipping_planes_pars_fragment>
    void main() {
      #include <clipping_planes_fragment>
      gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
    }
`;
export function moduleStateMaterial(clip: Plane | null | undefined): ShaderMaterial {
    return new THREE.ShaderMaterial({
        vertexShader: EXTERNAL_VERT, fragmentShader: MODULE_STATE_FRAG,
        depthWrite: true, depthTest: true,
        blending: THREE.CustomBlending,
        blendEquation: THREE.AddEquation,
        blendSrc: THREE.ZeroFactor, blendDst: THREE.OneFactor,
        blendEquationAlpha: THREE.AddEquation,
        blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.ZeroFactor,
        ...(clip != null ? { clipping: true, clippingPlanes: [clip] } : {}),
    });
}

export function createArmorShaderContext() {
    const resUniform = { value: new THREE.Vector2(1, 1) };

    const rcUniforms: Record<string, { value: unknown }> & {
        rcClipPlane: { value: THREE.Vector4 };
        rcClipEnabled: { value: boolean };
    } = {
        rcThickMul: { value: 1 },
        rcEnabled: { value: false },
        rcMode: { value: 0 },
        rcWorldTris: { value: null },
        rcTriRows: { value: 1 },
        rcGridCells: { value: null },
        rcGridEntries: { value: null },
        rcGridMin: { value: new THREE.Vector3(0, 0, 0) },
        rcCell: { value: 0.45 },
        rcGridDimsF: { value: new THREE.Vector3(1, 1, 1) },
        rcCellRows: { value: 1 },
        rcEntryRows: { value: 1 },
        rcEntryTotal: { value: 0 },
        rcClipPlane: { value: new THREE.Vector4() },
        rcClipEnabled: { value: false },
    };
    function penetrationMaterial(thickness: number): ShaderMaterial {
        return new THREE.ShaderMaterial({
            vertexShader: PBR_VERT, fragmentShader: PBR_FRAG,
            transparent: true, depthWrite: false,
            uniforms: {
                thickness: { value: thickness },
                penetration: { value: 200 },
                caliber: { value: 120 },
                ricochet: { value: 70.0 * Math.PI / 180 },
                normalization: { value: 0.0 },
                greenPenetration: { value: false },
                advancedHighlighting: { value: true },
                opaque: { value: false },
                isExplosive: { value: false },
                canSplash: { value: false },
                damage: { value: 0 },
                explosionRadius: { value: 0 },
                heActive: { value: false },
                heCenter: { value: new THREE.Vector3(0, 0, 0) },
                heatmapMask: { value: false },
                resolution: resUniform,
                metersPerUnit: { value: 1 },
                opacity: { value: 1 },
                spacedArmorBuffer: { value: emptySpacedTexture() },
                spacedArmorDepth: { value: null },
                spacedSecondDepth: { value: emptySpacedTexture() },
                spacedSecondValid: { value: false },
                // 最近层/第二近层各自的消耗（R=间隙板等效/P，B=模块 flat/P），
                // 层选择 pass 写入；valid=0（回放/未渲染）时主甲按聚合厚度回退。
                spacedLayerNear: { value: emptySpacedTexture() },
                spacedLayerSecond: { value: emptySpacedTexture() },
                spacedLayersValid: { value: false },
                spacedStateBuffer: { value: emptySpacedTexture() },
                spacedSatGuard: { value: 0 },
                spacedRect: { value: new THREE.Vector4(0, 0, 1, 1) },
                inverseProjectionMatrix: { value: null },
                rcThickMul: rcUniforms.rcThickMul,
                rcEnabled: rcUniforms.rcEnabled,
                rcMode: rcUniforms.rcMode,
                rcWorldTris: rcUniforms.rcWorldTris,
                rcTriRows: rcUniforms.rcTriRows,
                rcGridCells: rcUniforms.rcGridCells,
                rcGridEntries: rcUniforms.rcGridEntries,
                rcGridMin: rcUniforms.rcGridMin,
                rcCell: rcUniforms.rcCell,
                rcGridDimsF: rcUniforms.rcGridDimsF,
                rcCellRows: rcUniforms.rcCellRows,
                rcEntryRows: rcUniforms.rcEntryRows,
                rcEntryTotal: rcUniforms.rcEntryTotal,
                rcClipPlane: rcUniforms.rcClipPlane,
                rcClipEnabled: rcUniforms.rcClipEnabled,
            },
        });
    }
    function spacedCommonUniforms(thickness: number, penetration: number | null | undefined) {
        return {
            thickness: { value: thickness }, penetration: { value: penetration || 200 },
            caliber: { value: 120 }, ricochet: { value: 70 * Math.PI / 180 }, normalization: { value: 0 },
            layerSelectDepth: { value: null }, layerSelectEnabled: { value: 0 },
            layerSelectClass: { value: 0 },
            layerSelectNearClass: { value: null }, layerSelectClassDedup: { value: 0 },
            resolution: { value: new THREE.Vector2(1, 1) },
            rcThickMul: rcUniforms.rcThickMul,
            rcEnabled: rcUniforms.rcEnabled,
            rcMode: rcUniforms.rcMode,
            rcWorldTris: rcUniforms.rcWorldTris,
            rcTriRows: rcUniforms.rcTriRows,
            rcGridCells: rcUniforms.rcGridCells,
            rcGridEntries: rcUniforms.rcGridEntries,
            rcGridMin: rcUniforms.rcGridMin,
            rcCell: rcUniforms.rcCell,
            rcGridDimsF: rcUniforms.rcGridDimsF,
            rcCellRows: rcUniforms.rcCellRows,
            rcEntryRows: rcUniforms.rcEntryRows,
            rcEntryTotal: rcUniforms.rcEntryTotal,
            rcClipPlane: rcUniforms.rcClipPlane,
            rcClipEnabled: rcUniforms.rcClipEnabled,
        };
    }
    function spacedMaterial(thickness: number, penetration: number | null | undefined, side: Side): ShaderMaterial {
        return new THREE.ShaderMaterial({
            vertexShader: SPACED_VERT, fragmentShader: SPACED_FRAG,
            depthWrite: false, depthTest: true,
            blending: THREE.AdditiveBlending,
            side,
            uniforms: spacedCommonUniforms(thickness, penetration),
        });
    }
    function spacedStateMaterial(thickness: number, penetration: number | null | undefined): ShaderMaterial {
        return new THREE.ShaderMaterial({
            vertexShader: SPACED_VERT, fragmentShader: SPACED_STATE_FRAG,
            depthWrite: true, depthTest: true, blending: THREE.NoBlending,
            side: THREE.DoubleSide,
            uniforms: spacedCommonUniforms(thickness, penetration),
        });
    }
    let _emptySpacedTex: THREE.DataTexture | null = null;
    function emptySpacedTexture(): THREE.DataTexture {
        if (!_emptySpacedTex) {
            const d = new Uint8Array([0, 0, 0, 0]);
            _emptySpacedTex = new THREE.DataTexture(d, 1, 1, THREE.RGBAFormat);
            _emptySpacedTex.needsUpdate = true;
        }
        return _emptySpacedTex;
    }

    function dispose(): void {
        if (_emptySpacedTex) { _emptySpacedTex.dispose(); _emptySpacedTex = null }
    }
    return {
        resUniform, rcUniforms, emptySpacedTexture,
        penetrationMaterial, spacedMaterial, spacedStateMaterial,
        externalMaterial, moduleStateMaterial, dispose,
    }
}
