import * as THREE from 'three'
import type { PerspectiveCamera, Scene } from 'three'
import { pathPointsOf, pointAtInto, legArcEnds, arcAtTime, pointAtArcInto } from '../shotPath.js'
import type { Vec3Tuple } from '../shotPath.js'
import { impactKind } from '../impactKind.js'
import { TRACER_STREAK_M, createBattleFx, muzzleTipOf, trailOpacityAt } from '../battleFx.js'
import { FLASH_MS, FLOAT_DMG_MS, GHOST_MS } from '../../utils/battlePlayback.js'
import { shotHistory, shotLegEnds, trailEnd } from './shotHistory.js'
import { createGunfireAudio } from './gunfireAudio.js'
import { createAuthoredMuzzle } from './authoredMuzzle.js'
import { createTransientFeedback3d } from './transientFeedback3d.js'
import type { TransientFeedback3d, TransientLabelOverlay } from './transientFeedback3d.js'
import type { RuntimeVehicle } from './vehicleRuntime.js'
import type { DestroyedLifeEvidence } from '../tankDestroyedVisual.js'
import type { AgentPlaybackShot } from '../../api/agent-replay-facets.js'

export interface BattleRuntimeData {
  shots: AgentPlaybackShot[]
  vehicles: Array<{ eid: number; team: number }>
  meta: { friendly_team: number }
  [key: string]: unknown
}

export interface BattleRuntimeDeps {
  getData(): BattleRuntimeData | null
  getT(): number
  playing?(): boolean
  muzzleVisibleAt?(v: RuntimeVehicle, time: number): boolean
  getScene(): Scene | null
  getCamera(): PerspectiveCamera
  getViewportHeight(): number
  debug: boolean
  getVehicles(): RuntimeVehicle[]
  vehicles: {
    poseGlbRig(v: RuntimeVehicle, t: number, pos: THREE.Vector3): void
    posAt(v: RuntimeVehicle, t: number, out: THREE.Vector3): THREE.Vector3
    vehicleByEid(eid: number): RuntimeVehicle | undefined
  }
  sceneLifeAt(v: RuntimeVehicle, t: number): DestroyedLifeEvidence | null
  colorUnknown: number
  tracerFriendly: number
  tracerEnemy: number
  invalidate(): void
  deathTimesOf(v: RuntimeVehicle): number[]
  qualityFx(): Parameters<typeof createBattleFx>[0]
  getLabelOverlay(): TransientLabelOverlay | null
  invalidateLabels(): void
  bindMuzzleFog?(root: THREE.Object3D): void
  assetSignal?(): AbortSignal | undefined
  deferGunfire?: boolean
}

export interface BattleRuntimeHandle {
  advanceShotsTo(t: number): void
  resetShotPtr(): void
  resetShotsTo(index: number): void
  flushMuzzles(): void
  updateTracers(): void
  updateBattleFx(): void
  advanceWreckClock(dt: number): void
  isActive(): boolean
  clearEffects(): void
  ensureBattleFx(): ReturnType<typeof createBattleFx>
  transients: TransientFeedback3d
  fxScale(): number
  fxRoot(): THREE.Object3D | null
  tracerCount(): number
  trajLineCount(): number
  fxStats(): { impacts: number; bursts: number } | null
  prepareGunfire(defs: readonly { tank_id?: number | null, gun_local?: unknown, config_idx?: unknown }[]): void
  onFirstFrameReady?(): void
  updateGunfire(): void
  prepareMuzzle(path: string): void
  restoreShots(time: number): void
  restoreMuzzles(): void
  readonly muzzleRoot: THREE.Group
  dispose(): void
}

