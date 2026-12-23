import type { installRenderLoop } from './renderLoop.js'
import { battleEndTime } from '../battleEnd.js'
import { createSceneCheckpoints } from './sceneCheckpoints.js'
import { teamHpTotals } from '../teamHpTotals.js'
import { isPlaybackSpeed } from '../../composables/usePlaybackTransport.js'
import type { PlaybackHost as Host } from './sceneHost.js'
import { replayLab } from '../../testing/bridge.js'

export function installTransport(S: ReturnType<typeof installRenderLoop>, ready: () => Host) {
  const bindings = {
    writeHud,
    setPlaying,
    setPaused,
    battleRange,
    setBattleClock,
    rebuildMarkersWithIdentitySnapshot,
    seekTo,
    setSpeed,
  }

  const HUD_INTERVAL_MS = 100;
  function writeHud(force = false) {
    const S = ready();
    if (!S.DATA) return;
    const now = performance.now();
    if (!force && now - S.hudWrittenMs < S.HUD_INTERVAL_MS) return;
    S.hudWrittenMs = now;
    if (force) S.labels.publishLabels(true);
    Object.assign(S.store, teamHpTotals(
      S.vehicles.getVehicles().map(v => ({ team: v.def.team ?? 0, hp: S.hpAt(v, S.T), maxHp: v.def.max_hp ?? 0 })),
      S.DATA.meta.friendly_team,
    ));
    S.labels.updateRoster();
    S.store.time = S.T;
    S.store.recorderModeUnknown = S.cameraRuntime.recorderModeUnknown();
    S.store.recorderViewAvailable = S.cameraRuntime.recorderViewAvailable();
    const f = (S.T - S.START) / Math.max(0.001, S.END - S.START);
    if (!S.store.seeking) S.store.seekFrac = Math.round(f * 1000);
  }
  function setPlaying(p: boolean) {
    const S = ready();
    S.PLAYING = p;
    S.store.playing = p;
    if (!p) { S.writeHud(true); S.requestWaterReflectionRefresh(); }
    S.invalidate();
  }
  function setPaused(next: boolean) {
    const S = ready();
    const value = !!next;
    if (value === S.paused) return;
    S.paused = value;
    S.session.setHostActive(!value);
    if (S.paused) {
      if (S.perf) { S.perf.idle(); S.perf.interrupt('background'); }
      S.perfProbe.stopWatchdog();
      if (S.rafId) { cancelAnimationFrame(S.rafId); S.rafId = 0; }
    } else if (!S.destroyed) {
      S.perfProbe.perfStartWatchdog();
      if (S.clock) S.clock.getDelta();
      S.frameMeter.reset();
      if (!S.rafId) S.animate();
    }
  }
  function battleRange(): [number, number] {
    const S = ready();
    if (!S.DATA) return [S.START, S.END];
    const dataStart = S.DATA.meta.t_start;
    const dataEnd = Math.max(dataStart, battleEndTime(S.DATA));
    const clock = S.canonicalClock || S.sceneClock;
    if (!clock) return [dataStart, dataEnd];
    const streamEnd = Number(S.DATA.meta.duration) > dataStart ? Number(S.DATA.meta.duration) : dataEnd;
    const start = Math.min(Math.max(dataStart, clock.startRaw), streamEnd);
    const end = typeof clock.durationSec === 'number' && Number.isFinite(clock.durationSec) && clock.durationSec > 0
      ? Math.min(streamEnd, clock.startRaw + clock.durationSec) : dataEnd;
    return [start, Math.max(start, end)];
  }
  function canonicalIdentityFingerprint(S: Host): string | null {
    const canonical = (S.store.playbackSession as { canonical?: { entityStartsByAccount?: Map<number, Map<number, number | null>> | null; clock?: { startRaw?: number | null } | null } | null } | null)?.canonical
    const starts = canonical?.entityStartsByAccount
    return canonical && starts
      ? JSON.stringify([canonical.clock?.startRaw ?? null,
        [...starts].map(([account, perEntity]) => [account, [...perEntity]])
          .sort(([a], [b]) => (a as number) - (b as number))])
      : null
  }
  function rebuildMarkersWithIdentitySnapshot() {
    const S = ready();
    S.markersIdentitySnapshot = canonicalIdentityFingerprint(S)
    S.battleMarkers?.buildMarkers()
  }
  function setBattleClock(clock: { startRaw: number; durationSec?: number | null } | null) {
    const S = ready();
    S.canonicalClock = clock && Number.isFinite(clock.startRaw) ? { startRaw: clock.startRaw, durationSec: clock.durationSec } : null;
    if (!S.DATA) return;
    const [start, end] = S.battleRange();
    const changed = start !== S.START || end !== S.END;
    S.START = start; S.END = end;
    if (changed) replayLab?.timeline(S);
    S.battle.transients.resyncBursts(S.T);
    S.store.startTime = S.START;
    S.store.duration = S.END;
    const identityChanged = canonicalIdentityFingerprint(S) !== S.markersIdentitySnapshot;
    if (identityChanged) rebuildMarkersWithIdentitySnapshot();
    const t = Math.max(S.START, Math.min(S.END, S.T));
    if (t !== S.T) S.seekTo(t);
    else {
      for (const v of S.vehicles.getVehicles()) S.vehicles.applyPose(v);
      if (identityChanged) S.battleMarkers?.update(S.T);
    }
    if (S.PLAYING && S.T >= S.END) S.setPlaying(false);
    S.writeHud(true);
    S.requestWaterReflectionRefresh();
    S.invalidate();
  }
  const sessions = new WeakMap<object, ReturnType<typeof createSceneCheckpoints>>();
  const empty: never[] = [];
  function seekTo(t: number) {
    const S = ready();
    const data = S.DATA;
    if (!data || !Number.isFinite(t)) return;
    let sample = sessions.get(data);
    if (!sample) { sample = createSceneCheckpoints(); sessions.set(data, sample); }
    const frame = sample({
      shots: data.shots, kills: data.kills ?? empty, vehicles: data.vehicles, periods: data.periods ?? empty,
      destruction: S.mapWorld.destruct()?.states ?? empty, ...S.battle.transients.sources(),
    }, Math.max(S.START, Math.min(S.END, t)));
    S.T = frame.time;
    replayLab?.seek(S);
    S.battle.clearEffects();
    S.battle.resetShotsTo(frame.shotPtr);
    S.battle.transients.rewind(S.T, frame);
    S.battle.restoreShots(frame.shots);
    S.labels.rebuildFeed(frame.kills);
    S.labels.resetScore(frame);
    S.restoreWorld(frame);
    S.winnerShown = false; S.store.banner = null;
    S.vehicles.markSeekSnap();
    S.tick();
    S.vehicles.clearSnap();
    S.battle.restoreMuzzles();
    S.writeHud(true);
    S.requestWaterReflectionRefresh();
    S.invalidate();
  }
  function setSpeed(s: number) {
    if (!isPlaybackSpeed(s)) return;
    const S = ready();
    if (S.SPEED !== s && S.perf) S.perf.interrupt('speed-change');
    S.SPEED = s; S.store.speed = s;
  }

  return Object.assign(S, bindings, {
    HUD_INTERVAL_MS,
  })
}
