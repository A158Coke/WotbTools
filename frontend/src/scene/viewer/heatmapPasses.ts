import * as THREE from 'three'
import { shellTypeOf, rolledPenetration } from './armorPlateModel.js'
import { shotBallisticLength } from '../agentData.js'
import type { HeatmapDeps } from './heatmap.js'
import type { createArmorShaderContext } from './armorShaders.js'

type PassDeps = Pick<HeatmapDeps, 'getRenderer' | 'getCamera' | 'getSelectedShell' | 'equipmentCoeffs' | 'getWorldMetersPerUnit'> & {
  getPrimaryArmorScene: () => THREE.Scene | null; getSpacedArmorScene: () => THREE.Scene | null; getSpacedStateScene: () => THREE.Scene | null
  getSpacedSecondRT: () => THREE.WebGLRenderTarget | null
  getSpacedPrimaryRT: () => THREE.WebGLRenderTarget | null
  ensureSpacedSecondTargets: () => boolean
  ensureSpacedLayerTargets: () => boolean
  ensureSpacedNearClassRT: () => boolean
  getSpacedNearLayerRT: () => THREE.WebGLRenderTarget | null
  getSpacedSecondLayerRT: () => THREE.WebGLRenderTarget | null
  getSpacedNearClassRT: () => THREE.WebGLRenderTarget | null
  getPenetrationRT: () => THREE.WebGLRenderTarget | null
  syncPenetrationRT: () => THREE.WebGLRenderTarget; ensureSpacedStateRT: () => THREE.WebGLRenderTarget | null
  syncCloneMatrices: (obj: THREE.Object3D | null) => void; computeGunClipPlane: () => void
  getGunClipPlane: () => THREE.Plane | null; spacedRTFloatCapable: () => boolean
  rcUniforms: ReturnType<typeof createArmorShaderContext>['rcUniforms']
}
export function createHeatmapPasses(deps: PassDeps) {
  const { getRenderer, getCamera, getSelectedShell, equipmentCoeffs, getWorldMetersPerUnit, getPrimaryArmorScene,
    getSpacedArmorScene, getSpacedStateScene, getSpacedSecondRT, getSpacedPrimaryRT, ensureSpacedSecondTargets, getPenetrationRT, syncPenetrationRT, ensureSpacedStateRT, syncCloneMatrices,
    ensureSpacedLayerTargets, getSpacedNearLayerRT, getSpacedSecondLayerRT,
    ensureSpacedNearClassRT, getSpacedNearClassRT,
    computeGunClipPlane, getGunClipPlane, spacedRTFloatCapable, rcUniforms } = deps
function refreshPenetrationResolution() {
  const primaryArmorScene = getPrimaryArmorScene()
            const c = getRenderer().domElement;
            const apply = (obj: THREE.Scene) => obj.traverse(function(node) {
                const mesh = node as THREE.Mesh;
                const mat = mesh.material as THREE.ShaderMaterial | undefined;
                if (mesh.isMesh && mat && mat.uniforms && mat.uniforms.resolution) {
                    mat.uniforms.resolution.value.set(c.width, c.height);
                    if (mat.uniforms.metersPerUnit) {
                        mat.uniforms.metersPerUnit.value = getWorldMetersPerUnit() || 1;
                    }
                }
            });
            if (primaryArmorScene) apply(primaryArmorScene);
        }

function updatePenetrationDistanceUniforms() {
  const primaryArmorScene = getPrimaryArmorScene(), spacedArmorScene = getSpacedArmorScene(), spacedStateScene = getSpacedStateScene()
            const sh = getSelectedShell();
            if (!sh) return;
            const near = sh.penetration || 0;
            const isHE = shellTypeOf(sh) === 'he';
            const { penMul } = equipmentCoeffs();
            const origin = getCamera().position;
            const world = new THREE.Vector3();
            const shotLenForUniforms = (window.__shotCtx && window.__shotCtx.shot)
                ? shotBallisticLength(window.__shotCtx.shot) * (getWorldMetersPerUnit() || 1) : 0;
            const apply = (scene: THREE.Scene | null) => {
                if (!scene) return;
                scene.traverse(function(node) {
                    const mesh = node as THREE.Mesh;
                    const mat = mesh.material as THREE.ShaderMaterial | undefined;
                    if (!mesh.isMesh || !mat || !mat.uniforms || !mat.uniforms.penetration) return;
                    const src = node.userData._src as THREE.Object3D | null | undefined;
                    if (src) {
                        const g = mesh.geometry as THREE.BufferGeometry;
                        if (!g.boundingSphere) g.computeBoundingSphere();
                        src.updateWorldMatrix(true, false);
                        world.copy(g.boundingSphere!.center).applyMatrix4(src.matrixWorld);
                    } else {
                        world.setFromMatrixPosition(node.matrixWorld);
                    }
                    const d = shotLenForUniforms > 0 ? shotLenForUniforms : origin.distanceTo(world);
                    mat.uniforms.penetration.value =
                        rolledPenetration(near, sh.penetration_far, d, isHE) * penMul;
                });
            };
            apply(primaryArmorScene);
            apply(spacedArmorScene);
            apply(spacedStateScene);
        }

const SECOND_DEPTH_VERT = `
  #include <clipping_planes_pars_vertex>
  void main() {
    #include <begin_vertex>
    #include <project_vertex>
    #include <clipping_planes_vertex>
  }
`;
const SECOND_DEPTH_FRAG = `
  uniform sampler2D nearDepth;
  uniform sampler2D primaryDepth;
  uniform sampler2D nearClass;
  uniform float layerClass;
  uniform float classDedupEnabled;
  uniform vec2 resolution;
  #include <clipping_planes_pars_fragment>
  void main() {
    #include <clipping_planes_fragment>
    vec2 uv = gl_FragCoord.xy / resolution;
    // 第二近层 = 去掉最近层（<= near）与主甲之后（>= primary）后的最近表面。
    // 用 LessEqual 保留入射面，避免把履带/模块的背面当成另一层。
    float pd = texture2D(primaryDepth, uv).r;
    float nd = texture2D(nearDepth, uv).r;
    if (gl_FragCoord.z <= nd + 1e-6) discard;
    if (gl_FragCoord.z >= pd - 1e-6) discard;
    // 点击链 collectFilteredHits 对模块按 moduleVariant（track/gun）只计首次命中：
    // 履带背面、另一段履带或同一炮管的后续片元都不是独立层。最近层若无 class
    // （0=装甲板），照常保留；若最近层是模块，则丢弃同种类的候选表面（class 值
    // 写在层选择 pass 的 alpha 里：1=履带，2=炮管）。
    if (classDedupEnabled > 0.5) {
      float nc = texture2D(nearClass, uv).a;
      if (nc > 0.1 && abs(nc - layerClass) < 0.05) discard;
    }
    gl_FragColor = vec4(0.0);
  }
`;
function secondDepthMaterialFor(node: THREE.Mesh): THREE.ShaderMaterial {
  const cached = node.userData._secondDepthMat as THREE.ShaderMaterial | undefined
            if (cached) return cached;
            const orig = node.material as THREE.Material;
            const mat = new THREE.ShaderMaterial({
                vertexShader: SECOND_DEPTH_VERT, fragmentShader: SECOND_DEPTH_FRAG,
                colorWrite: false, depthWrite: true, depthTest: true, depthFunc: THREE.LessEqualDepth,
                // 只取入射面：沿用 DoubleSide 会把闭合模块/履带的背面当成额外一层，
                // 多出一个 gap 反而放大穿透（非保守）。漏掉的背面只会合并 gap，更保守。
                side: THREE.FrontSide,
                clipping: !!(orig.clippingPlanes && orig.clippingPlanes.length),
                clippingPlanes: orig.clippingPlanes ?? null,
                uniforms: { nearDepth: { value: null }, primaryDepth: { value: null }, nearClass: { value: null }, layerClass: { value: 0 }, classDedupEnabled: { value: 0 }, resolution: { value: new THREE.Vector2(1, 1) } },
            });
            node.userData._secondDepthMat = mat;
            return mat;
        }

/**
 * 层选择 pass：用目标层深度做判别，只让该层片元写入它自己的消耗
 * （原材质输出 R=该层总消耗/P，模块 flat 也计入 R；B 只是模块子集标记）。这样主甲着色器能按
 * penetration.js 的逐层顺序重放 HEAT 衰减，而不是只看聚合厚度。
 */
function renderSelectedLayer(scene: THREE.Scene, meshes: THREE.Mesh[], target: THREE.WebGLRenderTarget,
    depthTexture: THREE.Texture, width: number, height: number, dedupeSamePlate = false,
    nearClassTexture: THREE.Texture | null = null): void {
    const renderer = getRenderer();
    const savedTarget = renderer.getRenderTarget();
    const savedAutoClear = renderer.autoClear;
    const depthBuffer = renderer.state.buffers.depth;
    const savedClearColor = renderer.getClearColor(new THREE.Color());
    const savedClearAlpha = renderer.getClearAlpha();
    const touched: THREE.ShaderMaterial[] = [];
    // 保存每个被临时隐藏 mesh 的原可见性：动态装甲状态失效的深度 clone 进场时
    // 就是 visible=false（tagStateClone），清理时不能无条件设回 true。
    const hidden: Array<{ mesh: THREE.Mesh; visible: boolean }> = [];
    for (const mesh of meshes) {
        const material = mesh.material as THREE.Material | THREE.Material[];
        const list = Array.isArray(material) ? material : [material];
        // 深度占位 clone（colorWrite=false、depthWrite=true，renderOrder 3/5）会在
        // 目标层片元之前写深度，把更远的第二层挡在深度测试之外；选择 pass 只保留
        // 有层选择 uniform 的消耗材质，其余 mesh 临时隐藏。
        const selectable = list.some((mat) => !!(mat as THREE.ShaderMaterial | undefined)?.uniforms?.layerSelectEnabled);
        if (!selectable) {
            hidden.push({ mesh, visible: mesh.visible });
            mesh.visible = false;
            continue;
        }
        for (const mat of list) {
            const uniforms = (mat as THREE.ShaderMaterial | undefined)?.uniforms;
            if (!uniforms?.layerSelectEnabled) continue;
            uniforms.layerSelectDepth.value = depthTexture;
            uniforms.layerSelectEnabled.value = 0;
            uniforms.resolution.value.set(width, height);
            // 第二层消耗选择：复用第二近层深度 pass 的模块排除条件，避免与最近层同
            // 种类的重复表面（落在目标层 ±1e-6 窗口内）再次计入 c2。
            if (nearClassTexture) {
                uniforms.layerSelectNearClass.value = nearClassTexture;
                uniforms.layerSelectClassDedup.value = 1;
            }
            touched.push(mat as THREE.ShaderMaterial);
        }
    }
    const savedColorWrite: Array<[THREE.ShaderMaterial, boolean]> = [];
    type BlendState = [THREE.ShaderMaterial, THREE.Blending, THREE.BlendingSrcFactor, THREE.BlendingDstFactor, THREE.BlendingEquation, THREE.BlendingSrcFactor | null, THREE.BlendingDstFactor | null];
    const savedBlend: BlendState[] = [];
    try {
        renderer.autoClear = true;
        renderer.setRenderTarget(target);
        renderer.setClearColor(0x000000, 0);
        depthBuffer.setClear(1);
        renderer.clear(true, true, true);
        if (dedupeSamePlate) {
            // 开式间隙板的正/背面同板去重沿用聚合 pass 的 stencil 位：正面 clone
            // 先写位，背面 clone 的 NotEqual 测试被抑制。选择 pass 的深度判别会
            // discard 近层片元（discard 发生在 stencil 之前），所以必须在选择渲染
            // 前单独跑一次“只写 stencil”的预写；随后清颜色/深度但保留 stencil，
            // 并关闭 autoClear 防止正式渲染前又把 stencil 清掉。
            for (const mat of touched) {
                savedColorWrite.push([mat, mat.colorWrite]);
                mat.colorWrite = false;
            }
            renderer.render(scene, getCamera());
            for (const [mat, colorWrite] of savedColorWrite) mat.colorWrite = colorWrite;
            renderer.clear(true, true, false);
            renderer.autoClear = false;
        }
        // 选择通道的 alpha 承载模块种类（1=履带 2=炮管 0=装甲板）。原材质的
        // AdditiveBlending 会按 SrcAlpha 乘 RGB 并累加 alpha：class=0 的装甲板
        // 会把 R 也乘成 0，重复模块片元又会把 class 相加。选择期间改为
        // RGB 纯加、alpha 直写（replace），渲染后恢复原混合状态。
        for (const mat of touched) {
            savedBlend.push([mat, mat.blending, mat.blendSrc, mat.blendDst, mat.blendEquation, mat.blendSrcAlpha, mat.blendDstAlpha]);
            mat.blending = THREE.CustomBlending;
            mat.blendEquation = THREE.AddEquation;
            mat.blendSrc = THREE.OneFactor;
            mat.blendDst = THREE.OneFactor;
            mat.blendEquationAlpha = THREE.AddEquation;
            mat.blendSrcAlpha = THREE.OneFactor;
            mat.blendDstAlpha = THREE.ZeroFactor;
        }
        for (const mat of touched) mat.uniforms.layerSelectEnabled.value = 1;
        renderer.render(scene, getCamera());
    } finally {
        for (const [mat, blending, blendSrc, blendDst, blendEquation, blendSrcAlpha, blendDstAlpha] of savedBlend) {
            mat.blending = blending;
            mat.blendSrc = blendSrc;
            mat.blendDst = blendDst;
            mat.blendEquation = blendEquation;
            mat.blendSrcAlpha = blendSrcAlpha;
            mat.blendDstAlpha = blendDstAlpha;
        }
        for (const [mat, colorWrite] of savedColorWrite) mat.colorWrite = colorWrite;
        for (const { mesh, visible } of hidden) mesh.visible = visible;
        for (const mat of touched) {
            mat.uniforms.layerSelectEnabled.value = 0;
            mat.uniforms.layerSelectDepth.value = null;
            mat.uniforms.layerSelectNearClass.value = null;
            mat.uniforms.layerSelectClassDedup.value = 0;
        }
        depthBuffer.setClear(1);
        renderer.setClearColor(savedClearColor, savedClearAlpha);
        renderer.autoClear = savedAutoClear;
        renderer.setRenderTarget(savedTarget);
    }
}

function renderSpacedSecondPass(): { second: boolean; layers: boolean } {
  const scene = getSpacedArmorScene(), sh = getSelectedShell()
            if (!scene || !sh || shellTypeOf(sh) !== 'heat') return { second: false, layers: false };
            if (!ensureSpacedSecondTargets()) return { second: false, layers: false };
            const rt = getSpacedSecondRT(), primaryRT = getSpacedPrimaryRT(), nearRT = getPenetrationRT();
            if (!rt || !primaryRT || !nearRT || !rt.depthTexture || !primaryRT.depthTexture || !nearRT.depthTexture) return { second: false, layers: false };
            const renderer = getRenderer();
            const savedTarget = renderer.getRenderTarget();
            const savedAutoClear = renderer.autoClear;
            const depthBuffer = renderer.state.buffers.depth;
            const savedClearColor = renderer.getClearColor(new THREE.Color());
            const savedClearAlpha = renderer.getClearAlpha();
            const meshes: THREE.Mesh[] = [];
            scene.traverse((node) => { const mesh = node as THREE.Mesh; if (mesh.isMesh) meshes.push(mesh); });
            const primary: THREE.Mesh[] = [];
            const layers: THREE.Mesh[] = [];
            for (const mesh of meshes) (mesh.userData._primaryOmit ? primary : layers).push(mesh);
            const layerVis = layers.map(mesh => ({ mesh, visible: mesh.visible }));
            const primaryVis = primary.map(mesh => ({ mesh, visible: mesh.visible }));
            const swapped: Array<{ mesh: THREE.Mesh; material: THREE.Material | THREE.Material[] }> = [];
            try {
                // 1) 主甲自身深度：只写 primary omit，作为第二层的上界。
                for (const { mesh } of layerVis) mesh.visible = false;
                renderer.autoClear = true;
                renderer.setRenderTarget(primaryRT);
                renderer.setClearColor(0x000000, 0);
                depthBuffer.setClear(1);
                renderer.clear(true, true, true);
                renderer.render(scene, getCamera());
                for (const { mesh, visible } of layerVis) mesh.visible = visible;
                // 2) 最近层选择必须先于第二近层 pass：选择通道的 alpha 承载模块
                //    种类（1=履带 2=炮管），第二近层 pass 用它丢弃同种类的重复表面。
                for (const { mesh } of primaryVis) mesh.visible = false;
                // 必须先创建（首次 HEAT 渲染时两张 RT 还是 null），再取目标做选择 pass。
                const layersValid = ensureSpacedLayerTargets();
                const layerNear = layersValid ? getSpacedNearLayerRT() : null;
                const layerSecond = layersValid ? getSpacedSecondLayerRT() : null;
                // 模块种类通道：半浮点路径直接复用 near 层 RT 的 alpha；8 位回退
                // 单独建一张 UnsignedByte RT（class/4 不需要浮点），保证第二近层
                // 仍按 moduleVariant 去重。
                let classTexture: THREE.Texture | null = null;
                if (layerNear) {
                    renderSelectedLayer(scene, layers, layerNear, nearRT.depthTexture, rt.width, rt.height);
                    classTexture = layerNear.texture;
                } else if (ensureSpacedNearClassRT()) {
                    const classRT = getSpacedNearClassRT();
                    if (classRT) {
                        renderSelectedLayer(scene, layers, classRT, nearRT.depthTexture, rt.width, rt.height);
                        classTexture = classRT.texture;
                    }
                }
                // 3) 第二近层：去掉最近层后取剩余最近表面（LessEqual）；点击链的
                //    moduleVariant 去重要求跳过与最近层同种类的模块表面。
                for (const mesh of layers) {
                    const material = mesh.material as THREE.Material | THREE.Material[];
                    if (!material) continue;
                    const list = Array.isArray(material) ? material : [material];
                    if (!list.every(mat => mat && mat.depthWrite)) continue;
                    const secondMat = secondDepthMaterialFor(mesh);
                    secondMat.uniforms.nearDepth.value = nearRT.depthTexture;
                    secondMat.uniforms.primaryDepth.value = primaryRT.depthTexture;
                    secondMat.uniforms.nearClass.value = classTexture;
                    secondMat.uniforms.classDedupEnabled.value = classTexture ? 1 : 0;
                    secondMat.uniforms.layerClass.value = (Number(mesh.userData._layerClass) || 0) / 4;
                    secondMat.uniforms.resolution.value.set(rt.width, rt.height);
                    swapped.push({ mesh, material });
                    mesh.material = secondMat;
                }
                renderer.autoClear = true;
                renderer.setRenderTarget(rt);
                renderer.setClearColor(0x000000, 0);
                depthBuffer.setClear(1);
                renderer.clear(true, true, true);
                renderer.render(scene, getCamera());
                // 恢复原材质后再做层选择（选择 pass 必须用原材质输出消耗值）。
                for (const { mesh, material } of swapped) mesh.material = material;
                swapped.length = 0;
                if (layerSecond) {
                    renderSelectedLayer(scene, layers, layerSecond, rt.depthTexture, rt.width, rt.height, true, classTexture);
                }
                return { second: true, layers: layersValid };
            } finally {
                for (const { mesh, material } of swapped) mesh.material = material;
                for (const { mesh, visible } of primaryVis) mesh.visible = visible;
                for (const { mesh, visible } of layerVis) mesh.visible = visible;
                depthBuffer.setClear(1);
                renderer.setClearColor(savedClearColor, savedClearAlpha);
                renderer.autoClear = savedAutoClear;
                renderer.setRenderTarget(savedTarget);
            }
        }

function renderSpacedArmorPass() {
  const primaryArmorScene = getPrimaryArmorScene(), spacedArmorScene = getSpacedArmorScene(), spacedStateScene = getSpacedStateScene()
            if (!spacedArmorScene) return;
            const rt = syncPenetrationRT();
            const srt = ensureSpacedStateRT();
            if (!srt) return;
            syncCloneMatrices(spacedArmorScene);
            syncCloneMatrices(spacedStateScene);
            computeGunClipPlane();
            const gunClipPlane = getGunClipPlane();
            if (gunClipPlane) {
                rcUniforms.rcClipPlane.value.set(
                    gunClipPlane.normal.x, gunClipPlane.normal.y, gunClipPlane.normal.z, gunClipPlane.constant);
                rcUniforms.rcClipEnabled.value = true;
            } else {
                rcUniforms.rcClipEnabled.value = false;
            }
            if (spacedStateScene) {
                getRenderer().autoClear = true;
                getRenderer().setRenderTarget(srt);
                getRenderer().setClearColor(0x000000, 0);
                getRenderer().render(spacedStateScene, getCamera());
            }
            const rtIsFloat = spacedRTFloatCapable();
            getRenderer().autoClear = true;
            getRenderer().setRenderTarget(rt);
            getRenderer().setClearColor(0x000000, 0);
            getRenderer().render(spacedArmorScene, getCamera());
            getRenderer().autoClear = false;
            getRenderer().setRenderTarget(null);
            getRenderer().clear(true, true, true);
            // 第二近层深度 + 最近/第二层各自消耗必须在近层 RT 之后单独渲染，供主甲
            // 着色器按 penetration.js 的逐层顺序重放 HEAT 衰减；非 HEAT 时 valid=0。
            const secondPass = renderSpacedSecondPass();
            const secondValid = secondPass.second;
            const layersValid = secondPass.layers;
            const secondRT = getSpacedSecondRT();
            const nearLayerRT = getSpacedNearLayerRT();
            const secondLayerRT = getSpacedSecondLayerRT();
            const inject = (obj: THREE.Object3D) => { obj.traverse(function(node){
                const mesh = node as THREE.Mesh;
                const mat = mesh.material as THREE.ShaderMaterial | undefined;
                if (mesh.isMesh && mat && mat.uniforms && mat.uniforms.spacedArmorBuffer) {
                    mat.uniforms.spacedArmorBuffer.value = rt.texture;
                    if (mat.uniforms.spacedStateBuffer) mat.uniforms.spacedStateBuffer.value = srt.texture;
                    if (mat.uniforms.spacedSatGuard) mat.uniforms.spacedSatGuard.value = rtIsFloat ? 0 : 1;
                    if (mat.uniforms.spacedArmorDepth && rt.depthTexture) mat.uniforms.spacedArmorDepth.value = rt.depthTexture;
                    if (mat.uniforms.spacedSecondDepth && secondRT && secondRT.depthTexture) mat.uniforms.spacedSecondDepth.value = secondRT.depthTexture;
                    if (mat.uniforms.spacedSecondValid) mat.uniforms.spacedSecondValid.value = secondValid ? 1 : 0;
                    if (mat.uniforms.spacedLayersValid) mat.uniforms.spacedLayersValid.value = layersValid;
                    if (mat.uniforms.spacedLayerNear && nearLayerRT) mat.uniforms.spacedLayerNear.value = nearLayerRT.texture;
                    if (mat.uniforms.spacedLayerSecond && secondLayerRT) mat.uniforms.spacedLayerSecond.value = secondLayerRT.texture;
                    if (mat.uniforms.inverseProjectionMatrix) mat.uniforms.inverseProjectionMatrix.value = getCamera().projectionMatrixInverse;
                }
            }); };
            if (primaryArmorScene) inject(primaryArmorScene);
        }
function updateHeatMaskUniforms(on: boolean) {
  const primaryArmorScene = getPrimaryArmorScene()
            if (!primaryArmorScene) return;
            primaryArmorScene.traverse(function(node) {
                const mesh = node as THREE.Mesh;
                const mat = mesh.material as THREE.ShaderMaterial | undefined;
                if (mesh.isMesh && mat && mat.uniforms && mat.uniforms.heatmapMask) {
                    mat.uniforms.heatmapMask.value = on;
                }
            });
        }

  return { updateHeatMaskUniforms, refreshPenetrationResolution, updatePenetrationDistanceUniforms, renderSpacedArmorPass }
}
