import type { LoadReportState } from './dataLoader.js'
import * as THREE from 'three'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { armorObserver } from '../../testing/scenarios/armorObserver.js'
import { neutralizeDefaultMetalness, dropDuplicateGunMasks } from '../glbRig.js'
import { assetProvider } from '../agentData.js'
import {
    useFaceNormals,
    tagArmorPlates as tagArmorPlateNodes, tagModuleMeshes as tagModuleNodes,
    retagSpacedSections as retagSpacedPlates,
} from './armorPlateModel.js'
import { replaceArmorMaterial } from './armorMeshState.js'
import { disposeHitMarker } from './overlayStroke.js'
import { applyMaterialTextureAnisotropy } from '../sceneryMaterials.js'
import { disposeObject3D } from '../materialDispose.js'

import type { TankArmorConfig } from './armorPlateModel.js'
import type { TankData } from './viewerContracts.js'

export interface ModelProgress {
    reset(): void
    expect(key: string): void
    update(key: string, loaded: number, total: number): void
    complete(key: string): void
    snapshot(): { done: number; total: number }
}

export interface LoadGeneration {
    get(): number
    bump(): number
}

export interface ModelLifecycleDeps {
    rig: {
        collectConfigNodes(model: THREE.Object3D): void
        alignArmorModules(): void
        invalidatePrefixCache(): void
        reset(): void
    }
    isDestroyed: () => boolean
    isContextLost: () => boolean
    loadGen: LoadGeneration
    modelProgress: ModelProgress
    reportLoad: (state: LoadReportState) => void
    errorMessage: (error: unknown) => string
    L_loading: string
    loadFailed: (phase: string, msg: string) => string
    getTankData: () => TankData
    getCurrentConfigIdx: () => number
    getScene: () => THREE.Scene
    getControls: () => { target: THREE.Vector3; update(): void } | null
    getFxScene: () => THREE.Scene
    getQP: () => URLSearchParams
    getPlateThickness: (section: string, plateId: string) => number | null
    getCurrentConfig: () => TankArmorConfig | null
    applyConfig: (configIdx: number) => void
    applyArmorStateToModel: () => void
    applyUrlOptionsOnce: () => void
    clearTrajectory: () => void
    clearHeBlast: () => void
    disposePenetrationResources: () => void
    clearHighlight: () => void
    releaseModuleMaterialCaches: () => void
    onClearVisual?: () => void
    textureAnisotropy?: () => number
}

export interface ModelReferences {
    tankModel: THREE.Group | null
    armorModel: THREE.Group | null
}

export interface ModelLifecycleHandle {
    models: ModelReferences
    loadModels(): void
    clearModels(): void
    mountShooterModel(model: THREE.Object3D): void
    cancelModels(): void
    disposeDetachedModel(root: THREE.Object3D | null | undefined, released?: Set<object>): void
    syncTransforms(): void
    applyModelTransforms(model: THREE.Object3D): void
    tagArmorPlates(model: THREE.Object3D): void
    tagModuleMeshes(model: THREE.Object3D): void
    retagSpacedSections(model?: THREE.Object3D | null): void
    refreshConfigArmorThickness(): void
    getModuleMeshes(): THREE.Mesh[]
    setModuleMeshes(list: THREE.Mesh[]): void
    getWorldMetersPerUnit(): number
    getModelMaxDim(): number
    setArmorModelResolver(fn: () => THREE.Object3D | null): void
}

