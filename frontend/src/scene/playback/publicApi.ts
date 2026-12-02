import { foliageClip } from '../sceneryMaterials.js'
import { QUALITY_PRESETS } from './quality.js'
import { persistBoolPref } from './preferences.ts'
import { renderSettingsLocked, type ApplyResult, type RenderSettingsPatch, type RenderTarget } from './renderSettings.ts'
import type { PlaybackHost } from './sceneHost.js'
import type { AnnotationInteractionConfig } from './annotationScene.js'

type ApiHost = Pick<PlaybackHost,
  | 'store' | 'session' | 'stageReloadReplay' | 'DATA' | 'T' | 'START' | 'END' | 'PLAYING'
  | 'setPaused' | 'setPlaying' | 'setSpeed' | 'setBattleClock' | 'seekTo'
  | 'camera' | 'renderer' | 'cameraRuntime' | 'perf' | 'perfProbe' | 'gpu'
  | 'Q' | 'ARMOR_HIGHLIGHT' | 'applyRenderSettings' | 'setQuality' | 'requestWaterReflectionRefresh'
  | 'annotationScene' | 'battleMarkers' | 'labels' | 'tread' | 'vehicles'
  | 'MAP_BASES_KIND' | 'MAP_SPAWN_POINTS' | 'buildBases' | 'buildSpawns' | 'refreshSpawnColors'
  | 'destroyed' | 'viewPaused' | 'rafId' | 'invalidate' | 'teardownSession' | 'disposeCore'
>

