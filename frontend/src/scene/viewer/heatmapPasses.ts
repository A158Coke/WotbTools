import * as THREE from 'three'
import { shellTypeOf, rolledPenetration } from './armorPlateModel.js'
import { shotBallisticLength } from '../agentData.js'
import type { HeatmapDeps } from './heatmap.js'
import type { createArmorShaderContext } from './armorShaders.js'
import type { createSpacedSecondTargets } from './spacedSecondTargets.js'

type PassDeps = Pick<HeatmapDeps, 'getRenderer' | 'getCamera' | 'getSelectedShell' | 'equipmentCoeffs' | 'getWorldMetersPerUnit' | 'getPenetrationMode'> & {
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

function renderHeatSpacedArmor(aggregate: THREE.WebGLRenderTarget) {
    const scene = getSpacedArmorScene();
    const targets = scene && ensureSpacedSecondTargets();
    if (!scene || !targets) return null;

    const renderer = getRenderer();
    const camera = getCamera();
    const visibleMeshes: THREE.Mesh[] = [];
    scene.traverseVisible((node) => {
        const mesh = node as THREE.Mesh;
        if (mesh.isMesh) visibleMeshes.push(mesh);
    });
    const plateMeshes = new Set<THREE.Mesh>();
    const moduleKinds = new Map<THREE.Mesh, number>();
    const selectedMaterials = new Set<THREE.ShaderMaterial>();
    for (const mesh of visibleMeshes) {
        const mat = mesh.material as THREE.ShaderMaterial;
        if (!mat.uniforms?.layerSelectMode) continue;
        selectedMaterials.add(mat);
        const kind = mat.uniforms.layerSelectClass.value as number;
        if (kind > 0) moduleKinds.set(mesh, kind);
        else plateMeshes.add(mesh);
    }
    if (moduleKinds.size) ensureSpacedSecondTargets(true);
    const { near, second, primary } = targets;
    const moduleHits = moduleKinds.size ? targets.moduleHits : null;

    const savedTarget = renderer.getRenderTarget();
    const savedAutoClear = renderer.autoClear;
    const savedClearColor = renderer.getClearColor(new THREE.Color());
    const savedClearAlpha = renderer.getClearAlpha();
    const savedMaterials = [...selectedMaterials].map(mat => ({
        mat, blending: mat.blending, colorWrite: mat.colorWrite, depthWrite: mat.depthWrite, depthFunc: mat.depthFunc,
    }));

    try {
        renderer.autoClear = true;
        renderer.setClearColor(0x000000, 0);
        renderer.setRenderTarget(primary);
        for (const mesh of visibleMeshes) mesh.visible = !!mesh.userData._primaryOmit;
        renderer.render(scene, camera);

        if (moduleHits) {
            // 每种模块使用独立的深度缓冲。LessDepth 只保留最近命中，等深时保留先绘制的命中。
            for (const mesh of moduleKinds.keys()) {
                const mat = mesh.material as THREE.ShaderMaterial;
                mat.uniforms.layerSelectMode.value = 1;
                mat.uniforms.layerPrimaryDepth.value = primary.depthTexture;
                mat.uniforms.resolution.value.set(primary.width, primary.height);
                mat.blending = THREE.NoBlending;
                mat.depthWrite = true;
                mat.depthFunc = THREE.LessDepth;
            }
            for (const [index, target] of moduleHits.targets.entries()) {
                for (const mesh of visibleMeshes) mesh.visible = moduleKinds.get(mesh) === (index + 1) / 4;
                renderer.setRenderTarget(target);
                renderer.render(scene, camera);
            }
        }

        // 保留 RT0 的物理接触点深度。模块的颜色只由上述首个命中写入。
        for (const mesh of visibleMeshes) mesh.visible = !moduleKinds.has(mesh);
        renderer.setRenderTarget(aggregate);
        renderer.render(scene, camera);
        renderer.autoClear = false;
        moduleHits?.draw(renderer, camera, 'aggregate');

        for (const mesh of visibleMeshes) mesh.visible = plateMeshes.has(mesh);
        const plateMaterials = savedMaterials.filter(({ mat }) => mat.uniforms.layerSelectClass.value === 0);
        const needsStencil = plateMaterials.some(({ mat }) => mat.stencilZPass === THREE.ReplaceStencilOp);
        for (const target of [near, second]) {
            renderer.setRenderTarget(target);
            renderer.clear(true, true, true);
            const previousDepth = target === second ? near.depthTexture : null;
            for (const { mat, depthFunc } of plateMaterials) {
                mat.uniforms.layerSelectMode.value = 1;
                mat.uniforms.layerPrimaryDepth.value = primary.depthTexture;
                mat.uniforms.resolution.value.set(target.width, target.height);
                mat.depthFunc = depthFunc;
                mat.depthWrite = false;
                mat.colorWrite = false;
            }
            // 正面在任一层深度范围外也要写同板 stencil 位，但主甲之后的正面不得遮住背面。
            if (needsStencil) renderer.render(scene, camera);
            for (const { mat } of plateMaterials) {
                mat.uniforms.layerSelectMode.value = previousDepth ? 2 : 1;
                mat.uniforms.layerNearDepth.value = previousDepth;
                mat.depthWrite = true;
            }
            renderer.render(scene, camera);
            moduleHits?.draw(renderer, camera, 'depth', previousDepth);
            for (const { mat } of plateMaterials) {
                mat.depthFunc = THREE.EqualDepth;
                mat.depthWrite = false;
                mat.colorWrite = true;
                mat.blending = THREE.AdditiveBlending;
            }
            renderer.render(scene, camera);
            moduleHits?.draw(renderer, camera, 'color', previousDepth);
        }
    } finally {
        for (const { mat, ...state } of savedMaterials) {
            Object.assign(mat, state);
            mat.uniforms.layerSelectMode.value = 0;
            mat.uniforms.layerPrimaryDepth.value = null;
            mat.uniforms.layerNearDepth.value = null;
        }
        for (const mesh of visibleMeshes) mesh.visible = true;
        renderer.setClearColor(savedClearColor, savedClearAlpha);
        renderer.autoClear = savedAutoClear;
        renderer.setRenderTarget(savedTarget);
    }
    return targets;
}

  // Offscreen armor buffers require transparent black. Keep that state local
  // so neither the shell order nor a previous RT controls the canvas color.
  const stageColor = new THREE.Color()
  function prepareHeatmapFrame(predicting: boolean) {
    const renderer = getRenderer()
    renderer.getClearColor(stageColor)
    const alpha = renderer.getClearAlpha()
    try {
      if (!predicting) {
        updatePenetrationDistanceUniforms()
        renderSpacedArmorPass()
      }
      renderer.autoClear = false
      renderer.setRenderTarget(null)
      if (deps.getPenetrationMode()) renderer.setClearColor(0x000000, 1)
      else renderer.setClearColor(stageColor, alpha)
      renderer.clear(true, true, true)
    } finally {
      renderer.setClearColor(stageColor, alpha)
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
            const heatLayers = renderHeatSpacedArmor(rt);
            if (!heatLayers) {
                getRenderer().autoClear = true;
                getRenderer().setRenderTarget(rt);
                getRenderer().setClearColor(0x000000, 0);
                getRenderer().render(spacedArmorScene, getCamera());
            }
            getRenderer().autoClear = false;
            getRenderer().setRenderTarget(null);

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

  return { prepareHeatmapFrame, updateHeatMaskUniforms, refreshPenetrationResolution, updatePenetrationDistanceUniforms, renderSpacedArmorPass }
}
