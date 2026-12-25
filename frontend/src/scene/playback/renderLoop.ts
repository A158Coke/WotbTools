import type { installSceneAssembly } from './sceneAssembly.js'
import type { installSceneState } from './sceneState.js'
import * as THREE from 'three'
import { applySupremacyPointsToStore } from '../supremacyPoints.js'
import { createFrameMeter } from '../frameMeter.js'
import { mapObserver } from '../../testing/scenarios/mapObserver.js'
import { advancePlaybackTime } from '../../utils/playbackClock'
import { createPerfProbe } from './perfProbe.ts'
import { addPerfStage } from './perfStages.ts'
import type { PlaybackHost as Host } from './sceneHost.js'
import { bind } from '../hostBind.js'
import { updateSunShadowFocus } from './sunShadow.js'
import { createParticleDepth } from '../particleDepth.js'
import { replayLab } from '../../testing/bridge.js'
import { applyMapEffects, createMapEffectClock } from './mapEffectClock.js'
import { mapMotionFor } from './mapMotion.js'
import type { SceneCheckpoint } from './sceneCheckpoints.js'

export function installRenderLoop(S: ReturnType<typeof installSceneState>, ready: () => Host) {
  const bindings = {
    invalidate: bind(S, invalidate),
    restoreWorld,
    animate,
  }

  const tmpV = new THREE.Vector3();
  const tmpDir = new THREE.Vector3();
  const FOLLOW_SNAP_DIST = 26;
  const FOLLOW_MIN_HEIGHT = 9;
  function invalidate(S: Pick<Host, 'frameDirty'>) { S.frameDirty = true; }

  const frameMeter = createFrameMeter();
  const mapParticleDepth = createParticleDepth();
  let fpsIdle = false;
  const mapClock = createMapEffectClock();
  let pending: { epoch: number; frame: SceneCheckpoint } | undefined;
  function restoreWorld(frame: SceneCheckpoint) {
    const host = ready();
    pending = { epoch: host.session.sessionEpoch(), frame };
    host.mapWorld.restoreDestruction(frame.time, frame.destruction);
  }

  function sceneTime(host: Host, preview: boolean, dt: number) {
    const restored = pending;
    pending = undefined;
    if (preview) return mapClock.preview(host.session.sessionEpoch(), dt);
    if (restored && restored.epoch === host.session.sessionEpoch() && restored.frame.time === host.T) {
      return restored.frame.mapTime;
    }
    return mapClock.replay(host.T, host.DATA?.periods);
  }
  let lastShadowT = Number.NaN;

  function animate() {
    const S = ready();
    if (S.destroyed) return;
    if (S.paused) { S.rafId = 0; return; }
    S.rafId = requestAnimationFrame(S.animate);
    replayLab?.animationTick(S);
    if (!S.renderer || !S.clock || !S.camera || !S.scene || !S.controls || S.store.loadStage === 'failed') return;
    if ((S.store.loading && S.store.loadStage !== 'first-frame') || S.renderer.getContext?.()?.isContextLost?.()) return;
    const cpuStarted = S.PERF ? performance.now() : 0;
    if (S.PERF) S.perfStages = Object.create(null);
    const dt = Math.min(S.clock.getDelta(), 0.1);
    let naturalEnd = false;
    if (S.DATA && S.PLAYING) {
      S.T = advancePlaybackTime(S.T, S.END, dt * 1000, S.SPEED);
      S.vehicles.frameTiming(dt, false);
      S.tick();
      if (S.T >= S.END) { naturalEnd = true; S.setPlaying(false); }
    }
    const tickFinished = S.PERF ? performance.now() : 0;
    const animLayerMats = S.mapWorld.animLayerMats();
    const mapMode = !!S.store.mapReady && !S.store.hasData;
    const mapScenery = S.mapWorld.mapScenery();
    const mapMotion = mapMotionFor(mapScenery);
    const fog = S.mapWorld.dynamicFog();
    const mapAnimating = mapMode && (animLayerMats.length > 0 || !!mapMotion || !!fog);
    if (S.DATA && S.cameraRuntime.cam() === 'follow' && S.cameraRuntime.followEid()) {
      const v = S.vehicles.getVehicles().find(x => x.def.eid === S.cameraRuntime.followEid());
      if (v && v.group.visible) {
        S.vehicles.posAt(v, S.T, tmpV);
        if (!S.followAnchor) {
          S.controls.target.copy(tmpV);
          const off = tmpDir.subVectors(S.camera.position, tmpV);
          const snap = Math.max(FOLLOW_SNAP_DIST, (S.controls.minDistance || 0) + 2);
          if (off.length() > snap) {
            S.camera.position.copy(tmpV).addScaledVector(off.normalize(), snap);
          }
          if (S.camera.position.y < tmpV.y + FOLLOW_MIN_HEIGHT) {
            S.camera.position.y = tmpV.y + FOLLOW_MIN_HEIGHT;
          }
        } else {
          const dx = tmpV.x - S.followAnchor.x, dy = tmpV.y - S.followAnchor.y,
                dz = tmpV.z - S.followAnchor.z;
          S.camera.position.x += dx; S.camera.position.y += dy; S.camera.position.z += dz;
          S.controls.target.x += dx; S.controls.target.y += dy; S.controls.target.z += dz;
        }
        S.followAnchor = (S.followAnchor || new THREE.Vector3()).copy(tmpV);
      } else S.followAnchor = null;
    } else S.followAnchor = null;
    if (S.cameraRuntime.cam() === 'recorder') S.cameraRuntime.driveRecorderCamera(dt);
    else S.clampCameraTarget();
    S.cameraRuntime.zoomTick(dt);
    if (S.cameraRuntime.fovRestore()) S.cameraRuntime.stepFovRestore(dt);
    if (S.cameraRuntime.flyMode() && S.controls.enabled) S.controls.enabled = false;
    if (S.cameraRuntime.flyMode()) S.camera.lookAt(S.controls.target);
    const cameraMoved = !S.cameraRuntime.cameraDriven() && S.controls.update();
    S.clampOrbitCameraToTerrain();
    const busy = mapAnimating || S.store.loadStage === 'first-frame' || S.PLAYING || S.PERF
      || cameraMoved || S.cameraRuntime.cameraBlend() || S.cameraRuntime.fovRestore()
      || S.frameDirty || S.mapWorld.destruct()?.animating || S.battle.isActive();
    if (!busy) {
      S.perf?.idle();
      const since = S.lastRenderAt ? performance.now() - S.lastRenderAt : Infinity;
      if (since > 250 && !fpsIdle) { S.frameMeter.reset(); fpsIdle = true; }
      if (S.store.fps && since > 600) {
        S.store.fps = 0; S.store.frameMs = 0; S.store.framePeakMs = 0;
      }
      return;
    }
    if (fpsIdle) { S.frameMeter.reset(); fpsIdle = false; }
    if (animLayerMats.length || mapMotion || fog) {
      const time = sceneTime(S, mapMode, dt);
      applyMapEffects(time, animLayerMats, mapMotion, fog);
      if (S.DEBUG && animLayerMats.length) {
        const frames = (window.__ambient?.frames || 0) + 1;
        window.__ambient = { mapMode, frozen: false, mats: animLayerMats.length,
          frames, paused: S.paused, dtMs: Math.round(dt * 1000 * 100) / 100 };
      }
    }
    S.mapWorld.tickDynamicLights?.(S.camera.position);
    const shadowDynamic = S.PLAYING || S.T !== lastShadowT || S.frameDirty
      || S.store.loadStage === 'first-frame' || !!S.mapWorld.destruct()?.animating;
    lastShadowT = S.T;
    updateSunShadowFocus(S.sunLight, S.controls.target, shadowDynamic);
    const cameraFinished = S.PERF ? performance.now() : 0;
    S.lastRenderAt = performance.now();
    const fpsStats = S.frameMeter.sample(S.lastRenderAt);
    if (fpsStats) {
      S.store.fps = fpsStats.fps;
      S.store.frameMs = fpsStats.frameMs;
      S.store.framePeakMs = fpsStats.peakMs;
    }
    S.frameDirty = false;
    if (S.dynResCtl) {
      const nd = S.dynResCtl.frame(dt * 1000);
      if (nd != null) {
        const w = S.container.clientWidth, h = S.container.clientHeight;
        S.renderer.setSize(w, h, false);
        S.renderer.setPixelRatio(nd);
        S.renderer.domElement.style.width = w + 'px';
        S.renderer.domElement.style.height = h + 'px';
        S.requestWaterReflectionRefresh();
      }
    }
    const perfT0 = S.PERF ? performance.now() : 0;
    if (!(S.DATA && S.PLAYING)) S.battleMarkers?.update(S.T);
    S.labels.updateLabels();
    S.updateBases();
    S.battle.transients.updateNow();
    S.battle.advanceWreckClock(dt);
    S.battle.updateBattleFx();
    S.battle.updateGunfire();
    const perfT1 = S.PERF ? performance.now() : 0;
    S.mapWorld.maybeRebuildTerrainLod();
    const terrainFinished = S.PERF ? performance.now() : 0;
    const perfAutoReset = S.renderer.info.autoReset;
    try {
      if (S.PERF) { S.renderer.info.autoReset = false; S.renderer.info.reset(); }
      const gpuFrameId = S.session.isReadySession() ? S.gpu?.beginFrame() ?? null : null;
      const reflectionStarted = S.PERF ? performance.now() : 0;
      // An offscreen pass cannot initialize the directional shadow texture
      // with a filtered scene. PCF needs a real comparison texture before
      // the first reflection, including immediately after a scene switch.
      const firstShadow = S.sunLight?.castShadow && !S.sunLight.shadow.map
        && S.renderer.shadowMap.enabled && S.mapWorld.waterMeshes()?.length;
      if (!firstShadow) S.waterReflection.update(S.renderer, S.scene, S.camera, S.gpu);
      const mainStarted = S.PERF ? performance.now() : 0;
      const roots = mapScenery?.children.filter(root => root.userData.mapAmbientEffect === true) ?? [];
      if (S.battle.muzzleRoot.children.length) roots.push(S.battle.muzzleRoot);
      const { renderer, scene, camera } = S;
      mapParticleDepth.render(renderer, scene, camera, roots, () => {
        const gpuMainStarted = S.gpu?.begin('main') ?? false;
        try { renderer.render(scene, camera); } finally {
          if (gpuMainStarted) S.gpu?.end();
        }
      }, roots.length ? S.contactShadowCtl.handle()?.shadowRoot : null);
      const perfR0 = S.PERF ? performance.now() : 0;
      S.cameraRuntime.renderArmorHighlight();
      if (firstShadow && S.sunLight?.shadow.map) {
        S.requestWaterReflectionRefresh();
        S.invalidate();
      } else if (S.store.loadStage === 'first-frame' && !S.renderer.getContext?.()?.isContextLost?.()) {
        S.session.tryMarkFirstReadyFrame(performance.now());
      }
      S.gpu?.submitFrame();
      const perfR1 = S.PERF ? performance.now() : 0;
      if (S.PERF && S.session.isReadySession()) S.perfProbe.perfFrame(perfT1 - perfT0, perfR0 - terrainFinished, perfR1 - perfR0, S.cameraRuntime.armorStats(), { ...(S.perfStages || {}), cpuFrameMs: perfR1 - cpuStarted, tickMs: tickFinished - cpuStarted, cameraMs: cameraFinished - tickFinished, terrainCheckInclusiveMs: terrainFinished - perfT1, reflectionUpdateMs: mainStarted - reflectionStarted, mainSubmitMs: perfR0 - mainStarted, gpuFrameId, gpu_total_ms: null });
      S.gpu?.recorded(gpuFrameId);
      replayLab?.submitted(S, naturalEnd);
      if (import.meta.env.MODE === 'windows-testing' && mapMode) mapObserver?.submit(S);
    } catch (error) {
      if (!S.session.handleFirstRenderError(error)) throw error;
    } finally {
      if (perfAutoReset != null) S.renderer.info.autoReset = perfAutoReset;
      S.gpu?.abortFrame();
    }
  }

  return Object.assign(S, bindings, {
    tmpV, tmpDir, FOLLOW_SNAP_DIST, FOLLOW_MIN_HEIGHT, frameMeter, mapParticleDepth,
  })
}

