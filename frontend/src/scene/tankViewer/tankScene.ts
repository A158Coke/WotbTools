import * as THREE from 'three'
import { attachmentParticleSort } from './attachmentParticleSort.js'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { createTurretRig } from '../viewer/turretRig.js'
import { createModelLifecycle } from '../viewer/modelLifecycle.js'
import { createHeatmapPipeline } from '../viewer/heatmap.js'
import { createTrajectoryCard } from '../viewer/trajectoryCard.js'
import { createDebugUi } from '../viewer/debugUi.js'
import { createEquipmentState } from '../viewer/equipmentState.js'
import { createCollisionView } from '../viewer/collisionView.js'
import { createJudgment } from '../viewer/judgment.js'
import { createDiagnosticProbe } from '../viewer/diagnosticProbe.js'
import { createAimInput } from '../viewer/aimInput.js'
import { createDataLoader } from '../viewer/dataLoader.js'
import type { Host } from '../tankViewer.js'
import { garageExposure } from './garageLighting.js'
import type { GarageLightRig } from './garageLighting.js'
import { createStageEnvironment, DEFAULT_STAGE_LIGHT, loadStageLighting, stageGarageScene } from './stageLighting.js'
import { alignTankShadowFloor, configureTankSunShadow, createTankShadowFloor } from './tankShadows.js'
import type { StageLighting } from './stageLighting.js'
import { assetProvider } from '../assetProvider.js'
import { bind } from '../hostBind.ts'
import { byId } from './domById.ts'
import { createAppearanceScene } from './appearanceScene.js'
import { ARMOR_GARAGE_ENABLED, cosmeticPath } from './appearance.js'
import { createGarageCamera } from './garageCamera.js'

