import * as THREE from 'three'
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

function initScene(S: Host) {
            S.scene = new THREE.Scene();
            S.scene.background = null;
            S.fxScene = new THREE.Scene();

            const view = byId('canvas-container');
            S.camera = new THREE.PerspectiveCamera(S.ARMOR_BASE_FOV, view.clientWidth / view.clientHeight, 0.1, 1000);
            S.camera.position.set(0, 0, -S.ARMOR_REF_DIST);

            S.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
            S.renderer.setClearColor(0x000000, 0);
            S.renderer.setSize(view.clientWidth, view.clientHeight);
            S.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
            S.renderer.localClippingEnabled = true;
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
            S.renderer.toneMapping = THREE.ACESFilmicToneMapping;
            S.renderer.toneMappingExposure = 1.15;

            S.controls = new OrbitControls(S.camera, S.renderer.domElement);
            S.controls.enableDamping = true;
            S.controls.dampingFactor = 0.05;
            S.controls.rotateSpeed = 0.35;
            S.controls.minDistance = 3;
            S.controls.maxDistance = 500;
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
            const hemi = new THREE.HemisphereLight(0xffffff, readThemeColor('--color-surface-2', '#2f2311'), 2.2);
            S.scene.add(hemi);
            const themeObserver = new MutationObserver(() => {
                hemi.groundColor.copy(readThemeColor('--color-surface-2', '#2f2311'));
            });
            themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
            S.cleanups.push(() => themeObserver.disconnect());
            S.scene.add(new THREE.AmbientLight(0xffffff, 0.9));
            const spot1 = new THREE.SpotLight(0xfff5e1, 500, 60, 0.55, 0.6);
            spot1.position.set(10, 15, 8);
            S.scene.add(spot1);
            const spot2 = new THREE.SpotLight(0x88aaff, 260, 50, 0.45, 0.5);
            spot2.position.set(-10, 12, -6);
            S.scene.add(spot2);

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
  });
  ml.setArmorModelResolver(() => models.armorModel);
  const models = ml.models;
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
      resolveCaliberFor: shell => jc.resolveCaliberFor(shell ?? null),
      applyArmorViewStyle: (...a) => cvs.applyArmorViewStyle(...a),
      getFxScene,
      getScene,
      applyCategoryFilters: (...a) => cvs.applyCategoryFilters(...a),
  });
  const eqs = createEquipmentState({
      hmRef: () => hm,
      getCurrentTargetId: () => dl.getCurrentTargetId(),
      getSelectedShell: () => S.selectedShell,
      getShooterShells: () => dl.getShooterShells(),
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
  return { SESS, rig, clearTrajectory, ml, models, hm, eqs, cvs, dl, du, tc, jc, aim }
}
