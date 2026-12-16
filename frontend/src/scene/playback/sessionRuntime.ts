import type { installPerfProbe } from './renderLoop.js'
import type { installTransport } from './transport.js'
import { createDynRes } from '../dynRes.js'
import { foliageClip } from '../sceneryMaterials.js'
import { disposeObject3D } from '../materialDispose.js'
import { visibilitySpansByEid } from '../../replay-local/pose/vehiclePose.js'
import { resolveReplayClock } from '../../replay-local/canonical/facts'
import { createSessionLifecycle } from './sessionLifecycle.ts'
import { installDebugProbes } from './debugProbes.ts'
import { disposeSunShadow } from './sunShadow.js'
import type { PlaybackHost as Host } from './sceneHost.js'
import { requireSceneValue } from './sceneHost.js'
import type { SessionLifecycleDeps } from './sessionLifecycle.ts'

function clearSessionDebugGlobals(debug: boolean) {
  if (!debug || typeof window === 'undefined') return
  const dbg = window as Window & { __terrain?: unknown }
  delete dbg.__waterMats
  delete dbg.__destructDebug
  delete dbg.__terrain
  delete dbg.__grass
  delete dbg.__pbV
  delete dbg.__ambient
}

export function installSessionRuntime(S: ReturnType<typeof installTransport>, ready: () => Host) {
  const bindings = {
    teardownSession,
    disposeCore,
    ensureRenderer,
    prepareSessionCamera,
    publishSessionData,
    publishMapOnlyData,
    prepareResolvers,
    resetSessionCursors,
  }

  function teardownSession(keepPresentation = false) {
    const S = ready();
    S.session.bumpSessionGen();
    if (!keepPresentation) {
      S.session.setSessionMode('replay')
      S.MAP_BASES_KIND = null
      S.MAP_SPAWN_POINTS = null
      S.store.mapReady = false
      S.cameraRuntime.resetSessionState()
      S.store.recorderCameraStatus = 'idle'
      S.store.recorderViewAvailable = false
      S.store.recorderModeUnknown = false
    }
    S.contactShadowCtl.dispose()
    foliageClip.value = 0
    S.mapWorld.resetMapLighting();
    S.battle.dispose();
    S.pickReporter.dispose({ scene: S.scene, disposeObject3D });
    S.cancelWaterReflectionRefresh?.();
    S.waterReflection.dispose();
    S.mapParticleDepth.dispose();
    disposeSunShadow(S.sunLight);
    S.mapWorld.dispose();
    if (!keepPresentation) S.annotationScene.clearSessionProjection();
    S.clearBases();
    S.store.baseViews = [];
    S.clearSpawns();
    S.tread.dispose();
    S.vehicles.dispose();
    S.vehicleLife.reset();
    S.battleMarkers?.clear();
    S.markersIdentitySnapshot = null;
    S.gpu?.poll?.();
    S.renderer?.renderLists?.dispose?.();
    clearSessionDebugGlobals(S.DEBUG);
    if (keepPresentation) return
    S.labels.resetSessionState();
    S.DATA = null;
    S.VIS_BY_EID = new Map();
    S.POSE_GRID.tStart = 0;
    S.POSE_GRID.samples = 0;
    S.store.playbackSession = null;
    S.store.hasData = false;
    S.T = 0; S.battle.resetShotPtr(); S.labels.resetCursors();
    S.winnerShown = false;
    S.cameraRuntime.resetFollow(); S.followAnchor = null;
    S.store.killfeed = [];
    S.store.banner = null;
    S.store.pointsFriend = null; S.store.pointsEnemy = null;
    S.store.scoreFriend = 0; S.store.scoreEnemy = 0;
    S.store.hpFriend = 0; S.store.hpFriendMax = 0; S.store.hpEnemy = 0; S.store.hpEnemyMax = 0;
    S.store.hpFriendPct = 100; S.store.hpEnemyPct = 100;
    S.store.friendlyTeam = null;
    S.store.roster.team1 = [];
    S.store.roster.team2 = [];
    S.store.roster.unknown = [];
    S.labels.resetRoster();
  }

  function disposeCore() {
    const S = ready();
    S.annotationScene.cancelAnnotationGesture()
    S.annotationScene.restoreTouches()
    S.annotationScene.detach()
    S.cameraRuntime.detachListeners()
    S.cameraRuntime.releaseCore()
    S.annotationScene.dispose(!S.destroyed)
    S.perfProbe?.attachRenderer(null)
    S.detachContextEvents?.()
    S.detachContextEvents = undefined
    S.gpu?.detach()
    S.cancelWaterReflectionRefresh?.()
    ;(S.vehicles as { disposeCacheAll?: () => void }).disposeCacheAll?.()
    S.sizeObserver?.disconnect()
    if (S.resizeScheduler) removeEventListener('resize', S.resizeScheduler.schedule)
    S.resizeScheduler?.dispose()
    const renderer = S.renderer
    if (renderer) {
      renderer.domElement.removeEventListener('pointerdown', S.cameraRuntime.onScenePointerDown)
      renderer.domElement.removeEventListener('pointerup', S.cameraRuntime.onScenePointerUp)
      S.controls?.dispose()
      disposeSunShadow(S.sunLight)
      S.sunLight?.shadow?.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
      renderer.domElement.remove()
    }
    Object.assign(S, { renderer: null, rendererCaps: null, scene: undefined, camera: undefined,
      controls: undefined, clock: undefined, raycaster: undefined, hemiLight: null, sunLight: null,
      sizeObserver: null, resizeScheduler: null, dynResCtl: null })
    clearSessionDebugGlobals(S.DEBUG)
    if (S.DEBUG && S.destroyed) {
      delete (window as Window & { __waterReflection?: unknown }).__waterReflection
    }
    if (S.DEBUG && window.__renderer === renderer) {
      delete window.__renderer; delete window.__scene; delete window.__camera; delete window.__controls
      delete window.__pbV; delete window.__threeCamera; delete window.__renderInfo; delete window.__cameraInfo
      delete window.__debugView; delete window.__rows; delete window.__forceFrame; delete window.__setFollow
      delete window.__destructStage; delete window.__gdbg; delete window.__battleFx; delete window.__destructDebug; delete window.__waterCoast
    }
  }

  function ensureRenderer(replaceLostContext = false) {
    const S = ready();
    const caps = S.rendererCaps
    let restoreView: (() => void) | undefined
    if (caps && (replaceLostContext || S.renderer?.getContext?.()?.isContextLost?.() || caps.qualityKey !== S.QKEY || caps.logdepth !== S.LOGDEPTH
      || caps.stencil !== S.contactShadowCtl.wantsStencil())) {
      restoreView = S.cameraRuntime.captureView()
      S.disposeCore()
    }
    if (!S.renderer) {
      try {
        S.initScene()
        restoreView?.()
      } catch (error) { S.disposeCore(); throw error }
    }
    if (!S.renderer || !S.rendererCaps || !S.scene || !S.camera || !S.controls) throw new Error("Playback renderer initialization failed")
    S.syncSunShadow();
    if (S.DEBUG) installDebugProbes({ renderer: S.renderer, scene: S.scene, camera: S.camera, controls: S.controls, cameraRuntime: S.cameraRuntime })
    if (S.rendererCaps.dynres !== S.DYNRES) {
      const cap = Math.min(devicePixelRatio, S.Q.maxDpr)
      S.renderer.setPixelRatio(cap)
      S.onResize()
      S.dynResCtl = S.DYNRES && cap > 1 ? createDynRes({ ceilDpr: cap }) : null
      S.rendererCaps.dynres = S.DYNRES
    }
  }
  function prepareSessionCamera() { ready().cameraRuntime.prepareSessionCamera(); }
  function publishSessionData(...[data, playbackSession]: Parameters<SessionLifecycleDeps['publishSessionData']>) {
    const S = ready();
    S.DATA = data;
    S.VIS_BY_EID = visibilitySpansByEid(data.visibility);
    S.POSE_GRID.tStart = data.meta.t_start;
    S.POSE_GRID.samples = data.meta.samples;
    S.store.playbackSession = playbackSession;
    S.battle.prepareGunfire(data.vehicles || []);
  }
  function publishMapOnlyData(mapId: number, mapName: string) {
    const S = ready();
    S.DATA = {
      meta: { map_id: mapId || 0, map_name: mapName || '', t_start: 0, friendly_team: 1, duration: 0 },
      vehicles: [],
      shots: [],
      periods: [],
      destructible_events: [],
    };
    S.VIS_BY_EID = visibilitySpansByEid(undefined);
    S.POSE_GRID.tStart = 0;
    S.POSE_GRID.samples = 0;
    S.store.playbackSession = null;
    S.battleMarkers?.clear();
  }
  function prepareResolvers() { ready().labels.prepareResolvers(); }
  function resetSessionCursors() { const S = ready(); S.battle.resetShotPtr(); S.labels.resetCursors(); }

  return Object.assign(S, bindings)
}