export function installPerfProbe(S: ReturnType<typeof installSceneAssembly>, ready: () => Host) {
  const bindings = {
    prewarmShaders,
    tick,
  }

  const perfProbe = createPerfProbe({
    getViewportSize: () => S.getViewportSize(),
    getT: () => S.T,
    getRenderer: () => S.renderer,
    getQualityKey: () => S.QKEY,
    getArmorHighlightPref: () => S.ARMOR_HIGHLIGHT,
    getCameraMode: () => S.cameraRuntime.cam(),
    getSpeed: () => S.SPEED,
    getDynres: () => S.DYNRES,
    paused: () => S.paused,
    terrainCounters: () => S.mapWorld.terrainCounters(),
    resetTerrainCounters: () => S.mapWorld.resetTerrainCounters(),
    battle: S.battle,
    getVehicles: () => S.vehicles.getVehicles(),
    annotationStats: () => S.annotationScene.stats(),
    armorStats: () => S.cameraRuntime.armorStats(),
    contactShadowsCount: () => S.contactShadowCtl.count(),
    getLoadState: () => ({
      stage: S.store.loadStage, sessionEpoch: ready().session.sessionEpoch(),
      error: S.store.loadError ? { code: S.store.loadError.code, stage: S.store.loadError.stage, sessionEpoch: S.store.loadError.sessionEpoch } : null,
      degraded: S.store.assetDegraded, issueCount: S.store.assetIssues.length,
      issues: S.store.assetIssues.slice(0, 12).map(({ key, status }: { key: string; status: string }) => ({ key, status })),
      workspace: ready().session.workspaceDiagnostics(), vehicles: S.vehicles.assetCounts(), map: S.mapWorld.assetCounts(),
    }),
  });
  const PERF = perfProbe.PERF;
  const perf = perfProbe.perf;
  const gpu = perfProbe.gpu;
  if (PERF) {
    S.perfStages = Object.create(null);
    S.perfAddStage = (key: string, ms: number, count?: number) => addPerfStage(S.perfStages, key, ms, count);
  }

  function prewarmShaders() {
    const S = ready();
    const { camera, scene, renderer } = S;
    if (!camera || !scene || !renderer) return;
    try {
      camera.updateMatrixWorld();
      S.battle.ensureBattleFx().prewarm(() => {
        renderer.compile(scene, camera);
      });
      if (S.ARMOR_HIGHLIGHT && typeof renderer.compile === 'function') {
        S.cameraRuntime.ensureArmorHighlight().prewarm(camera);
      }
    } catch (e) { console.warn('着色器预热失败（忽略）:', e); }
  }

  function tick() {
    const S = ready();
    if (!S.DATA) return;
    S.battle.advanceShotsTo(S.T);
    S.labels.advanceKills();
    for (const v of S.vehicles.getVehicles()) S.vehicles.applyPose(v);
    S.vehicles.clearSnap();
    S.battle.flushMuzzles();
    S.battle.updateTracers();
    S.battle.transients.advanceTo(S.T);
    S.mapWorld.updateDestructibles(S.T);
    S.tread.updateTrails();
    S.labels.updateScore();
    S.battleMarkers?.update(S.T);
    applySupremacyPointsToStore(S.store, S.DATA, S.T);
    S.writeHud();
    if (!S.winnerShown && S.T >= S.END - 1e-3 && S.DATA.meta.winner_team) {
      S.winnerShown = true;
      const w = S.DATA.meta.winner_team, fr = S.DATA.meta.friendly_team;
      S.store.banner = {
        text: w === 0 ? '平局' : (w === fr ? '胜利' : '失败'),
        color: w === fr ? '#3fa66a' : '#c05046',
        outcome: w === 0 ? 'draw' : (w === fr ? 'win' : 'lose'),
      };
    }
  }

  return Object.assign(S, bindings, {
    perfProbe, PERF, perf, gpu,
  })
}