function initScene(S: Host) {
            S.scene = new THREE.Scene();
            S.scene.background = null;
            S.fxScene = new THREE.Scene();

            const view = byId('canvas-container');
            S.camera = new THREE.PerspectiveCamera(S.ARMOR_BASE_FOV, view.clientWidth / view.clientHeight, 0.1, 1000);
            S.camera.position.set(0, 0, -S.ARMOR_REF_DIST);

            S.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
            S.renderer.setTransparentSort(attachmentParticleSort(S.camera));
            S.renderer.setSize(view.clientWidth, view.clientHeight);
            S.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
            S.renderer.localClippingEnabled = true;
            S.renderer.shadowMap.type = THREE.PCFShadowMap;
            S.renderer.shadowMap.enabled = true;
            view.appendChild(S.renderer.domElement);
            try {
                const gl = S.renderer.getContext();
                const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
                S.gpuLabel = String((debugInfo ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) || '');
            } catch (_) { S.gpuLabel = ''; }
            const canvas = S.renderer.domElement;
            canvas.addEventListener('webglcontextlost', S.reportContextLost);
            canvas.addEventListener('webglcontextrestored', S.reportContextRestored);
            S.cleanups.push(() => {
                canvas.removeEventListener('webglcontextlost', S.reportContextLost);
                canvas.removeEventListener('webglcontextrestored', S.reportContextRestored);
            });
            try { if (S.renderer.getContext().isContextLost()) S.reportContextLost(); } catch (_) {}
            // The client has no filmic curve: linear HDR -> sRGB, with exposure
            // normalized per scene (see garageExposure / mapLighting).
            S.renderer.toneMapping = THREE.LinearToneMapping;
            S.renderer.toneMappingExposure = 1.0;

            S.controls = new OrbitControls(S.camera, S.renderer.domElement);
            S.controls.enableDamping = true;
            S.controls.dampingFactor = 0.05;
            S.controls.rotateSpeed = 0.35;
            S.controls.minDistance = 3;
            S.controls.maxDistance = 500;
            S.garageCamera = createGarageCamera(S.camera, S.controls, S.renderer.domElement);
            S.cleanups.push(S.garageCamera.dispose);
            S.controls.mouseButtons = {
                LEFT: THREE.MOUSE.ROTATE,
                MIDDLE: THREE.MOUSE.DOLLY,
                RIGHT: null,
            };


            const readThemeColor = (name: string, fallback: string) => {
                const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
                if (!raw) return new THREE.Color(fallback);
                try { return new THREE.Color(raw); } catch { return new THREE.Color(fallback); }
            };
            const hemi = new THREE.HemisphereLight(0xffffff, 0xffffff, 2.2);
            S.scene.add(hemi);
            const syncThemeColors = () => {
                hemi.groundColor.copy(readThemeColor('--color-surface-2', '#2f2311'));
                // Emitters blend against the stage color. A transparent buffer puts
                // the CSS surface outside that blend and reveals the dark quad's alpha.
                S.renderer.setClearColor(readThemeColor('--color-canvas', '#0b0f11'), 1);
            };
            syncThemeColors();
            const themeObserver = new MutationObserver(syncThemeColors);
            themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
            S.cleanups.push(() => themeObserver.disconnect());
            const ambient = new THREE.AmbientLight(0xffffff, 0.9);
            S.scene.add(ambient);
            const spot1 = new THREE.SpotLight(0xfff5e1, 500, 60, 0.55, 0.6);
            spot1.position.set(10, 15, 8);
            spot1.shadow.mapSize.set(2048, 2048);
            spot1.shadow.bias = -0.0001;
            spot1.shadow.normalBias = 0.015;
            S.scene.add(spot1, spot1.target);
            const spot2 = new THREE.SpotLight(0x88aaff, 260, 50, 0.45, 0.5);
            spot2.position.set(-10, 12, -6);
            S.scene.add(spot2);

            let groundFactor = DEFAULT_STAGE_LIGHT.environmentGroundFactor;
            let studioMap = createStageEnvironment(S.renderer, groundFactor);
            let garageFallbackMap: THREE.WebGLRenderTarget | undefined;
            S.cleanups.push(() => {
                studioMap.dispose();
                garageFallbackMap?.dispose();
            });

            // Keep the default garage's directional light on the open stage.
            const defaultStage = new THREE.Group();
            defaultStage.name = 'Default garage light';
            const defaultSun = new THREE.DirectionalLight(
                new THREE.Color().setRGB(...DEFAULT_STAGE_LIGHT.color),
                DEFAULT_STAGE_LIGHT.intensity,
            );
            defaultSun.position.fromArray(DEFAULT_STAGE_LIGHT.direction).normalize()
                .multiplyScalar(-2 * DEFAULT_STAGE_LIGHT.shadowRange);
            configureTankSunShadow(defaultSun, DEFAULT_STAGE_LIGHT.shadowRange);
            defaultStage.add(defaultSun, defaultSun.target);
            S.scene.add(defaultStage);
            const shadowFloor = createTankShadowFloor(DEFAULT_STAGE_LIGHT.shadowRange);
            S.scene.add(shadowFloor);
            let shadowTank: THREE.Object3D | null = null;
            S.cleanups.push(() => {
                shadowFloor.removeFromParent();
                shadowFloor.geometry.dispose();
                shadowFloor.material.dispose();
                defaultSun.shadow.dispose();
            });
            let garageActive = false;
            let stage: StageLighting | null = null;
            let disposed = false;

            S.setGarageLighting = (active: boolean, lighting?: GarageLightRig) => {
                garageActive = active;
                const authored = active ? lighting : undefined;
                const authoredStage = !active ? stage : undefined;
                const useDefaultStage = !active && !authoredStage;
                // The authored exposure renormalizes the client sun intensity to
                // the same baseline as the replay scene.
                S.renderer.toneMappingExposure = authored?.exposure
                    ?? authoredStage?.rig.exposure
                    ?? garageExposure(DEFAULT_STAGE_LIGHT.intensity);
                const environmentRig = authored ?? authoredStage?.rig;
                if (active && !environmentRig?.environment) garageFallbackMap ??= createStageEnvironment(S.renderer, 1);
                S.scene.environment = environmentRig?.environment ?? (active ? garageFallbackMap!.texture : studioMap.texture);
                if (environmentRig?.environment) {
                    S.scene.environmentIntensity = environmentRig.environmentIntensity;
                    S.scene.environmentRotation.copy(environmentRig.environmentRotation);
                } else {
                    S.scene.environmentIntensity = active
                        ? 1 / S.renderer.toneMappingExposure
                        : authoredStage?.rig.environmentIntensity ?? DEFAULT_STAGE_LIGHT.environmentIntensity;
                    S.scene.environmentRotation.set(0, 0, 0);
                }
                defaultStage.visible = useDefaultStage;
                if (stage) stage.group.visible = !!authoredStage;
                // The authored garage has its own floor; the transparent
                // receiver is only needed when the garage is not rendered.
                const tank = S.models?.tankModel ?? null;
                if (tank !== shadowTank) {
                    shadowTank = tank;
                    if (tank) alignTankShadowFloor(shadowFloor, tank);
                }
                shadowFloor.visible = !!tank && !active && !S.collisionMode && !S.worldOverviewMode;
                S.renderer.shadowMap.enabled = true;
                spot1.visible = spot2.visible = active && !authored;
                spot1.castShadow = active && !authored;
                hemi.visible = ambient.visible = !!(active && !authored?.environment);
                hemi.intensity = 1.45;
                ambient.intensity = 0.25;
            };
            S.setGarageLighting(false);
            S.cleanups.push(() => {
                disposed = true;
                stage?.dispose();
                defaultStage.removeFromParent();
            });
            void (async () => {
                try {
                    const index = await assetProvider.json<Record<string, unknown>>('/garage/index.json');
                    const scene = stageGarageScene(index);
                    if (!scene) return;
                    const textureLoader = new THREE.TextureLoader();
                    const loaded = await loadStageLighting(scene, file =>
                        textureLoader.loadAsync(assetProvider.url(cosmeticPath('garage', file))));
                    if (disposed) { loaded.dispose(); return; }
                    const authoredGround = scene.lighting.environmentGroundFactor ?? groundFactor;
                    if (!loaded.rig.environment && authoredGround !== groundFactor) {
                        const replacement = createStageEnvironment(S.renderer, authoredGround);
                        studioMap.dispose();
                        studioMap = replacement;
                        groundFactor = authoredGround;
                    }
                    stage = loaded;
                    stage.group.visible = !garageActive;
                    S.scene.add(stage.group);
                    if (!garageActive) S.setGarageLighting(false);
                } catch {
                    // The authored default garage light stays active.
                }
            })();
            S.textureAnisotropy = () => Math.min(16, S.renderer.capabilities.getMaxAnisotropy());

            S.raycaster = new THREE.Raycaster();
            S.mouse = new THREE.Vector2();
        }