export function teamTracerColor(
  t: number | null | undefined,
  ft: number | null | undefined,
  colors: { unknown: number; friendly: number; enemy: number },
): number {
  if ((t !== 1 && t !== 2) || (ft !== 1 && ft !== 2)) return colors.unknown;
  return t === ft ? colors.friendly : colors.enemy;
}
export function createBattleRuntime(deps: BattleRuntimeDeps): BattleRuntimeHandle {
  const tracerColors = { unknown: deps.colorUnknown, friendly: deps.tracerFriendly, enemy: deps.tracerEnemy };
  const gunfire = createGunfireAudio({
    getCamera: deps.getCamera,
    getVehicleDef: (shot) => deps.vehicles.vehicleByEid(shot.shooter_eid)?.def ?? null,
    assetSignal: deps.assetSignal,
  });
  let deferredGunfireDefs: readonly { tank_id?: number | null, gun_local?: unknown, config_idx?: unknown }[] | null = null;
  let firstFrameReady = !deps.deferGunfire;
  const tracers: TracerRuntime[] = [];
  const pendingMuzzles: PendingMuzzle[] = [];
  const authoredMuzzle = createAuthoredMuzzle(deps.getScene, deps.invalidate, deps.bindMuzzleFog);
  const FX_SCALE = 2;
  let battleFx: ReturnType<typeof createBattleFx> | null = null;
  function ensureBattleFx() {
    if (!battleFx) {
      battleFx = createBattleFx(deps.qualityFx());
      deps.getScene()?.add(battleFx.root);
      if (deps.debug) debugWindow.__battleFx = battleFx;
    }
    return battleFx;
  }
  let wreckClock = 0;
  let visibleWreckSmoke = false;
  const trajLines: TrajLine[] = [];

  interface TracerRuntime {
    mesh: ReturnType<ReturnType<typeof createBattleFx>['takeRibbon']>;
    points: Vec3Tuple[];
    legEnds: number[];
    arcEnds: number[];
    t0: number; t1: number;
    shot: AgentPlaybackShot; color: number; seed: number;
    impactPos: THREE.Vector3; dir: THREE.Vector3; out: THREE.Vector3 | null;
    head: THREE.Vector3; hit: boolean; s0: number; inBarrel: boolean;
  }
  interface TrajLine {
    mesh: ReturnType<ReturnType<typeof createBattleFx>['takeRibbon']>;
    a: THREE.Vector3; b: THREE.Vector3; len: number;
    start: number; end: number; t1: number; color: number; s0: number;
  }
  interface PendingMuzzle {
    eid: number; tFire: number;
    from: THREE.Vector3; dir: THREE.Vector3; seed: number;
    tracer: TracerRuntime; firstTrail: TrajLine | null; restored: boolean;
  }

  function spawnShot(s: AgentPlaybackShot, seed: number, restoredEnds?: number[]) {
    const color = shotTeamColor(s);
    const fx = ensureBattleFx();
    const pts3: Vec3Tuple[] = pathPointsOf(s).map(([x, y, z]) => [-x, y, z]);
    const restored = restoredEnds !== undefined;
    const legEnds = restoredEnds ?? shotLegEnds(s);
    const t1 = legEnds[legEnds.length - 1];
    const from = new THREE.Vector3().fromArray(pts3[0]);
    const impactPos = new THREE.Vector3().fromArray(pts3[1]);
    const dir = impactPos.clone().sub(from);
    if (dir.lengthSq() > 1e-8) dir.normalize(); else dir.set(0, 0, 1);
    const out = pts3.length > 2 ? new THREE.Vector3().fromArray(pts3[2]).sub(impactPos) : null;
    const tracer: TracerRuntime = { mesh: fx.takeRibbon('tracer'), points: pts3, legEnds, arcEnds: legArcEnds(pts3),
      t0: s.t_fire, t1, shot: s, color, seed, impactPos, dir, out, head: from.clone(), hit: restored && deps.getT() >= legEnds[0],
      s0: 0, inBarrel: false };
    tracers.push(tracer);
    if (!restored) gunfire.onShot(s, from);
    let firstTrail: TrajLine | null = null;
    for (let k = 0; k + 1 < pts3.length; k++) {
      const a = new THREE.Vector3().fromArray(pts3[k]);
      const b = new THREE.Vector3().fromArray(pts3[k + 1]);
      const len = a.distanceTo(b);
      if (!(len > 1e-3)) continue;
      const mesh = fx.takeRibbon('trail');
      mesh.visible = false;
      const tl: TrajLine = { mesh, a, b, len, start: k === 0 ? s.t_fire : legEnds[k - 1], end: legEnds[k], t1, color, s0: 0 };
      trajLines.push(tl);
      if (k === 0) firstTrail = tl;
    }
    pendingMuzzles.push({ eid: s.shooter_eid, tFire: s.t_fire, from, dir, seed, tracer, firstTrail, restored });
  }
  const _muzzleTip = new THREE.Vector3(), _firePos = new THREE.Vector3();
  const authoredPoint = new THREE.Vector3(), authoredForward = new THREE.Vector3(), authoredUp = new THREE.Vector3();
  let hasAuthoredPose = false;
  function muzzleAt(v: RuntimeVehicle | undefined, t: number, from: THREE.Vector3, dir: THREE.Vector3) {
    hasAuthoredPose = false;
    // The host has already posed the vehicle at the target time. Its visible
    // flags cannot tell us whether the shooter was visible when it fired.
    const visible = v?.glb && (deps.muzzleVisibleAt?.(v, t) ?? (v.group.visible && v.glb.visible));
    const parts = visible ? v.glbParts : null;
    if (v && parts) {
      deps.vehicles.poseGlbRig(v, t, deps.vehicles.posAt(v, t, _firePos));
      v.glb!.updateMatrixWorld(true);
      const parent = parts.gunNodes[0]?.parent;
      if (parent && v.muzzlePoint) {
        authoredPoint.fromArray(v.muzzlePoint).applyMatrix4(parts.poseG).applyMatrix4(parent.matrixWorld);
        authoredForward.set(0, 1, 0).transformDirection(parts.poseG).transformDirection(parent.matrixWorld);
        authoredUp.set(0, 0, 1).transformDirection(parts.poseG).transformDirection(parent.matrixWorld);
        hasAuthoredPose = true;
      }
    }
    const at = muzzleTipOf(parts ? parts.gunNodes : null, from, dir, _muzzleTip);
    if (v && parts) {
      deps.vehicles.poseGlbRig(v, deps.getT(), v.group.position);
      v.glb!.updateMatrixWorld(true);
    }
    return at;
  }

  function flushMuzzles() {
    for (const m of pendingMuzzles) {
      const v = deps.vehicles.vehicleByEid(m.eid);
      const at = muzzleAt(v, m.tFire, m.from, m.dir);
      const s0 = Math.min(at.distanceTo(m.from), m.tracer.arcEnds[0] || 0);
      m.tracer.s0 = s0;
      if (m.firstTrail) m.firstTrail.s0 = s0;
      // Restored ribbons still need the muzzle cutoff. Authored particles
      // are sampled by restoreMuzzles, never retrigger wall-clock flashes.
      if (m.restored) continue;
      const authored = v?.gunEffect && hasAuthoredPose && authoredMuzzle.spawn(
        v.gunEffect, m.seed, m.tFire, deps.getT(), authoredPoint, authoredForward, authoredUp);
      if (!authored) battleFx!.spawnMuzzle(at, m.dir, performance.now(), m.seed);
    }
    pendingMuzzles.length = 0;
  }
  function shotTeamColor(s: AgentPlaybackShot) {
    const data = deps.getData();
    if (!data) return tracerColors.unknown;
    const d = data.vehicles.find((x) => x.eid === s.shooter_eid);
    return teamTracerColor(d ? d.team : 0, data.meta.friendly_team, tracerColors);
  }
  function spawnImpact(tr: TracerRuntime) {
    const kind = impactKind(tr.shot);
    if (!kind) return;
    battleFx!.spawnImpact(kind, tr.impactPos, tr.dir, tr.out, performance.now(), tr.seed);
  }

  const _tpA = new THREE.Vector3(), _tpB = new THREE.Vector3();
  function updateTracers() {
    const T = deps.getT();
    for (let i = tracers.length - 1; i >= 0; i--) {
      const tr = tracers[i];
      if (T < tr.t0) continue;
      pointAtInto(tr.points, tr.legEnds, T, tr.t0, _tpA);
      const sHead = arcAtTime(tr.points, tr.legEnds, tr.arcEnds, T, tr.t0);
      tr.inBarrel = sHead <= tr.s0;
      tr.mesh.visible = !tr.inBarrel;
      pointAtArcInto(tr.points, tr.arcEnds, Math.max(sHead - TRACER_STREAK_M, tr.s0), _tpB);
      battleFx!.setTracer(tr.mesh, _tpB, _tpA, tr.color);
      tr.head.copy(_tpA);
      if (!tr.hit && T >= tr.legEnds[0]) { tr.hit = true; spawnImpact(tr); }
      if (T >= tr.t1) {
        battleFx!.giveRibbon(tr.mesh);
        tracers.splice(i, 1);
      }
    }
    for (let i = trajLines.length - 1; i >= 0; i--) {
      const tl = trajLines[i];
      // Use the same absolute boundary as the queue even when subtraction
      // would leave a tiny positive opacity at the exact expiry tick.
      const opacity = T >= trailEnd(tl.t1) ? 0 : trailOpacityAt(T - tl.t1);
      if (opacity <= 0) {
        battleFx!.giveRibbon(tl.mesh);
        trajLines.splice(i, 1); continue;
      }
      const f = tl.end > tl.start ? Math.min(1, (T - tl.start) / (tl.end - tl.start)) : 1;
      const f0 = Math.min(1, tl.s0 / tl.len);
      tl.mesh.visible = T >= tl.start && f > f0;
      if (!tl.mesh.visible) continue;
      battleFx!.setTrail(tl.mesh, _tpA.copy(tl.a).lerp(tl.b, f0), _tpB.copy(tl.a).lerp(tl.b, f), tl.color, opacity);
    }
  }

  function updateBattleFx() {
    authoredMuzzle.update(deps.getT());
    visibleWreckSmoke = false;
    if (!battleFx) return;
    battleFx.frame(performance.now(), deps.getCamera(), deps.getViewportHeight(), emitReplayFx);
  }
  interface ReplayFxEmitter {
    headGlow(pos: THREE.Vector3, hex: number): void
    wreck(x: number, y: number, z: number, yaw: number, since: number, phase: number, seed: number): void
  }
  function emitReplayFx(emit: ReplayFxEmitter) {
    const T = deps.getT();
    for (const tr of tracers) if (T >= tr.t0 && !tr.inBarrel) emit.headGlow(tr.head, tr.color);
    if (!battleFx!.budget.wreckSmoke) return;
    for (const v of deps.getVehicles()) {
      if (!v.group.visible) continue;
      const life = deps.sceneLifeAt(v, T);
      if (life?.lifeState !== 'DESTROYED') continue;
      const knownAt = life.destroyedKnownAtSec;
      const since = Number.isFinite(knownAt) ? T - knownAt! : Infinity;
      const p = v.group.position;
      visibleWreckSmoke = true;
      emit.wreck(p.x, p.y, p.z, v.group.rotation.y, since, wreckClock, v.def.eid);
    }
  }

  function spawnBurst(eid: number) {
    const v = deps.vehicles.vehicleByEid(eid);
    if (!v || !v.group.visible) return;
    ensureBattleFx().spawnBurst(v.group.position, performance.now(), eid);
  }

  const transients = createTransientFeedback3d({
    getData: () => deps.getData(),
    getVehicles: () => deps.getVehicles(),
    deathTimesOf: (v) => deps.deathTimesOf(v),
    getLabelOverlay: () => deps.getLabelOverlay(),
    getBattleFx: () => battleFx,
    invalidateLabels: () => deps.invalidateLabels(),
    invalidate: () => deps.invalidate(),
    scale: FX_SCALE,
    floatDmgMs: FLOAT_DMG_MS,
    ghostMs: GHOST_MS,
    flashMs: FLASH_MS,
    onBurst: (eid) => spawnBurst(eid),
  });

  function clearEffects() {
    visibleWreckSmoke = false;
    for (const tr of tracers) battleFx!.giveRibbon(tr.mesh);
    tracers.length = 0;
    for (const tl of trajLines) battleFx!.giveRibbon(tl.mesh);
    trajLines.length = 0;
    pendingMuzzles.length = 0;
    authoredMuzzle.clear();
    transients.clear();
  }

  function dispose() {
    clearEffects();
    battleFx?.dispose();
    battleFx = null;
    history = undefined;
    gunfire.dispose();
    authoredMuzzle.dispose();
    if (deps.debug) delete debugWindow.__battleFx;
  }

  let shotPtr = 0;
  let history: { shots: AgentPlaybackShot[]; sample: ReturnType<typeof shotHistory> } | undefined;
  function restoreShots(time: number) {
    const shots = deps.getData()?.shots;
    if (!shots) return;
    if (history?.shots !== shots) history = { shots, sample: shotHistory(shots) };
    for (const [index, ends] of history.sample(time)) spawnShot(shots[index], index, ends);
  }

  const seekFrom = new THREE.Vector3(), seekDirection = new THREE.Vector3();
  function restoreMuzzle(shot: AgentPlaybackShot, cursor: number, now: number) {
    const v = deps.vehicles.vehicleByEid(shot.shooter_eid);
    if (!v?.gunEffect || !authoredMuzzle.canSpawn(v.gunEffect, now - shot.t_fire)) return;
    const [from, to] = pathPointsOf(shot);
    seekFrom.set(-from[0], from[1], from[2]);
    seekDirection.set(-to[0], to[1], to[2]).sub(seekFrom).normalize();
    if (seekDirection.lengthSq() === 0) seekDirection.set(0, 0, 1);
    muzzleAt(v, shot.t_fire, seekFrom, seekDirection);
    if (hasAuthoredPose) authoredMuzzle.spawn(
      v.gunEffect, cursor, shot.t_fire, now, authoredPoint, authoredForward, authoredUp);
  }

  function restoreMuzzles() {
    const shots = deps.getData()?.shots;
    if (!shots) return;
    const now = deps.getT();
    const start = now - authoredMuzzle.maxDuration();
    for (let cursor = shotPtr - 1; cursor >= 0 && shots[cursor].t_fire > start; cursor--) {
      restoreMuzzle(shots[cursor], cursor, now);
    }
  }

  return {
    advanceShotsTo(t: number) {
      const shots = deps.getData()?.shots;
      if (!shots) return;
      while (shotPtr < shots.length && shots[shotPtr].t_fire <= t) { spawnShot(shots[shotPtr], shotPtr); shotPtr++; }
    },
    resetShotPtr() { shotPtr = 0; history = undefined; },
    resetShotsTo(index: number) { shotPtr = index; gunfire.invalidatePending(); },
    flushMuzzles,
    updateTracers,
    updateBattleFx,
    advanceWreckClock(dt: number) { wreckClock += dt; },
    isActive() {
      // A paused seek can leave a ribbon on screen. It needs no new frame
      // until time or the camera moves, unlike wall-clock combat feedback.
      if (tracers.length && deps.playing?.() !== false) return true;
      return visibleWreckSmoke || !!battleFx?.active() || transients.hasActive();
    },
    clearEffects,
    ensureBattleFx,
    transients,
    fxScale: () => FX_SCALE,
    fxRoot: () => battleFx?.root ?? null,
    tracerCount: () => tracers.length,
    trajLineCount: () => trajLines.length,
    fxStats() { return battleFx ? battleFx.stats() : null; },
    prepareGunfire: (defs) => {
      if (deps.deferGunfire && !firstFrameReady) {
        deferredGunfireDefs = defs;
        return;
      }
      gunfire.prepare(defs, deps.assetSignal?.());
    },
    onFirstFrameReady() {
      firstFrameReady = true;
      if (deferredGunfireDefs) {
        const defs = deferredGunfireDefs;
        deferredGunfireDefs = null;
        gunfire.prepare(defs, deps.assetSignal?.());
      }
    },
    updateGunfire: () => gunfire.update(),
    prepareMuzzle: (path) => authoredMuzzle.prepare(path, restoreMuzzles),
    restoreShots,
    restoreMuzzles,
    muzzleRoot: authoredMuzzle.root,
    dispose() {
      deferredGunfireDefs = null;
      firstFrameReady = !deps.deferGunfire;
      dispose();
    },
  };
}

const debugWindow = (typeof window !== 'undefined' ? window : {}) as Window & { __battleFx?: unknown };
