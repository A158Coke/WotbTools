import * as THREE from 'three'
import { shellTypeOf, rolledPenetration } from './armorPlateModel.js'
import { shotBallisticLength } from '../agentData.js'
import type { HeatmapDeps } from './heatmap.js'
import type { createArmorShaderContext } from './armorShaders.js'
import type { createSpacedSecondTargets } from './spacedSecondTargets.js'

type PassDeps = Pick<HeatmapDeps, 'getRenderer' | 'getCamera' | 'getSelectedShell' | 'equipmentCoeffs' | 'getWorldMetersPerUnit'> & {
  getPrimaryArmorScene: () => THREE.Scene | null; getSpacedArmorScene: () => THREE.Scene | null; getSpacedStateScene: () => THREE.Scene | null
  ensureSpacedSecondTargets: ReturnType<typeof createSpacedSecondTargets>['ensure']
  syncPenetrationRT: () => THREE.WebGLRenderTarget; ensureSpacedStateRT: () => THREE.WebGLRenderTarget | null
  syncCloneMatrices: (obj: THREE.Object3D | null) => void; computeGunClipPlane: () => void
  getGunClipPlane: () => THREE.Plane | null; spacedRTFloatCapable: () => boolean
  rcUniforms: ReturnType<typeof createArmorShaderContext>['rcUniforms']
}
export function createHeatmapPasses(deps: PassDeps) {
  const { getRenderer, getCamera, getSelectedShell, equipmentCoeffs, getWorldMetersPerUnit, getPrimaryArmorScene,
    getSpacedArmorScene, getSpacedStateScene, ensureSpacedSecondTargets, syncPenetrationRT, ensureSpacedStateRT, syncCloneMatrices,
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

function renderSpacedSecondPass() {
    const scene = getSpacedArmorScene();
    const targets = scene && ensureSpacedSecondTargets();
    if (!scene || !targets) return null;

    const renderer = getRenderer();
    const camera = getCamera();
    const savedTarget = renderer.getRenderTarget();
    const savedAutoClear = renderer.autoClear;
    const savedClearColor = renderer.getClearColor(new THREE.Color());
    const savedClearAlpha = renderer.getClearAlpha();
    const visibleMeshes: THREE.Mesh[] = [];
    scene.traverseVisible((node) => {
        const mesh = node as THREE.Mesh;
        if (mesh.isMesh) visibleMeshes.push(mesh);
    });
    const selectedMaterials = new Set<THREE.ShaderMaterial>();
    const { near, second, primary } = targets;

    try {
        renderer.autoClear = true;
        renderer.setClearColor(0x000000, 0);
        renderer.setRenderTarget(primary);
        for (const mesh of visibleMeshes) mesh.visible = !!mesh.userData._primaryOmit;
        renderer.render(scene, camera);

        for (const mesh of visibleMeshes) {
            const mat = mesh.material as THREE.ShaderMaterial;
            mesh.visible = !!mat.uniforms?.layerSelectMode;
            if (mesh.visible) selectedMaterials.add(mat);
        }
        const savedMaterials = [...selectedMaterials].map(mat => ({
            mat, blending: mat.blending, colorWrite: mat.colorWrite, depthWrite: mat.depthWrite,
            depthFunc: mat.depthFunc, blendEquation: mat.blendEquation, blendEquationAlpha: mat.blendEquationAlpha,
            blendSrc: mat.blendSrc, blendDst: mat.blendDst,
            blendSrcAlpha: mat.blendSrcAlpha, blendDstAlpha: mat.blendDstAlpha,
        }));
        try {
            const needsStencil = savedMaterials.some(({ mat }) => mat.stencilZPass === THREE.ReplaceStencilOp);
            renderer.autoClear = false;
            for (const target of [near, second]) {
                renderer.setRenderTarget(target);
                renderer.clear(true, true, true);
                for (const { mat, depthFunc } of savedMaterials) {
                    mat.uniforms.layerSelectMode.value = 1;
                    mat.uniforms.layerPrimaryDepth.value = primary.depthTexture;
                    mat.uniforms.resolution.value.set(target.width, target.height);
                    mat.blending = THREE.NoBlending;
                    mat.depthFunc = depthFunc;
                    mat.depthWrite = false;
                    mat.colorWrite = false;
                }
                // 正面在任一层深度范围外也要写同板 stencil 位，但主甲之后的正面不得遮住背面。
                if (needsStencil) renderer.render(scene, camera);
                const isSecond = target === second;
                for (const { mat } of savedMaterials) {
                    mat.uniforms.layerSelectMode.value = isSecond ? 2 : 1;
                    mat.uniforms.layerNearDepth.value = isSecond ? near.depthTexture : null;
                    mat.uniforms.layerNearColor.value = isSecond ? near.texture : null;
                    mat.depthWrite = true;
                }
                renderer.render(scene, camera);
                // 只累计落在已选深度的片元，保留同板正背面 stencil。RGB 纯加，A 保留最大模块编码。
                for (const { mat } of savedMaterials) {
                    mat.depthFunc = THREE.EqualDepth;
                    mat.depthWrite = false;
                    mat.colorWrite = true;
                    mat.blending = THREE.CustomBlending;
                    mat.blendEquation = THREE.AddEquation;
                    mat.blendSrc = THREE.OneFactor;
                    mat.blendDst = THREE.OneFactor;
                    mat.blendEquationAlpha = THREE.MaxEquation;
                    mat.blendSrcAlpha = THREE.OneFactor;
                    mat.blendDstAlpha = THREE.OneFactor;
                }
                renderer.render(scene, camera);
            }
        } finally {
            for (const { mat, ...state } of savedMaterials) {
                Object.assign(mat, state);
                mat.uniforms.layerSelectMode.value = 0;
                mat.uniforms.layerPrimaryDepth.value = null;
                mat.uniforms.layerNearDepth.value = null;
                mat.uniforms.layerNearColor.value = null;
            }
        }
    } finally {
        for (const mesh of visibleMeshes) mesh.visible = true;
        renderer.setClearColor(savedClearColor, savedClearAlpha);
        renderer.autoClear = savedAutoClear;
        renderer.setRenderTarget(savedTarget);
    }
    return targets;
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
            const heatLayers = renderSpacedSecondPass();
            const inject = (obj: THREE.Object3D) => { obj.traverse(function(node){
                const mesh = node as THREE.Mesh;
                const mat = mesh.material as THREE.ShaderMaterial | undefined;
                if (mesh.isMesh && mat && mat.uniforms && mat.uniforms.spacedArmorBuffer) {
                    mat.uniforms.spacedArmorBuffer.value = rt.texture;
                    if (mat.uniforms.spacedStateBuffer) mat.uniforms.spacedStateBuffer.value = srt.texture;
                    if (mat.uniforms.spacedSatGuard) mat.uniforms.spacedSatGuard.value = rtIsFloat ? 0 : 1;
                    if (mat.uniforms.spacedArmorDepth && rt.depthTexture) mat.uniforms.spacedArmorDepth.value = rt.depthTexture;
                    if (mat.uniforms.spacedSecondDepth && heatLayers) mat.uniforms.spacedSecondDepth.value = heatLayers.second.depthTexture;
                    if (mat.uniforms.spacedSecondValid) mat.uniforms.spacedSecondValid.value = !!heatLayers;
                    if (mat.uniforms.spacedLayersValid) mat.uniforms.spacedLayersValid.value = !!heatLayers && rtIsFloat;
                    if (mat.uniforms.spacedLayerNear && heatLayers) mat.uniforms.spacedLayerNear.value = heatLayers.near.texture;
                    if (mat.uniforms.spacedLayerSecond && heatLayers) mat.uniforms.spacedLayerSecond.value = heatLayers.second.texture;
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
