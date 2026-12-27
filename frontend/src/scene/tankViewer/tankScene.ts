import * as THREE from 'three'
import { armorObserver } from '../../testing/scenarios/armorObserver.js'
import { viewerPowerPreference } from '../../platform/runtime.js'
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
import type { TankHost as Host, TankPreparedHost } from './sceneHost.js'
import { bindHost } from '../hostBind.js'
import { requireTankResource } from './sceneHost.js'
import { byId } from './domById.ts'
import { garageExposure } from './garageLighting.js'
import type { GarageLightRig } from './garageLighting.js'
import { createStageEnvironment, DEFAULT_STAGE_LIGHT, loadStageLighting, stageGarageScene } from './stageLighting.js'
import { alignTankShadowFloor, configureTankSunShadow, createTankShadowFloor } from './tankShadows.js'
import type { StageLighting } from './stageLighting.js'
import { assetProvider } from '../assetProvider.js'
import { attachmentParticleSort } from './attachmentParticleSort.js'
import { createAppearanceScene } from './appearanceScene.js'
import { ARMOR_GARAGE_ENABLED, cosmeticPath } from './appearance.js'
import { createGarageCamera } from './garageCamera.js'

function initScene(S: Host) {
            const scene = S.scene = new THREE.Scene();
            scene.background = null;
            S.fxScene = new THREE.Scene();

            const view = byId('canvas-container');
            S.camera = new THREE.PerspectiveCamera(S.ARMOR_BASE_FOV, view.clientWidth / view.clientHeight, 0.1, 1000);
            S.camera.position.set(0, 0, -S.ARMOR_REF_DIST);

            const renderer = S.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: viewerPowerPreference() });
            renderer.setTransparentSort(attachmentParticleSort(S.camera));
            renderer.setSize(view.clientWidth, view.clientHeight);
            renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
            renderer.localClippingEnabled = true;
            renderer.shadowMap.type = THREE.PCFShadowMap;
            renderer.shadowMap.enabled = true;
            view.appendChild(renderer.domElement);
            try {
                const gl = renderer.getContext();
                const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
                S.gpuLabel = String((debugInfo ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) || '');
            } catch (_) { S.gpuLabel = ''; }
            const canvas = renderer.domElement;
            canvas.addEventListener('webglcontextlost', S.reportContextLost);
            canvas.addEventListener('webglcontextrestored', S.reportContextRestored);
            S.cleanups.push(() => {
                canvas.removeEventListener('webglcontextlost', S.reportContextLost);
                canvas.removeEventListener('webglcontextrestored', S.reportContextRestored);
            });
            try { if (renderer.getContext().isContextLost()) S.reportContextLost(); } catch (_) {}
            // The client has no filmic curve: linear HDR -> sRGB, with exposure
            // normalized per scene (see garageExposure / mapLighting).
            renderer.toneMapping = THREE.LinearToneMapping;
            renderer.toneMappingExposure = 1.0;

            S.controls = new OrbitControls(S.camera, renderer.domElement);
            S.controls.enableDamping = true;
            S.controls.dampingFactor = 0.05;
            S.controls.rotateSpeed = 0.35;
            S.controls.minDistance = 3;
            S.controls.maxDistance = 500;
            const garageCamera = S.garageCamera = createGarageCamera(S.camera, S.controls, renderer.domElement);
            S.cleanups.push(garageCamera.dispose);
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
            scene.add(hemi);
            const syncThemeColors = () => {
                hemi.groundColor.copy(readThemeColor('--color-surface-2', '#2f2311'));
                // Emitters blend against the stage color. A transparent buffer puts
                // the CSS surface outside that blend and reveals the dark quad's alpha.
                renderer.setClearColor(readThemeColor('--color-canvas', '#0b0f11'), 1);
            };
            syncThemeColors();
            const themeObserver = new MutationObserver(syncThemeColors);
            themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
            S.cleanups.push(() => themeObserver.disconnect());
            const ambient = new THREE.AmbientLight(0xffffff, 0.9);
            scene.add(ambient);
            const spot1 = new THREE.SpotLight(0xfff5e1, 500, 60, 0.55, 0.6);
            spot1.position.set(10, 15, 8);
            spot1.shadow.mapSize.set(2048, 2048);
            spot1.shadow.bias = -0.0001;
            spot1.shadow.normalBias = 0.015;
            scene.add(spot1, spot1.target);
            const spot2 = new THREE.SpotLight(0x88aaff, 260, 50, 0.45, 0.5);
            spot2.position.set(-10, 12, -6);
            scene.add(spot2);

            let groundFactor = DEFAULT_STAGE_LIGHT.environmentGroundFactor;
            let studioMap = createStageEnvironment(renderer, groundFactor);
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
            scene.add(defaultStage);
            const shadowFloor = createTankShadowFloor(DEFAULT_STAGE_LIGHT.shadowRange);
            scene.add(shadowFloor);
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

            const setGarageLighting = S.setGarageLighting = (active: boolean, lighting?: GarageLightRig) => {
                garageActive = active;
                const authored = active ? lighting : undefined;
                const authoredStage = !active ? stage : undefined;
                const useDefaultStage = !active && !authoredStage;
                // The authored exposure renormalizes the client sun intensity to
                // the same baseline as the replay scene.
                renderer.toneMappingExposure = authored?.exposure
                    ?? authoredStage?.rig.exposure
                    ?? garageExposure(DEFAULT_STAGE_LIGHT.intensity);
                const environmentRig = authored ?? authoredStage?.rig;
                if (active && !environmentRig?.environment) garageFallbackMap ??= createStageEnvironment(renderer, 1);
                scene.environment = environmentRig?.environment ?? (active ? garageFallbackMap!.texture : studioMap.texture);
                if (environmentRig?.environment) {
                    scene.environmentIntensity = environmentRig.environmentIntensity;
                    scene.environmentRotation.copy(environmentRig.environmentRotation);
                } else {
                    scene.environmentIntensity = active
                        ? 1 / renderer.toneMappingExposure
                        : authoredStage?.rig.environmentIntensity ?? DEFAULT_STAGE_LIGHT.environmentIntensity;
                    scene.environmentRotation.set(0, 0, 0);
                }
                defaultStage.visible = useDefaultStage;
                if (stage) stage.group.visible = !!authoredStage;
                // The authored garage has its own floor; the transparent
                // receiver is only needed when the garage is not rendered.
                const tank = S.ml?.models.tankModel ?? null;
                if (tank !== shadowTank) {
                    shadowTank = tank;
                    if (tank) alignTankShadowFloor(shadowFloor, tank);
                }
                shadowFloor.visible = !!tank && !active && !S.collisionMode && !S.worldOverviewMode;
                renderer.shadowMap.enabled = true;
                spot1.visible = spot2.visible = active && !authored;
                spot1.castShadow = active && !authored;
                hemi.visible = ambient.visible = !!(active && !authored?.environment);
                hemi.intensity = 1.45;
                ambient.intensity = 0.25;
            };
            setGarageLighting(false);
            S.cleanups.push(() => {
                disposed = true;
                stage?.dispose();
                defaultStage.removeFromParent();
            });
            const stageLoad = (async () => {
                try {
                    const index = await assetProvider.json<Record<string, unknown>>('/garage/index.json');
                    const stageDescriptor = stageGarageScene(index);
                    if (!stageDescriptor) return;
                    const textureLoader = new THREE.TextureLoader();
                    const loaded = await loadStageLighting(stageDescriptor, file =>
                        textureLoader.loadAsync(assetProvider.url(cosmeticPath('garage', file))));
                    if (disposed) { loaded.dispose(); return; }
                    const authoredGround = stageDescriptor.lighting.environmentGroundFactor ?? groundFactor;
                    if (!loaded.rig.environment && authoredGround !== groundFactor) {
                        const replacement = createStageEnvironment(renderer, authoredGround);
                        studioMap.dispose();
                        studioMap = replacement;
                        groundFactor = authoredGround;
                    }
                    stage = loaded;
                    stage.group.visible = !garageActive;
                    scene.add(stage.group);
                    if (!garageActive) setGarageLighting(false);
                } catch {
                    // The authored default garage light stays active.
                    return { garage: 'error' as const };
                }
                return;
            })();
            if (import.meta.env.MODE === 'windows-testing') armorObserver?.appearance(stageLoad);

            S.textureAnisotropy = () => Math.min(16, renderer.capabilities.getMaxAnisotropy());
            S.raycaster = new THREE.Raycaster();
            S.mouse = new THREE.Vector2();
        }