export function createModelLifecycle(deps: ModelLifecycleDeps): ModelLifecycleHandle {
    const {
        rig, isDestroyed, isContextLost, loadGen, modelProgress, reportLoad,
        errorMessage, L_loading, loadFailed, getTankData, getCurrentConfigIdx,
        getScene, getControls, getFxScene, getQP, getPlateThickness, getCurrentConfig,
        applyConfig, applyArmorStateToModel, applyUrlOptionsOnce,
        clearTrajectory, clearHeBlast, disposePenetrationResources, clearHighlight,
        releaseModuleMaterialCaches,
    } = deps

    const models: ModelReferences = { tankModel: null, armorModel: null }
    let moduleMeshes: THREE.Mesh[] = [];
    let worldMetersPerUnit = 1;
    let modelMaxDim = 6;
    let _retagArmorModel: (() => THREE.Object3D | null) | null = null;

    function retagSpacedSections(model?: THREE.Object3D | null): void {
        const root = model || (_retagArmorModel ? _retagArmorModel() : null);
        const tankData = getTankData();
        if (!root || !tankData) return;
        retagSpacedPlates(root, tankData, getCurrentConfig());
    }

    function refreshConfigArmorThickness(): void {
        const gunBarrelThickness = getPlateThickness('gunBarrel', 'gun');
        moduleMeshes.forEach(function(node) {
            if (node.userData.armorSection === 'gunBarrel') {
                node.userData.armorThickness = gunBarrelThickness;
            }
        });
        const armorModel = models.armorModel;
        if (!armorModel) return;
        armorModel.traverse(function(node: THREE.Object3D) {
            if (!(node instanceof THREE.Mesh)) return;
            const section = node.userData.armorSectionOrig;
            if (section !== 'turret' && section !== 'gun') return;
            const plateId = node.userData.armorPlateId;
            if (!plateId) return;
            node.userData.armorThickness = getPlateThickness(section, plateId);
        });
    }

    function tagArmorPlates(model: THREE.Object3D): void {
        tagArmorPlateNodes(model, getPlateThickness);
        retagSpacedSections(model);
    }

    function tagModuleMeshes(model: THREE.Object3D): void {
        moduleMeshes = tagModuleNodes(model, getPlateThickness);
    }

    function applyModelTransforms(model: THREE.Object3D): void {
        model.rotation.x = -Math.PI / 2;
        model.scale.setScalar(1);
        worldMetersPerUnit = 1;
        const box = new THREE.Box3().setFromObject(model);
        const size = box.getSize(new THREE.Vector3());
        modelMaxDim = Math.max(size.x, size.y, size.z);
        model.position.set(0, 0, 0);
    }

    function syncTransforms(): void {
        const tankModel = models.tankModel, armorModel = models.armorModel;
        if (!tankModel || !armorModel) return;
        armorModel.rotation.copy(tankModel.rotation);
        armorModel.scale.copy(tankModel.scale);
        armorModel.position.copy(tankModel.position);
        rig.collectConfigNodes(tankModel);
        rig.alignArmorModules();
    }

    function disposeDetachedModel(root: THREE.Object3D | null | undefined, released?: Set<object>): void {
        if (root) disposeObject3D(root, released);
    }

    let controller: AbortController | undefined
    function cancelModels(): void {
        controller?.abort()
    }

    // Each viewer owns the actual roots it adds. The window handles are
    // only a mirror for the current panel and may have been overwritten.
    const auxiliary = new Set<THREE.Object3D>();
    function mountAuxiliary(object: THREE.Object3D): void {
        getScene().add(object);
        auxiliary.add(object);
    }

    function clearAuxiliary(scene: THREE.Scene): void {
        const keys = ['__shooterModel', '__endMarker', '__dbgGroup'] as const;
        for (const key of keys) {
            const current = window[key];
            if (current?.parent === scene) auxiliary.add(current);
        }
        const released = new Set<object>();
        for (const root of auxiliary) {
            if (root.parent && root.parent !== scene) continue;
            for (const key of keys) if (window[key] === root) window[key] = null;
            root.removeFromParent();
            disposeDetachedModel(root, released);
        }
        auxiliary.clear();
    }

    function clearModels(): void {
        cancelModels()
        const scene = getScene(), fxScene = getFxScene();
        if (window.__DBG__?.scene === scene) delete window.__DBG__;
        deps.onClearVisual?.();
        if (models.tankModel) { scene.remove(models.tankModel); disposeDetachedModel(models.tankModel); models.tankModel = null; }
        if (models.armorModel) { scene.remove(models.armorModel); disposeDetachedModel(models.armorModel); models.armorModel = null; }
        clearAuxiliary(scene);
        rig.invalidatePrefixCache();
        clearTrajectory();
        clearHeBlast();
        disposePenetrationResources();
        disposeHitMarker(fxScene);
        releaseModuleMaterialCaches();
        clearHighlight();
        const staleClickInfo = document.getElementById('click-info');
        if (staleClickInfo) staleClickInfo.style.display = 'none';
        moduleMeshes = [];
        rig.reset();
        if (import.meta.env.MODE === 'windows-testing') armorObserver?.cleared();
    }

    function loadModels(): void {
        if (isDestroyed() || isContextLost()) return;
        const loadingEl = document.getElementById('loading') as HTMLElement | null;
        if (loadingEl) loadingEl.style.display = 'block';
        if (loadingEl) loadingEl.textContent = L_loading;
        window.__LOAD__ = 'start';
        const scene = getScene();
        clearModels();
        const gen = loadGen.bump();
        controller = new AbortController();
        const { signal } = controller;
        let failed = false;
        const current = () => !failed && !signal.aborted && !isDestroyed() && gen === loadGen.get();
        const tankData = getTankData();
        modelProgress.reset();
        modelProgress.expect('armor');
        modelProgress.expect('visual');
        const finish = (key: string) => {
            if (!current()) return;
            modelProgress.complete(key);
            const snap = modelProgress.snapshot();
            if (snap.done === snap.total && !failed) reportLoad({ state: 'ready', progress: 1 });
        };
        const loader = new GLTFLoader();
        const fail = (phase: string) => (error: unknown) => {
            if (!current()) return;
            const msg = errorMessage(error);
            window.__LOAD__ = 'fail:' + phase + ':' + msg;
            console.error('Failed to load ' + phase + ':', error);
            if (loadingEl) loadingEl.textContent = loadFailed(phase, msg);
            failed = true;
            cancelModels();
            reportLoad({ state: 'error', message: loadFailed(phase, msg) });
        };

        const load = (key: 'armor' | 'visual', path: string, assemble: (gltf: GLTF) => void) => {
            const request = assetProvider.bytes(path, { signal }, (loaded, total) => {
                if (current()) modelProgress.update(key, loaded, total);
            }).then(bytes => {
                signal.throwIfAborted();
                const base = new URL('.', new URL(assetProvider.url(path), document.baseURI)).href;
                return loader.parseAsync(bytes.buffer as ArrayBuffer, base);
            }).then(assemble).catch(fail(key === 'armor' ? 'armor model' : 'tank model'));
            // Parsing cannot be interrupted. Its callback still owns disposal of a superseded scene.
            if (import.meta.env.MODE === 'windows-testing') armorObserver?.model(key, gen, signal, request);
        };

        load('armor', tankData.model_url!, function(gltf) {
            if (!current() || isDestroyed()) {
                disposeDetachedModel(gltf?.scene);
                return;
            }
            const armorModel = gltf.scene;
            models.armorModel = armorModel;
            rig.invalidatePrefixCache();
            tagArmorPlates(armorModel);
            useFaceNormals(armorModel);
            armorModel.traverse(function(node: THREE.Object3D) {
                const mesh = node as THREE.Mesh;
                if (mesh.isMesh) {
                    if (mesh.userData.armorSection === 'deco') { mesh.visible = false; return; }
                    replaceArmorMaterial(mesh, new THREE.MeshStandardMaterial({
                        color: 0x444444, metalness: 0.3, roughness: 0.8,
                        transparent: true, opacity: 0, depthWrite: false,
                    }));
                }
            });
            scene.add(armorModel);
            syncTransforms();
            try { applyConfig(getCurrentConfigIdx()); }
            catch (error) { fail("armor configuration")(error); clearModels(); return; }
            applyArmorStateToModel();
            applyUrlOptionsOnce();
            finish('armor');
        });

        load('visual', tankData.visual_model_url, function(gltf) {
            if (!current() || isDestroyed()) {
                disposeDetachedModel(gltf?.scene);
                return;
            }
            const tankModel = gltf.scene;
            models.tankModel = tankModel;
            if (deps.textureAnisotropy) applyMaterialTextureAnisotropy(tankModel, deps.textureAnisotropy());
            applyModelTransforms(tankModel);
            tagModuleMeshes(tankModel);
            tankModel.traverse(function(node: THREE.Object3D) {
                const mesh = node as THREE.Mesh;
                if (mesh.isMesh) {
                    mesh.castShadow = true;
                    mesh.receiveShadow = true;
                }
            });
            neutralizeDefaultMetalness(tankModel);
            dropDuplicateGunMasks(tankModel);
            scene.add(tankModel);
            if (getQP().get('debug') === '1') {
                const dbg = new THREE.Group();
                dbg.add(new THREE.AxesHelper(0.8));
                const mk = (color: number) => new THREE.Mesh(
                    new THREE.SphereGeometry(0.09, 12, 10),
                    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95, depthTest: false }));
                let sum = new THREE.Vector3(); let cnt = 0;
                tankModel.updateWorldMatrix(true, true);
                tankModel.traverse(function(node: THREE.Object3D) {
                    if (!(node instanceof THREE.Mesh) || !node.geometry || !node.geometry.attributes.position) return;
                    const pos = node.geometry.attributes.position;
                    for (let i = 0; i < pos.count; i++) {
                        sum.add(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(node.matrixWorld));
                        cnt++;
                    }
                });
                const vC = cnt > 0 ? sum.divideScalar(cnt)
                    : new THREE.Box3().setFromObject(tankModel).getCenter(new THREE.Vector3());
                const vM = mk(0x00ffff); vM.position.copy(vC); vM.renderOrder = 997; dbg.add(vM);
                const armorModel = models.armorModel;
                if (armorModel) {
                    const aC = new THREE.Box3().setFromObject(armorModel).getCenter(new THREE.Vector3());
                    const aM = mk(0x2b7bff); aM.position.copy(aC); aM.renderOrder = 997; dbg.add(aM);
                }
                mountAuxiliary(dbg);
                window.__dbgGroup = dbg;
            }
            if (loadingEl) loadingEl.style.display = 'none';
            window.__LOAD__ = 'ok:' + tankData.tank_id;
            const controls = getControls();
            if (controls) {
                controls.target.set(0, 0, 0);
                controls.update();
            }
            syncTransforms();
            try { applyConfig(getCurrentConfigIdx()); }
            catch (error) { fail("visual configuration")(error); clearModels(); return; }
            applyUrlOptionsOnce();
            window.__DBG__ = { scene, tankModel, armorModel: models.armorModel, tankData, THREE, controls };
            finish('visual');
        });
    }

    return {
        models,
        loadModels,
        clearModels,
        mountShooterModel: mountAuxiliary,
        cancelModels,
        disposeDetachedModel,
        syncTransforms,
        applyModelTransforms,
        tagArmorPlates,
        tagModuleMeshes,
        retagSpacedSections,
        refreshConfigArmorThickness,
        getModuleMeshes: () => moduleMeshes,
        setModuleMeshes: (list: THREE.Mesh[]) => { moduleMeshes = list; },
        getWorldMetersPerUnit: () => worldMetersPerUnit,
        getModelMaxDim: () => modelMaxDim,
        setArmorModelResolver: (fn: () => THREE.Object3D | null) => { _retagArmorModel = fn; },
    };
}
