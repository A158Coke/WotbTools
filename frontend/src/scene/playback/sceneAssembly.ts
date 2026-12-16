import type { installSessionRuntime } from './sessionRuntime.js'
import * as THREE from 'three'
import { disposeObject3D } from '../materialDispose.js'
import { COLOR_UNKNOWN, TRACER_FRIENDLY, TRACER_ENEMY, teamColorOf } from './palette.ts'
import { createSceneCore } from './renderer.js'
import { applyViewComposition } from './cameraComposition.js'
import { createMapWorld } from './mapWorld.ts'
import { createWaterReflectionRuntime } from './waterReflectionRuntime.ts'
import { createVehicleRuntime } from './vehicleRuntime.ts'
import { createBattleMarkerHost } from './battleMarkerHost.ts'
import { createTreadRuntime } from './treadRuntime.ts'
import { createBattleRuntime } from './battleRuntime.ts'
import { createAnnotationScene } from './annotationScene.ts'
import { createLabelsRuntime } from './labelsRuntime.ts'
import { createCameraRuntime, CAMERA_GROUND_CLEARANCE } from './cameraRuntime.ts'
import { qualityFeatures } from './quality.js'
import { createPickReporter } from './pickReport.js'
import { createCameraTerrainClamp } from './cameraTerrainClamp.js'
import { createBaseMarkers } from './bases.js'
import { createSpawnMarkers } from './spawns.js'
import type { PlaybackHost as Host } from './sceneHost.js'
import { requireSceneValue } from './sceneHost.js'
import { createTrailingRefresh } from './resizeScheduler.ts'