export function bindTankScene(host: () => Host) {
  return {
    initScene: bindHost(host, initScene),
  }
}

export function initTankScene(S: TankPreparedHost) {
  const getScene = () => requireTankResource(S.scene, 'scene')
  const getFxScene = () => requireTankResource(S.fxScene, 'fxScene')
  const getCamera = () => requireTankResource(S.camera, 'camera')
  const getRenderer = () => requireTankResource(S.renderer, 'renderer')
  const getRaycaster = () => requireTankResource(S.raycaster, 'raycaster')
  const getMouse = () => requireTankResource(S.mouse, 'mouse')
  const getTankData = () => requireTankResource(S.tankData, 'tankData')
  const SESS = Math.random().toString(36).slice(2)
  const rig = createTurretRig({
      getTankModel: () => ml.models.tankModel,
      getArmorModel: () => ml.models.armorModel,
      getTankData,
      getConfig: () => S.currentConfig(),
      updateCollisionWorldMatrices: () => hm.updateCollisionWorldMatrices(),
      getCollisionMode: () => S.collisionMode,
      computeGunClipPlane: () => hm.computeGunClipPlane(),
      syncModuleClipPlanes: () => cvs.syncModuleClipPlanes(),
      invalidateRicochetPose: () => hm.invalidateRicochetPose(),
  });
  const clearTrajectory = () => tc.clearTrajGroup();
  const ml = createModelLifecycle({
      rig,
      isDestroyed: () => S.destroyed,
      isContextLost: () => S.contextLost,
      loadGen: { get: () => S.loadGen, bump: () => ++S.loadGen },
      modelProgress: S.modelProgress,
      reportLoad: S.reportLoad,
      errorMessage: S.errorMessage,
      L_loading: S.L.loading,
      loadFailed: S.loadFailed,
      getTankData,
      getCurrentConfigIdx: () => dl.getCurrentConfigIdx(),
      getScene,
      getControls: () => S.controls ?? null,
      getFxScene,
      getQP: () => S.QP,
      getPlateThickness: S.getPlateThickness,
      getCurrentConfig: () => S.currentConfig(),
      applyConfig: (...a) => dl.applyConfig(...a),
      applyArmorStateToModel: () => cvs.applyArmorStateToModel(),
      applyUrlOptionsOnce: S.applyUrlOptionsOnce,
      clearTrajectory,
      clearHeBlast: () => hm.clearHeBlast(),
      disposePenetrationResources: () => hm.disposePenetrationResources(),
      clearHighlight: () => { cvs.setHighlightedArmorNode(null); },
      releaseModuleMaterialCaches: () => cvs.releaseModuleMaterialCaches(),
      onClearVisual: () => appearance.clearTank(),
      textureAnisotropy: () => S.textureAnisotropy?.() ?? 1,
  });
  ml.setArmorModelResolver(() => models.armorModel);
  const models = ml.models;
  const appearance = createAppearanceScene({
      getScene,
      getTank: () => models.tankModel,
      getTurretDeg: rig.getLastAppliedTurretDeg,
      getTankId: () => S.tankData?.tank_id ?? null,
      disposeDetachedModel: ml.disposeDetachedModel,
      paintAllowed: () => !S.collisionMode && !S.worldOverviewMode,
      garageAllowed: () => ARMOR_GARAGE_ENABLED && !S.worldOverviewMode,
      textureAnisotropy: () => S.textureAnisotropy?.() ?? 1,
      setGarageLighting: (active: boolean, lighting?: GarageLightRig) => S.setGarageLighting?.(active, lighting),
  });
  const hm = createHeatmapPipeline({
      models,
      rig,
      getWorldMetersPerUnit: () => ml.getWorldMetersPerUnit(),
      getModuleMeshes: () => ml.getModuleMeshes(),
      getRenderer,
      getCamera,
      getTankData,
      getCurrentConfig: () => S.currentConfig(),
      getActiveGunNumber: (...a) => S.activeGunNumber(...a),
      getSelectedShell: () => S.selectedShell,
      getShooterShells: () => dl.getShooterShells(),
      getPenetrationMode: () => S.penetrationMode,
      getCollisionMode: () => S.collisionMode,
      equipmentCoeffs: (...a) => eqs.equipmentCoeffs(...a),
      equalizerDamageMul: (...a) => eqs.equalizerDamageMul(...a),
      resolveCaliberFor: shell => jc.resolveCaliberFor(shell ?? null),
      applyArmorViewStyle: (...a) => cvs.applyArmorViewStyle(...a),
      getFxScene,
      getScene,
      applyCategoryFilters: (...a) => cvs.applyCategoryFilters(...a),
      getFieldOriginDir: () => jc.getFieldOriginDir(),
  });
  const eqs = createEquipmentState({
      hmRef: () => hm,
      getCurrentTargetId: () => dl.getCurrentTargetId(),
      getSelectedShell: () => S.selectedShell,
      getShooterShells: () => dl.getShooterShells(),
      getShooterData: () => dl.getShooterData(),
      equalizeOn: () => S.equalizeMode,
      pitchDeviceBonus: S.pitchDeviceBonus,
      pitchDeviceAvailable: S.initialPitchDeviceAvailable,
      L: S.L,
  });
  const cvs = createCollisionView({
      models,
      ml,
      getModuleMeshes: () => ml.getModuleMeshes(),
      hmRef: () => hm,
      rig,
      getTankData,
      getCurrentConfig: () => S.currentConfig(),
      getActiveGunNumber: (...a) => S.activeGunNumber(...a),
      getPenetrationMode: () => S.penetrationMode,
      getCollisionMode: () => S.collisionMode,
      getPlateThickness: S.getPlateThickness,
      thicknessToColor: S.thicknessToColor,
      isEffectivelyVisible: (...a) => jc.isEffectivelyVisible(...a),
  });
  const dl = createDataLoader({
      ml, rig, hmRef: () => hm, tcRef: () => tc, jcRef: () => jc, cvsRef: () => cvs,
      targetLoadGen: { get: () => S.targetLoadGen, bump: () => ++S.targetLoadGen },
      loadGen: { get: () => S.loadGen, bump: () => ++S.loadGen },
      isDestroyed: () => S.destroyed,
      isContextLost: () => S.contextLost,
      getTankData,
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
      onTankList: S.onTankList ?? undefined,
      onTankSelection: S.onTankSelection ?? undefined,
      getFxScene,
      eqsRef: () => eqs,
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
  const du = createDebugUi({
      L: S.L,
      escapeText: S.escapeText,
      isDestroyed: () => S.destroyed,
      getCurrentTargetId: () => dl.getCurrentTargetId(),
  });
  const tc = createTrajectoryCard({
      isDestroyed: () => S.destroyed,
      clearShotError: du.clearShotError,
      clearHeBlast: () => hm.clearHeBlast(),
      getFxScene,
      getCamera,
      L: S.L,
      armorDebug: () => S.ARMOR_DEBUG,
  });
  const jc = createJudgment({
      models,
      hm,
      tc,
      cvs,
      getRenderer,
      getCamera,
      getControls: () => requireTankResource(S.controls, 'controls'),
      getFxScene,
      getRaycaster,
      getMouse,
      getTankData: () => S.tankData ?? null,
      getCurrentConfig: () => S.currentConfig(),
      getActiveGunNumber: (...a) => S.activeGunNumber(...a),
      getSelectedShell: () => S.selectedShell,
      getShooterShells: () => dl.getShooterShells(),
      getShooterCaliber: () => dl.getShooterCaliber(),
      getShooterData: () => dl.getShooterData(),
      isDestroyed: () => S.destroyed,
      isShooterLoading: () => dl.isShooterLoading(),
      isShotReplay: () => !!S.QP.get('shot'),
      getCurrentConfigIdx: () => dl.getCurrentConfigIdx(),
      getCollisionMode: () => S.collisionMode,
      getPenetrationMode: () => S.penetrationMode,
      getWorldOverviewMode: () => S.worldOverviewMode,
      armorDebug: () => S.ARMOR_DEBUG,
      getModuleMeshes: () => ml.getModuleMeshes(),
      getWorldMetersPerUnit: () => ml.getWorldMetersPerUnit(),
      getPlateThickness: S.getPlateThickness,
      equipmentCoeffs: (...a) => eqs.equipmentCoeffs(...a),
      effectiveCalibrated: eqs.effectiveCalibrated,
      effectiveEnhanced: eqs.effectiveEnhanced,
      shellPenMul: eqs.shellPenMul,
      equalizerPenMul: eqs.equalizerPenMul,
      equalizerDamageMul: eqs.equalizerDamageMul,
      L: S.L,
      showShotError: du.showShotError,
      onJudgmentDistance: (...a) => S.onJudgmentDistance?.(...a),
  });
  createDiagnosticProbe({
      hm,
      models,
      rig,
      jc,
      getRenderer,
      getCamera,
      getControls: () => S.controls ?? null,
      getTankData,
      getCurrentConfig: () => S.currentConfig(),
      getActiveGunNumber: (...a) => S.activeGunNumber(...a),
      getSelectedShell: () => S.selectedShell,
      getShooterShells: () => dl.getShooterShells(),
      getModuleMeshes: () => ml.getModuleMeshes(),
      getWorldMetersPerUnit: () => ml.getWorldMetersPerUnit(),
      equipmentCoeffs: (...a) => eqs.equipmentCoeffs(...a),
      getWorldOverviewMode: () => S.worldOverviewMode,
      getPenetrationMode: () => S.penetrationMode,
      shellPenMul: eqs.shellPenMul,
      getTurretDeg: () => S.currentTurretDeg,
      getGunDeg: () => S.currentGunDeg,
      getAimSession: () => aim.getAimSession(),
      aimPartAt: (x, y) => aim.aimPartAt(x, y),
      getCameraMotion: () => ({ cameraMovedAt: S.cameraMovedAt, frameIntervalMs: S.frameIntervalMs }),
      getRcLastClick: () => S.rcLastClick,
      setRcLastClick: (v) => { S.rcLastClick = v; },
      getLastPresetTarget: () => S.lastPresetTarget,
  });
  const aim = createAimInput({
      models,
      getVisualModel: appearance.getVisualModel,
      rig,
      eqs,
      jc,
      getRenderer,
      getCamera,
      getControls: () => S.controls ?? null,
      getRaycaster,
      getMouse,
      getTankData,
      getCurrentConfig: () => S.currentConfig(),
      getTurretDeg: () => S.currentTurretDeg,
      getGunDeg: () => S.currentGunDeg,
      setTurretDeg: (deg) => { S.currentTurretDeg = deg; },
      setGunDeg: (deg) => { S.currentGunDeg = deg; },
  });
  return { SESS, rig, clearTrajectory, ml, models, appearance, hm, eqs, cvs, dl, du, tc, jc, aim }
}