export function createPlaybackSession(S: ReturnType<typeof installPerfProbe>) {
  const session = createSessionLifecycle({
    store: S.store,
    destroyed: () => S.destroyed,
    perf: () => S.perf,
    teardownSession: S.teardownSession,
    settings: {
      confirmed: S.confirmedSettings, resolve: S.resolveSettings, configure: S.configureRenderer,
      commit: S.commitSettings, disposeCore: S.disposeCore,
      refreshLive: () => { S.ensureRenderer(); S.invalidate() },
      capture() {
        const time = S.T, playing = S.PLAYING, speed = S.SPEED
        const restoreCamera = S.cameraRuntime.captureView()
        const anchor = S.followAnchor?.clone()
        return { playing, restore() {
          if (session.sessionMode() === 'replay') {
            S.battle.prepareGunfire(S.DATA?.vehicles || [])
            S.setSpeed(speed)
            S.seekTo(time)
          }
          restoreCamera()
          S.followAnchor = anchor
          S.annotationScene.rebuildAnnotationProjection()
          S.requestWaterReflectionRefresh()
        } }
      },
      freeze: () => { S.setPaused(true); S.PLAYING = false },
      thaw: () => S.setPaused(!!S.viewPaused),
      drawable: () => !S.viewPaused && S.container.clientWidth > 0 && S.container.clientHeight > 0,
      prepareHandoff: () => {
        const request = S.restoreSeek?.()
        if (!request) return
        if (request.speed !== undefined) S.setSpeed(request.speed)
        S.seekTo(request.sec)
        return request
      },
      draw: () => {
        if (!S.renderer || !S.camera || !S.scene || S.renderer.getContext().isContextLost()) throw new Error('WebGL context lost')
        if (S.cameraRuntime.cam() === 'recorder') S.cameraRuntime.driveRecorderCamera(0)
        S.renderer.render(S.scene, S.camera)
      },
      recorderPending: () => S.store.recorderCameraStatus === 'loading',
    },
    publishSessionData: S.publishSessionData,
    publishMapOnlyData: S.publishMapOnlyData,
    ensureRenderer: S.ensureRenderer,
    battleRange: S.battleRange,
    publishSceneClock: () => { if (S.DATA) S.sceneClock = resolveReplayClock(S.DATA.periods || [], null, S.DATA.meta.duration); },
    clearCanonicalClock: () => { S.canonicalClock = null; },
    prepareSessionCamera: S.prepareSessionCamera,
    setMapKey: (key) => S.mapWorld.setMapKey(key),
    getGlbOn: () => S.vehicles.glbOn(),
    buildWorld: () => S.mapWorld.buildWorld(),
    setCam: (mode) => S.cameraRuntime.setCam(mode),
    clampCameraTarget: S.clampCameraTarget,
    constrainFreeCameraAltitude: () => S.cameraRuntime.constrainFreeCameraAltitude(),
    loadMapImage: (signal, onProgress) => S.mapWorld.loadMapImage(signal, onProgress),
    buildBases: S.buildBases,
    buildSpawns: S.buildSpawns,
    buildVehicles: () => S.vehicles.buildVehicles(),
    setupContactShadows: () => S.contactShadowCtl.setup(),
    applyGlbToggle: (on, signal, onProgress) => S.vehicles.applyGlbToggle(on, signal, onProgress),
    buildRoster: () => S.labels.buildRoster(),
    buildMarkers: () => S.rebuildMarkersWithIdentitySnapshot(),
    prepareResolvers: S.prepareResolvers,
    prewarmShaders: S.prewarmShaders,
    setPlaying: S.setPlaying,
    tick: S.tick,
    writeHud: S.writeHud,
    invalidate: S.invalidate,
    requestWaterReflectionRefresh: S.requestWaterReflectionRefresh,
    loadRecorderCamera: (source, epoch) => S.cameraRuntime.loadRecorderCamera(source, epoch),
    transients: S.battle.transients,
    setClockRange: (start, end) => { S.START = start; S.END = end; },
    setTime: (t) => { S.T = t; },
    debug: S.DEBUG,
    exposeVehicles: () => { window.__pbV = S.vehicles.getVehicles(); },
    data: () => requireSceneValue(S.DATA, 'session data'),
    topViewOnLoad: () => S.cameraRuntime.topViewOnLoad(),
    cam: () => S.cameraRuntime.cam(),
    forceGlb: () => !!S.Q.forceGlb,
    resetSessionCursors: S.resetSessionCursors,
    onFirstFrameReady: () => {
      (S.vehicles as { onFirstFrameReady?: () => void }).onFirstFrameReady?.();
      (S.battle as { onFirstFrameReady?: () => void }).onFirstFrameReady?.();
    },
  });

  return Object.assign(S, {
    session,
  })
}