export function createPlaybackApi(S: ApiHost) {
  const locked = () => renderSettingsLocked(S.store.settingsPhase)
  return {
    loadData: S.session.loadData,
    loadMapOnly: S.session.loadMapOnly,
    setMapBasesKind(kind: unknown) {
      S.MAP_BASES_KIND = (kind === 'supremacy' || kind === 'assault') ? kind : null;
      if (S.session.sessionMode() === 'map' && S.store.mapReady) {
        S.buildBases();
        S.invalidate();
      }
    },
    setMapSpawns(points: ApiHost['MAP_SPAWN_POINTS']) {
      S.MAP_SPAWN_POINTS = Array.isArray(points) ? points : null;
      if (S.session.sessionMode() === 'map' && S.store.mapReady) {
        S.buildSpawns();
        S.invalidate();
      }
    },
    refreshSpawnColors() {
      S.refreshSpawnColors();
    },
    reset() {
      if (S.perf) { S.perf.interrupt('session-reset'); S.perf.beginSession(); S.session.clearReadySession(); S.perf.setIdentity({ replayDigest: null }); }
      S.session.invalidateLoadingTokens();
      S.teardownSession();
      S.setPlaying(false);
      S.store.hasData = false;
      S.store.mapReady = false;
      S.store.loading = false;
      S.store.assetStage = false;
      S.store.assetProgress = null;
      S.store.assetIssues = [];
      S.store.assetDegraded = false;
      S.store.err = '';
      S.store.scoreFriend = 0;
      S.store.scoreEnemy = 0;
      S.store.mapName = '';
      S.store.mapKey = null;
      S.store.startTime = 0;
      S.store.duration = 0;
      S.store.time = 0;
      S.store.seekFrac = 0;
      S.invalidate();
    },
    togglePlay: () => !locked() && S.setPlaying(!S.PLAYING),
    setPlaying: (playing: boolean) => { if (!locked()) S.setPlaying(playing) },
    setAnnotations: (annotations: unknown) => S.annotationScene.setAnnotations(annotations),
    setAnnotationInteraction: (config: AnnotationInteractionConfig = {}) => S.annotationScene.setAnnotationInteraction(config),
    setAnnotationsVisible: (visible: boolean) => S.annotationScene.setAnnotationsVisible(visible),
    setSpeed: (speed: number) => { if (!locked()) S.setSpeed(speed) },
    setFlySpeed: (n: number) => S.cameraRuntime.setFlySpeed(n),
    flyTick: (dt: number, pressed: Set<string>) => !locked() && S.cameraRuntime.flyTick(dt, pressed),
    invalidate: S.invalidate,
    settleCamera: () => { S.requestWaterReflectionRefresh(); S.invalidate(); },
    seekFraction: (frac: number) => { if (!locked() && S.DATA) S.seekTo(S.START + frac * (S.END - S.START)); },
    seekTime: (t: number) => { if (!locked() && S.DATA) S.seekTo(t); },
    seekBy: (delta: number) => { if (!locked() && S.DATA) S.seekTo(S.T + delta); },
    setBattleClock: S.setBattleClock,
    setCam: (mode: string) => !locked() && S.cameraRuntime.setCam(mode),
    cameraDistanceState: () => S.cameraRuntime.cameraDistanceState(),
    setCameraDistance: (v: number) => !locked() && S.cameraRuntime.setCameraDistance(v),
    setMobileTouch: (enabled: boolean) => S.cameraRuntime.setMobileTouch(enabled),
    setFollow: (eid: number | null) => !locked() && S.cameraRuntime.setFollow(eid),
    setBattleMarkers: (on: boolean) => {
      S.battleMarkers?.setEnabled(!!on);
      S.battleMarkers?.update(S.T);
      S.invalidate();
    },
    setGlb: (on: boolean) => { if (locked()) return; if (!S.Q.forceGlb && (S.Q.allowGlb || !on)) S.vehicles.applyGlbToggle(on); S.requestWaterReflectionRefresh(); S.invalidate(); },
    setTreadMarks: (on: boolean) => {
      if (locked()) return
      S.store.treadOn = !!on;
      S.tread.updateTrails();
      S.invalidate();
    },
    setLabelPrefs: (prefs: { enabled?: boolean; lastKnown?: boolean; classIcons?: boolean; showStatus?: boolean; showPlayerName?: boolean; showTankName?: boolean; showHp?: boolean; showReload?: boolean } | null | undefined = {}) => {
      const enabled = !prefs || prefs.enabled !== false;
      S.store.labelsOn = enabled;
      const lastKnownOn = prefs?.lastKnown !== false;
      const lastKnownChanged = S.store.lastKnownOn !== lastKnownOn;
      S.store.lastKnownOn = lastKnownOn;
      S.labels.setClassIcons(prefs?.classIcons === true);
      S.labels.setShowMarkerStatus(prefs?.showStatus !== false);
      for (const v of S.vehicles.getVehicles()) {
        S.vehicles.setLowPoly(v, !v.glb);
        S.vehicles.applyDetachedTurrets(v);
        if (v.glb) v.glb.visible = v.group.visible && !S.labels.classIconsVisible();
        S.vehicles.syncContactShadow(v);
      }
      if (lastKnownChanged) for (const v of S.vehicles.getVehicles()) S.vehicles.applyPose(v);
      S.labels.setLabelPrefs();
      if (S.renderer && S.camera) S.labels.updateLabels();
      S.requestWaterReflectionRefresh();
    },
    setLogdepth: (on: boolean) => S.applyRenderSettings({ logdepth: on }),
    setDynres: (on: boolean) => S.applyRenderSettings({ dynres: on }),
    setArmorHighlight: (on: boolean) => {
      if (S.perf && S.ARMOR_HIGHLIGHT !== !!on) S.perf.interrupt('armor-setting-change');
      S.ARMOR_HIGHLIGHT = !!on;
      persistBoolPref('pb_armor_highlight', on);
      S.store.armorHighlight = !!on;
      if (!S.ARMOR_HIGHLIGHT) {
        S.cameraRuntime.releaseArmorHighlightRenderTargets();
      } else if (S.cameraRuntime.cam() === 'recorder' && S.renderer && S.camera) {
        S.cameraRuntime.prewarmArmorHighlight(S.camera);
      }
      S.invalidate();
    },
    setContactShadows: (on: boolean) => S.applyRenderSettings({ contactShadows: on }),
    setQuality: S.setQuality,
    applyRenderSettings: (patch: RenderSettingsPatch): Promise<ApplyResult> => S.applyRenderSettings(patch),
    pendingSettings: (): RenderTarget | undefined => S.session.pendingSettings(),
    discardLoadingSettings: (): void => S.session.discardLoadingSettings(),
    retrySettings: (): Promise<ApplyResult> => S.session.retrySettings(),
    async reloadAfterSettingsFailure() {
      if (!S.stageReloadReplay || S.store.settingsPhase !== 'failed') return
      const epoch = S.session.sessionEpoch()
      const isCurrent = () => !S.destroyed && epoch === S.session.sessionEpoch() && S.store.settingsPhase === 'failed'
      try { await S.stageReloadReplay(S.store.contactShadowsPref, isCurrent) } catch { return }
      if (isCurrent()) location.reload()
    },
    setPaused(value: boolean) {
      S.viewPaused = value
      if (locked()) { S.session.resumeSettings(); return }
      S.setPaused(value)
    },
    qualityPresets: QUALITY_PRESETS,
    destroy() {
      S.destroyed = true;
      foliageClip.value = 0;
      S.cameraRuntime.flyLookApplyMode('follow');
      S.session.invalidateForDestroy();
      S.store.loading = false;
      S.store.assetStage = false;
      S.store.assetProgress = null;
      S.store.assetIssues = [];
      S.store.assetDegraded = false;
      cancelAnimationFrame(S.rafId);
      S.teardownSession();
      S.disposeCore();
      S.perfProbe.dispose();
      S.gpu?.dispose();
    },
  };
}