export function installSceneAssembly(S: ReturnType<typeof installSessionRuntime>, ready: () => Host) {
  const bindings = {
    initScene,
    onResize,
    reportPick,
    teamColor,
    buildBases,
    clearBases,
    regroundBases,
    updateBases,
    buildSpawns,
    clearSpawns,
    regroundSpawns,
    refreshSpawnColors,
    applyCameraClamp,
    terrainHeightForCameraClamp,
    clampOrbitCameraToTerrain,
    clampCameraTarget,
  }
  const waterReflectionRefresh = createTrailingRefresh({
    run: () => {
      const host = ready()
      if (!host.renderer) return
      host.requestWaterReflectionRefresh()
      host.invalidate()
    },
  })

  const logicalViewport = new THREE.Vector2();
  const getViewportSize = () => {
    if (!S.renderer) return { x: S.container.clientWidth, y: S.container.clientHeight };
    S.renderer.getSize(logicalViewport);
    return logicalViewport;
  };

  function initScene() {
    const S = ready();
    const core = createSceneCore({
      container: S.container, qualityKey: S.QKEY, quality: S.Q, logdepth: S.LOGDEPTH, dynres: S.DYNRES, stencil: S.contactShadowCtl.wantsStencil(), debug: S.DEBUG,
      envTexture: S.mapWorld.envTexture(), envMultiplier: S.mapWorld.envMultiplier(),
      onResize: S.onResize, onPointerDown: S.cameraRuntime.onScenePointerDown, onPointerUp: S.cameraRuntime.onScenePointerUp,
      setFollow: (eid: number | null) => S.cameraRuntime.setFollow(eid),
    });
    S.scene = core.scene; S.camera = core.camera; S.renderer = core.renderer;
    applyViewComposition(S.camera, S.container.clientWidth, S.container.clientHeight);
    S.session.setContextAvailable(true);
    const lost = (event: Event) => {
      event.preventDefault();
      S.session.setContextAvailable(false);
    };
    const restored = () => { S.session.setContextAvailable(true); S.invalidate(); };
    const canvas = core.renderer.domElement;
    canvas.addEventListener('webglcontextlost', lost);
    canvas.addEventListener('webglcontextrestored', restored);
    S.detachContextEvents = () => {
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('webglcontextrestored', restored);
    };
    S.controls = core.controls; S.clock = core.clock; S.raycaster = core.raycaster;
    S.rendererCaps = core.rendererCaps;
    S.sizeObserver = core.sizeObserver;
    S.resizeScheduler = core.resizeScheduler;
    S.perfProbe?.attachRenderer?.(S.renderer);
    S.gpu?.attach(S.renderer);
    S.cameraRuntime.applyMobileTouchControls();
    S.hemiLight = core.hemiLight; S.sunLight = core.sunLight;
    S.dynResCtl = core.dynResCtl;
    S.annotationScene.attachListeners();
    S.cameraRuntime.attachListeners();
    if (S.cameraRuntime.cam() === 'free') S.cameraRuntime.flyLookApplyMode('free');
  }
  function onResize() {
    const S = ready();
    if (!S.renderer || !S.camera) return;
    const w = Math.max(1, Math.round(S.container.clientWidth));
    const h = Math.max(1, Math.round(S.container.clientHeight));
    applyViewComposition(S.camera, w, h);
    S.renderer.setSize(w, h);
    S.session?.resumeSettings();
    waterReflectionRefresh.schedule();
    S.invalidate();
  }
  const pickReporter = createPickReporter();
  const pickCtx = () => ({
    clock: S.T, vehicles: vehicles.getVehicles(), scenery: mapWorld.mapScenery(), terrainMesh: mapWorld.terrainMesh(), groundMesh: mapWorld.groundMesh(),
    destruct: mapWorld.destruct(), destructPickList: mapWorld.destructPickList(), meshOwner: mapWorld.meshOwner(), heightField: mapWorld.heightField(), heightMeta: mapWorld.heightMeta(),
    camera: requireSceneValue(S.camera, 'camera'), raycaster: requireSceneValue(S.raycaster, 'raycaster'), container: S.container, scene: requireSceneValue(S.scene, 'scene'), terrainSpan: mapWorld.terrainSpanOf(),
  });
  function reportPick(e: PointerEvent) { const S = ready(); S.pickReporter.reportPick(e, S.pickCtx()); }

  const mapWorld = createMapWorld({
    assetSignal: () => ready().session.assetSignal(),
    store: S.store,
    debug: S.DEBUG,
    perf: () => ready().perf,
    sessionEpoch: () => ready().session.sessionEpoch(),
    destroyed: () => S.destroyed,
    getData: () => S.DATA,
    quality: () => S.Q,
    grassInstanceBudget: () => qualityFeatures(S.QKEY).grass.instances,
    getScene: () => S.scene ?? null,
    getCamera: () => requireSceneValue(S.camera, 'camera'),
    getRenderer: () => S.renderer,
    getControls: () => S.controls ?? null,
    invalidate: S.invalidate,
    disposeObject3D,
    constrainFreeCameraAltitude: () => cameraRuntime.constrainFreeCameraAltitude(),
    regroundBases: bindings.regroundBases,
    regroundSpawns: bindings.regroundSpawns,
    rebuildAnnotationProjection: () => annotationScene.rebuildAnnotationProjection(),
    reprojectAnnotationHeights: () => annotationScene.reprojectAnnotationHeights(),
    scopedHiddenEid: () => cameraRuntime.scopedHiddenEid(),
    onTerrainReground: () => S.contactShadowCtl.handle()?.reground(),
    onLightingApplied: () => S.contactShadowCtl.handle()?.syncSun(),
    lightingTargets: () => ({ renderer: S.renderer, scene: S.scene ?? null, sunLight: S.sunLight, hemiLight: S.hemiLight, debug: S.DEBUG }),
    buildWorldCameraPlacement: (center) => {
      if (!S.camera || !S.controls) return;
      const { cx, cz, ext } = center;
      if (cameraRuntime.topViewOnLoad() || cameraRuntime.cam() !== 'free') {
        S.camera.position.set(cx, ext * 1.1, cz + ext * 1.2);
        S.controls.target.set(cx, 0, cz);
      }
      bindings.applyCameraClamp();
    },
  });

  const waterReflection = createWaterReflectionRuntime({
    deferTargetResize: waterReflectionRefresh.pending,
    getWaterMeshes: () => mapWorld.waterMeshes(),
    getWaterLevel: () => mapWorld.waterLevel(),
    getExcludedRoots: () => [
      mapWorld.grassRoot(),
      battle.fxRoot(),
      annotationScene.annotationRoot(),
      S.contactShadowCtl.handle()?.shadowRoot,
    ],
    getRefractionExcludedRoots: () => mapWorld.mapScenery()?.children.filter(root => root.userData.mapAmbientEffect === true),
    qualityKey: () => S.QKEY,
    debug: S.DEBUG,
  });
  const applyQualityFeatures = () => {
    waterReflection.apply();
    requestWaterReflectionRefresh();
    S.invalidate();
  };
  const requestWaterReflectionRefresh = () => waterReflection.requestRefresh();
  const vehicles = createVehicleRuntime({
    store: S.store,
    destroyed: () => S.destroyed,
    sessionGen: () => ready().session.sessionGen(),
    assetSignal: () => ready().session.assetSignal(),
    getScene: () => S.scene ?? null,
    getT: () => S.T,
    getData: () => S.DATA,
    quality: () => S.Q,
    teamColor: (v) => bindings.teamColor(v),
    classIconsVisible: () => labels.classIconsVisible(),
    showMarkerStatus: () => labels.showMarkerStatus(),
    invalidate: S.invalidate,
    onModelChanged: (eid) => cameraRuntime.refreshFollowMinDistance(eid),
    onGunEffectResolved: (path) => ready().battle.prepareMuzzle(path),
    visibleAt: (v, t) => S.visibleAt(v, t),
    sceneLifeAt: (v, t) => S.sceneLifeAt(v, t),
    replacedAt: (eid, t) => S.replacedAt(eid, t),
    sampleHeight: (x, z) => mapWorld.sampleHeight(x, z),
    treadAttachVehicle: (v) => tread.attachVehicle(v),
    disposeObject3D,
    poseGrid: S.POSE_GRID,
    visByEid: () => S.VIS_BY_EID,
    contactShadows: () => S.contactShadowCtl.handle(),
    scopedHiddenEid: () => cameraRuntime.scopedHiddenEid(),
    deferSecondaryAssets: true,
    get perfAdd() { return S.perfAddStage },
  });
  const battleMarkers = createBattleMarkerHost({
    getScene: () => requireSceneValue(S.scene, 'scene'),
    mapWorld,
    vehicles,
    visibleAt: (v, t) => S.visibleAt(v, t),
    replacedAt: (eid, t) => S.replacedAt(eid, t),
    getT: () => S.T,
    getData: () => S.DATA,
    invalidate: S.invalidate,
  });
  const tread = createTreadRuntime({
    store: S.store,
    assetSignal: () => ready().session.assetSignal(),
    quality: () => S.Q,
    getScene: () => S.scene ?? null,
    destroyed: () => S.destroyed,
    invalidate: S.invalidate,
    getT: () => S.T,
    getStart: () => S.START,
    getData: () => S.DATA,
    getVehicles: () => vehicles.getVehicles(),
    vehicles,
    visibleAt: (v, t) => S.visibleAt(v, t),
    heightAt: (x, z) => mapWorld.sampleHeight(x, z),
    heightFieldReady: () => !!mapWorld.heightField(),
  });

  const battle = createBattleRuntime({
    bindMuzzleFog: mapWorld.bindDynamicFog,
    getData: () => S.DATA,
    getT: () => S.T,
    getScene: () => S.scene ?? null,
    getCamera: () => requireSceneValue(S.camera, 'camera'),
    getViewportHeight: () => getViewportSize().y,
    debug: S.DEBUG,
    getVehicles: () => vehicles.getVehicles(),
    vehicles,
    sceneLifeAt: (v, t) => S.sceneLifeAt(v, t),
    colorUnknown: COLOR_UNKNOWN,
    tracerFriendly: TRACER_FRIENDLY,
    tracerEnemy: TRACER_ENEMY,
    invalidate: S.invalidate,
    deathTimesOf: (v) => S.deathTimesOf(v),
    qualityFx: () => S.Q.fx,
    getLabelOverlay: () => S.labelOverlay ?? null,
    invalidateLabels: () => labels.invalidateLabels(),
    assetSignal: () => ready().session.assetSignal(),
    deferGunfire: true,
  });

  const annotationScene = createAnnotationScene({
    container: S.container,
    debug: S.DEBUG,
    perfEnabled: () => !!ready().PERF,
    invalidate: S.invalidate,
    getScene: () => S.scene ?? null,
    getCamera: () => requireSceneValue(S.camera, 'camera'),
    getRaycaster: () => requireSceneValue(S.raycaster, 'raycaster'),
    getControls: () => S.controls ?? null,
    mapWorld,
    annotationSurfaceHeightAt: (x, z) => mapWorld.annotationSurfaceHeightAt(x, z),
    onAnnotationCommit: S.onAnnotationCommit,
    onAnnotationErase: S.onAnnotationErase,
  });

  const labels = createLabelsRuntime({
    store: S.store,
    assetSignal: () => ready().session.assetSignal(),
    getViewportSize,
    getCamera: () => requireSceneValue(S.camera, 'camera'),
    getRaycaster: () => requireSceneValue(S.raycaster, 'raycaster'),
    getData: () => S.DATA,
    getT: () => S.T,
    getVehicles: () => vehicles.getVehicles(),
    getSessionGen: () => ready().session.sessionGen(),
    getFollowEid: () => cameraRuntime.followEid(),
    get perfAdd() { return S.perfAddStage },
    deathAt: S.deathAt,
    hpAt: S.hpAt,
    visibleAt: S.visibleAt,
    visByEid: () => S.VIS_BY_EID,
    scopedHiddenEid: () => cameraRuntime.scopedHiddenEid(),
    sampleHeight: (x, z) => mapWorld.sampleHeight(x, z),
    heightField: () => mapWorld.heightField(),
    heightMeta: () => mapWorld.heightMeta(),
    mapScenery: () => mapWorld.mapScenery(),
    occlGrid: () => mapWorld.occlGrid(),
    transients: battle.transients,
    fxScale: () => battle.fxScale(),
    getLabelOverlay: () => S.labelOverlay ?? null,
    getMarkerLabelSources: () => battleMarkers.labelSources(),
    canonicalVehicles: () => S.store.playbackSession?.canonical?.dataset?.vehicles || [],
    moduleStatesAt: vehicles.moduleStatesAt,
    invalidate: S.invalidate,
  });

  function teamColor(v: { def: { team?: number | null } }) {
    const S = ready();
    return teamColorOf(v.def.team ?? 0, S.DATA?.meta.friendly_team ?? 0);
  }

  const bases = createBaseMarkers({
    getScene: () => requireSceneValue(S.scene, 'scene'), getCamera: () => requireSceneValue(S.camera, 'camera'),
    getData: () => S.DATA, getMapBases: () => mapWorld.mapBases(),
    store: S.store, groundY: (x, z) => mapWorld.groundY(x, z),
  });
  function buildBases() {
    const S = ready();
    if (S.session.sessionMode() === 'map') S.bases.buildStatic(S.MAP_BASES_KIND);
    else S.bases.build();
  }
  function clearBases() { ready().bases.clear(); }
  function regroundBases() { ready().bases.reground(); }
  function updateBases() { const S = ready(); S.bases.update(S.T); }

  const spawnMarkers = createSpawnMarkers({ getScene: () => requireSceneValue(S.scene, 'scene'), groundY: (x, z) => mapWorld.groundY(x, z) });
  function buildSpawns() { const S = ready(); S.spawnMarkers.build(S.session.sessionMode() === 'map' ? S.MAP_SPAWN_POINTS : null); }
  function clearSpawns() { ready().spawnMarkers.clear(); }
  function regroundSpawns() { ready().spawnMarkers.reground(); }
  function refreshSpawnColors() {
    const S = ready();
    if (S.session.sessionMode() !== 'map') return;
    S.spawnMarkers.refreshColors();
    S.invalidate();
  }

  const cameraTerrainClamp = createCameraTerrainClamp({
    getCamera: () => requireSceneValue(S.camera, 'camera'),
    getControls: () => S.controls ?? null,
    cameraDriven: () => cameraRuntime.cameraDriven(),
    getTerrainMesh: () => mapWorld.terrainMesh(),
    getHeightField: () => mapWorld.heightField(),
    getHeightMeta: () => mapWorld.heightMeta(),
    sampleRenderedTerrainHeight: (x, z) => mapWorld.sampleRenderedTerrainHeight(x, z),
    sampleHeight: (x, z) => mapWorld.sampleHeight(x, z),
    clearance: CAMERA_GROUND_CLEARANCE,
    getWorldCenter: () => mapWorld.worldCenter(),
    isFollowing: () => !!cameraRuntime.followEid(),
    followMinDistance: () => cameraRuntime.followMinDistance(),
  });
  function applyCameraClamp() { const S = ready(); S.cameraTerrainClamp.applyCameraClamp(S.mapWorld.worldCenter().ext); }
  function terrainHeightForCameraClamp(x: number, z: number) { return ready().cameraTerrainClamp.terrainHeightForCameraClamp(x, z); }
  function clampOrbitCameraToTerrain() { return ready().cameraTerrainClamp.clampOrbitCameraToTerrain(); }
  function clampCameraTarget() { ready().cameraTerrainClamp.clampCameraTarget(); }

  const cameraRuntime = createCameraRuntime({
    store: S.store,
    container: S.container,
    getViewportSize,
    debug: S.DEBUG,
    getCamera: () => requireSceneValue(S.camera, 'camera'),
    getRenderer: () => S.renderer,
    getControls: () => S.controls ?? null,
    getRaycaster: () => requireSceneValue(S.raycaster, 'raycaster'),
    getScene: () => requireSceneValue(S.scene, 'scene'),
    invalidate: S.invalidate,
    requestWaterReflectionRefresh,
    getT: () => S.T,
    getData: () => S.DATA,
    sessionEpoch: () => ready().session.sessionEpoch(),
    destroyed: () => S.destroyed,
    writeHud: S.writeHud,
    updateRoster: () => labels.updateRoster(),
    vehicles,
    mapWorld,
    annotationScene,
    deathAt: (v, t) => S.deathAt(v, t),
    deathTimesOf: (v) => S.deathTimesOf(v),
    gpu: () => ready().gpu,
    perfEnabled: () => !!ready().PERF,
    armorHighlightPref: () => S.ARMOR_HIGHLIGHT,
    recorderReticle: S.recorderReticle ?? null,
    reloadStateAt: (eid: number, t: number, size?: number) => ready().labels.reloadStateAt(eid, t, size),
    clampCameraTarget: bindings.clampCameraTarget,
    clampOrbitCameraToTerrain: bindings.clampOrbitCameraToTerrain,
    baseMinDistance: () => cameraTerrainClamp.baseMinDistance(),
    terrainHeightForCameraClamp: bindings.terrainHeightForCameraClamp,
    onVehicleSelect: S.onVehicleSelect ?? null,
    pickDebug: () => S.PICK_DEBUG,
    syncContactShadow: (v) => vehicles.syncContactShadow(v),
    getPickDownAt: () => S.pickDownAt,
    setPickDownAt: (p) => { S.pickDownAt = p; },
    reportPick: bindings.reportPick,
  });

  return Object.assign(S, bindings, {
    getViewportSize, pickReporter, pickCtx, mapWorld, waterReflection,
    applyQualityFeatures, requestWaterReflectionRefresh,
    cancelWaterReflectionRefresh: waterReflectionRefresh.cancel,
    vehicles, battleMarkers, tread,
    battle, annotationScene, labels, bases, spawnMarkers,
    cameraTerrainClamp, cameraRuntime,
  })
}