export function bindTankScene(S: Host) {
  Object.assign(S, {
    initScene: bind(S, initScene),
  })
}

export function initTankScene(S: Host) {
S.SESS = Math.random().toString(36).slice(2);
        S.heatFrames = 0;
  S.heatReadySent = false;

        S.scene = undefined;
  S.camera = undefined;
  S.renderer = undefined;
  S.controls = undefined;
        S.fxScene = null;
        S.raycaster = undefined;
  S.mouse = undefined;
        S.tankData = undefined;
        
        S.selectedShell = null;
        S.penetrationMode = false;
        S.worldOverviewMode = false;
        S.collisionMode = false;
        S.rig = createTurretRig({
            getTankModel: () => S.ml.models.tankModel,
            getArmorModel: () => S.ml.models.armorModel,
            getTankData: () => S.tankData,
            getConfig: () => S.currentConfig(),
            updateCollisionWorldMatrices: () => S.hm.updateCollisionWorldMatrices(),
            getCollisionMode: () => S.collisionMode,
            computeGunClipPlane: () => S.hm.computeGunClipPlane(),
            syncModuleClipPlanes: () => S.cvs.syncModuleClipPlanes(),
            invalidateRicochetPose: () => S.hm.invalidateRicochetPose(),
        });
        S.clearTrajectory = () => S.tc.clearTrajGroup();
        S.ml = createModelLifecycle({
            rig: S.rig,
            isDestroyed: () => S.destroyed,
            isContextLost: () => S.contextLost,
            loadGen: { get: () => S.loadGen, bump: () => ++S.loadGen },
            modelProgress: S.modelProgress,
            reportLoad: S.reportLoad,
            errorMessage: S.errorMessage,
            L_loading: S.L.loading,
            loadFailed: S.loadFailed,
            getTankData: () => S.tankData,
            getCurrentConfigIdx: () => S.dl.getCurrentConfigIdx(),
            getScene: () => S.scene,
            getControls: () => S.controls,
            getFxScene: () => S.fxScene,
            getQP: () => S.QP,
            getPlateThickness: S.getPlateThickness,
            getCurrentConfig: () => S.currentConfig(),
            applyConfig: (...a) => S.dl.applyConfig(...a),
            applyArmorStateToModel: () => S.cvs.applyArmorStateToModel(),
            applyUrlOptionsOnce: S.applyUrlOptionsOnce,
            clearTrajectory: S.clearTrajectory,
            clearHeBlast: () => S.hm.clearHeBlast(),
            disposePenetrationResources: () => S.hm.disposePenetrationResources(),
            clearHighlight: () => { S.cvs.setHighlightedArmorNode(null); },
            releaseModuleMaterialCaches: () => S.cvs.releaseModuleMaterialCaches(),
            onClearVisual: () => S.appearance?.clearTank(),
            textureAnisotropy: () => S.textureAnisotropy(),
        });
        S.ml.setArmorModelResolver(() => S.models.armorModel);
        S.models = S.ml.models;
        S.appearance = createAppearanceScene({
            getScene: () => S.scene,
            getTank: () => S.models.tankModel,
            getTankId: () => S.tankData?.tank_id ?? null,
            disposeDetachedModel: S.ml.disposeDetachedModel,
            paintAllowed: () => !S.collisionMode && !S.worldOverviewMode,
            garageAllowed: () => ARMOR_GARAGE_ENABLED && !S.worldOverviewMode,
            textureAnisotropy: () => S.textureAnisotropy(),
            setGarageLighting: (active, lighting) => S.setGarageLighting(active, lighting),
        });
        S.hm = createHeatmapPipeline({
            models: S.models,
            rig: S.rig,
            getWorldMetersPerUnit: () => S.ml.getWorldMetersPerUnit(),
            getModuleMeshes: () => S.ml.getModuleMeshes(),
            getRenderer: () => S.renderer,
            getCamera: () => S.camera,
            getTankData: () => S.tankData,
            getCurrentConfig: () => S.currentConfig(),
            getActiveGunNumber: (...a) => S.activeGunNumber(...a),
            getSelectedShell: () => S.selectedShell,
            getShooterShells: () => S.dl.getShooterShells(),
            getPenetrationMode: () => S.penetrationMode,
            getCollisionMode: () => S.collisionMode,
            equipmentCoeffs: (...a) => S.eqs.equipmentCoeffs(...a),
            resolveCaliberFor: (...a) => S.jc.resolveCaliberFor(...a),
            applyArmorViewStyle: (...a) => S.cvs.applyArmorViewStyle(...a),
            getFxScene: () => S.fxScene,
            getScene: () => S.scene,
            applyCategoryFilters: (...a) => S.cvs.applyCategoryFilters(...a),
        });
        S.eqs = createEquipmentState({
            hmRef: () => S.hm,
            getCurrentTargetId: () => S.dl.getCurrentTargetId(),
            getSelectedShell: () => S.selectedShell,
            getShooterShells: () => S.dl.getShooterShells(),
            pitchDeviceBonus: S.pitchDeviceBonus,
            pitchDeviceAvailable: S.initialPitchDeviceAvailable,
            L: S.L,
        });
        S.cvs = createCollisionView({
            models: S.models,
            ml: S.ml,
            getModuleMeshes: () => S.ml.getModuleMeshes(),
            hmRef: () => S.hm,
            rig: S.rig,
            getTankData: () => S.tankData,
            getCurrentConfig: () => S.currentConfig(),
            getActiveGunNumber: (...a) => S.activeGunNumber(...a),
            getPenetrationMode: () => S.penetrationMode,
            getCollisionMode: () => S.collisionMode,
            getPlateThickness: S.getPlateThickness,
            thicknessToColor: S.thicknessToColor,
            isEffectivelyVisible: (...a) => S.jc.isEffectivelyVisible(...a),
        });
        S.dl = createDataLoader({
            ml: S.ml, rig: S.rig, hmRef: () => S.hm, tcRef: () => S.tc, jcRef: () => S.jc, cvsRef: () => S.cvs,
            targetLoadGen: { get: () => S.targetLoadGen, bump: () => ++S.targetLoadGen },
            loadGen: { get: () => S.loadGen, bump: () => ++S.loadGen },
            isDestroyed: () => S.destroyed,
            isContextLost: () => S.contextLost,
            getTankData: () => S.tankData,
            setTankData: (d) => { S.tankData = d; },
            getSelectedShell: () => S.selectedShell,
            setSelectedShell: (sh) => { S.selectedShell = sh; },
            reportLoad: S.reportLoad,
            loadFailed: S.loadFailed,
            errorMessage: S.errorMessage,
            rerunAuthoritativeShotCheck: () => S.rerunAuthoritativeShotCheck(),
            requestedShellIndex: S.requestedShellIndex,
            L: S.L,
            QP: S.QP,
            onTankList: S.onTankList,
            onTankSelection: S.onTankSelection,
            getFxScene: () => S.fxScene,
            eqsRef: () => S.eqs,
            getPenetrationMode: () => S.penetrationMode,
            getCollisionMode: () => S.collisionMode,
            getCurrentConfig: () => S.currentConfig(),
            getUpgradeOptions: S.upgradeOptions,
            getUrlApplied: () => S.urlApplied,
            setUrlApplied: (v) => { S.urlApplied = v; },
            getTurretDeg: () => S.currentTurretDeg,
            getGunDeg: () => S.currentGunDeg,
            clearShotState: () => S.onJudgmentDistance?.(null),
        });
        S.du = createDebugUi({
            L: S.L,
            escapeText: S.escapeText,
            isDestroyed: () => S.destroyed,
            getCurrentTargetId: () => S.dl.getCurrentTargetId(),
        });
        S.tc = createTrajectoryCard({
            isDestroyed: () => S.destroyed,
            clearShotError: S.du.clearShotError,
            clearHeBlast: () => S.hm.clearHeBlast(),
            getFxScene: () => S.fxScene,
            getCamera: () => S.camera,
            L: S.L,
            armorDebug: () => S.ARMOR_DEBUG,
        });
        S.jc = createJudgment({
            models: S.models,
            hm: S.hm,
            tc: S.tc,
            cvs: S.cvs,
            getRenderer: () => S.renderer,
            getCamera: () => S.camera,
            getControls: () => S.controls,
            getFxScene: () => S.fxScene,
            getRaycaster: () => S.raycaster,
            getMouse: () => S.mouse,
            getTankData: () => S.tankData,
            getCurrentConfig: () => S.currentConfig(),
            getActiveGunNumber: (...a) => S.activeGunNumber(...a),
            getSelectedShell: () => S.selectedShell,
            getShooterShells: () => S.dl.getShooterShells(),
            getShooterCaliber: () => S.dl.getShooterCaliber(),
            getShooterData: () => S.dl.getShooterData(),
            isDestroyed: () => S.destroyed,
            isShooterLoading: () => S.dl.isShooterLoading(),
            isShotReplay: () => !!S.QP.get('shot'),
            getCurrentConfigIdx: () => S.dl.getCurrentConfigIdx(),
            getCollisionMode: () => S.collisionMode,
            getPenetrationMode: () => S.penetrationMode,
            getWorldOverviewMode: () => S.worldOverviewMode,
            armorDebug: () => S.ARMOR_DEBUG,
            getModuleMeshes: () => S.ml.getModuleMeshes(),
            getWorldMetersPerUnit: () => S.ml.getWorldMetersPerUnit(),
            getPlateThickness: S.getPlateThickness,
            equipmentCoeffs: (...a) => S.eqs.equipmentCoeffs(...a),
            effectiveCalibrated: S.eqs.effectiveCalibrated,
            effectiveEnhanced: S.eqs.effectiveEnhanced,
            shellPenMul: S.eqs.shellPenMul,
            L: S.L,
            showShotError: S.du.showShotError,
            onJudgmentDistance: (...a) => S.onJudgmentDistance?.(...a),
        });
        createDiagnosticProbe({
            hm: S.hm,
            models: S.models,
            rig: S.rig,
            jc: S.jc,
            getRenderer: () => S.renderer,
            getCamera: () => S.camera,
            getControls: () => S.controls,
            getTankData: () => S.tankData,
            getCurrentConfig: () => S.currentConfig(),
            getActiveGunNumber: (...a) => S.activeGunNumber(...a),
            getSelectedShell: () => S.selectedShell,
            getShooterShells: () => S.dl.getShooterShells(),
            getModuleMeshes: () => S.ml.getModuleMeshes(),
            getWorldMetersPerUnit: () => S.ml.getWorldMetersPerUnit(),
            equipmentCoeffs: (...a) => S.eqs.equipmentCoeffs(...a),
            getWorldOverviewMode: () => S.worldOverviewMode,
            getPenetrationMode: () => S.penetrationMode,
            shellPenMul: S.eqs.shellPenMul,
            getTurretDeg: () => S.currentTurretDeg,
            getGunDeg: () => S.currentGunDeg,
            getAimSession: () => S.aim.getAimSession(),
            aimPartAt: (x, y) => S.aim.aimPartAt(x, y),
            getCameraMotion: () => ({ cameraMovedAt: S.cameraMovedAt, frameIntervalMs: S.frameIntervalMs }),
            getRcLastClick: () => S.rcLastClick,
            setRcLastClick: (v) => { S.rcLastClick = v; },
            getLastPresetTarget: () => S.lastPresetTarget,
        });
        S.aim = createAimInput({
            models: S.models,
            getVisualModel: S.appearance.getVisualModel,
            rig: S.rig,
            eqs: S.eqs,
            jc: S.jc,
            getRenderer: () => S.renderer,
            getCamera: () => S.camera,
            getControls: () => S.controls,
            getRaycaster: () => S.raycaster,
            getMouse: () => S.mouse,
            getTankData: () => S.tankData,
            getCurrentConfig: () => S.currentConfig(),
            getTurretDeg: () => S.currentTurretDeg,
            getGunDeg: () => S.currentGunDeg,
            setTurretDeg: (deg) => { S.currentTurretDeg = deg; },
            setGunDeg: (deg) => { S.currentGunDeg = deg; },
        });
}
