import * as THREE from 'three'
import { cloneDetachedTurret } from '../glbRig.js'
import { collectGlbParts } from './glbParts.js'
import { resolveExactMountedConfig, type TankJsonLike } from '../reloadBar.js'
import { applyTankDestroyedVisual, destroyedVisualAmount, disposeTankDestroyedVisual, prepareTankDestroyedVisual } from '../tankDestroyedVisual.js'
import { spanStartAt } from '../trackInterp.js'
import { sampleVehiclePoseGame, type VehiclePoseGame } from '../../replay-local/pose/vehiclePose.js'
import { lastKnownPoseAt, replacedBySuccessorAt } from './lastKnown.js'
import { measureShadowFootprint } from './tankContactShadows.js'
import { anyAbortSignal } from './abortSignal.js'
import { SCOPED_HIDDEN_LAYER } from './cameraRuntime.js'
import { ASSET_CONCURRENCY, mapLimit } from './util.js'
import { createTrailState } from '../treadMarks.js'
import { createVehicleModelAssets } from './vehicleModelAssets.js'
import { createVehicleModelPose } from './vehicleModelPose.js'
import { gunRecoilProfile, shotTimesByVehicle } from './gunRecoil.js'
import { mountedGunEffect, muzzlePoint } from './gunEffectAssets.js'
import { attachTrackDamage } from './trackDamageModel.js'
import { componentStateTimeline } from './componentStateTimeline.js'
import { moduleCrewStatesAt, moduleCrewTransitionOf } from '../../utils/battlePlaybackLoadoutV2.js'
import { trackSide } from '../../utils/shotComponentDamage.js'
import type { ModuleCrewTransition } from '../../types/playback-v2.js'
import type { GlbCacheEntry, RuntimeVehicle, VehicleRuntimeDeps, VehicleRuntimeHandle } from './vehicleRuntimeTypes.js'
export type {
  DetachedTurret, DetachedTurretTrack, GlbCacheEntry, RuntimeVehicle, RuntimeVehicleDef,
  SuspensionJson, SuspensionParts, SuspensionSide, SuspensionTrackPart, SuspensionWheelPart,
  TickPose, TreadRuntimeParams, VehicleRuntimeData, VehicleRuntimeDeps, VehicleRuntimeHandle,
} from './vehicleRuntimeTypes.js'

const LAST_KNOWN_PROXY_Y = 0.42
type ContactShadowsWithDetach = { detachModel?: (owner: object) => void } | null
type DisposeObject3DFn = (root: unknown, released?: Set<object>) => void
export type VehicleRuntimeCreateDeps = VehicleRuntimeDeps & { deferSecondaryAssets?: boolean }
export type VehicleRuntimeFullHandle = VehicleRuntimeHandle & {
  onFirstFrameReady(): void
  disposeCacheAll(): void
}

export function createVehicleRuntime(deps: VehicleRuntimeCreateDeps): VehicleRuntimeFullHandle {
  let V: RuntimeVehicle[] = [];
  let glbOn = false;
  let toggleController: AbortController | null = null;
  let firstFrameReady = false;
  const deferredSecondary: Array<() => void | Promise<void>> = [];
  const wrapPi = (a: number) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };

  const poseOf = (v: RuntimeVehicle, t: number) => sampleVehiclePoseGame(
    v.def, deps.poseGrid, t, _poseOut, deps.visByEid().get(v.def.eid) ?? v.def.coverage,
  );
  const _poseOut: VehiclePoseGame = {
    x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, turretAbs: 0, turretRel: 0, gunPitch: 0,
  };
  function poseStash(v: RuntimeVehicle, t: number) {
    const s = v.tickPose || (v.tickPose = { t: NaN, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, turretAbs: 0, gunPitch: 0 });
    if (s.t !== t) {
      const p = poseOf(v, t);
      s.t = t;
      s.x = p.x; s.y = p.y; s.z = p.z;
      s.yaw = p.yaw; s.pitch = p.pitch; s.roll = p.roll;
      s.turretAbs = p.turretAbs; s.gunPitch = p.gunPitch;
    }
    return s;
  }
  function posAt(v: RuntimeVehicle, t: number, out: THREE.Vector3) {
    const p = poseStash(v, t);
    out.set(-p.x, p.y, p.z);
    return out;
  }
  function yawAt(v: RuntimeVehicle, t: number) { return poseStash(v, t).yaw; }
  function hullPitchAt(v: RuntimeVehicle, t: number) { return poseStash(v, t).pitch; }
  function turretAbsAt(v: RuntimeVehicle, t: number) { return poseStash(v, t).turretAbs; }
  function gunPitchAt(v: RuntimeVehicle, t: number) { return poseStash(v, t).gunPitch; }
  const rollAt = (v: RuntimeVehicle, t: number) => poseStash(v, t).roll;

  function runOrDeferSecondary(task: () => void | Promise<void>) {
    if (deps.deferSecondaryAssets && !firstFrameReady) deferredSecondary.push(task);
    else void task();
  }

  function onFirstFrameReady() {
    if (firstFrameReady) return;
    firstFrameReady = true;
    const tasks = deferredSecondary.splice(0);
    if (!tasks.length) return;
    const gen = deps.sessionGen();
    const session = capture();
    const stopped = () => gen !== deps.sessionGen() || deps.destroyed() || session.controller.signal.aborted;
    void mapLimit(tasks, 4, async (task) => {
      if (!stopped()) await task();
    }, stopped);
  }

  function moduleStatesAt(v: RuntimeVehicle, t: number) {
    if (!v.moduleTimeline?.length
      || !deps.visibleAt(v, t) || deps.sceneLifeAt(v, t)?.lifeState === 'DESTROYED') return []
    const coverage = deps.visByEid().get(v.def.eid) ?? v.def.coverage
    const span = coverage ? spanStartAt(coverage, t) : -Infinity
    if (span === null) return []
    let start = span
    for (const time of v.def.resurrection_times ?? []) {
      if (Number.isFinite(time) && time <= t && time > start) start = time
    }
    return moduleCrewStatesAt(v.moduleTimeline, t, start)
  }

  function buildVehicles() {
    const data = deps.getData();
    const scene = deps.getScene();
    if (!data || !scene) return;
    deferredSecondary.length = 0;
    firstFrameReady = false;
    const hullProfile = new THREE.Shape();
    hullProfile.moveTo(-1.6, -3.1); hullProfile.lineTo(1.6, -3.1);
    hullProfile.lineTo(1.6, 1.15); hullProfile.lineTo(0, 3.1);
    hullProfile.lineTo(-1.6, 1.15); hullProfile.closePath();
    const hullGeo = new THREE.ExtrudeGeometry(hullProfile, { depth: 1.05, bevelEnabled: false });
    hullGeo.rotateX(Math.PI / 2); hullGeo.translate(0, 1.45, 0);
    const trackGeo = new THREE.BoxGeometry(3.6, 0.75, 6.5);
    const turretGeo = new THREE.BoxGeometry(2.35, 0.85, 3.3);
    const gunGeo = new THREE.CylinderGeometry(0.14, 0.18, 5.4, 8);
    const grilleGeo = new THREE.BoxGeometry(2.0, 0.4, 0.5);
    const fireTimes = shotTimesByVehicle(data.shots ?? [])
    const moduleTimelines = new Map<number, ModuleCrewTransition[]>()
    for (const event of data.module_crew_states ?? []) {
      const transition = moduleCrewTransitionOf(event, event.clock)
      if (!transition) continue
      const timeline = moduleTimelines.get(event.vehicle_eid) ?? []
      timeline.push(transition)
      moduleTimelines.set(event.vehicle_eid, timeline)
    }
    for (const def of data.vehicles) {
      const moduleTimeline = componentStateTimeline(def.eid, moduleTimelines.get(def.eid) ?? [], data)
      const color = deps.teamColor({ def });
      const g = new THREE.Group(); g.userData.eid = def.eid;
      const hull = new THREE.Mesh(hullGeo, new THREE.MeshLambertMaterial({ color }));
      const tracks = new THREE.Mesh(trackGeo, new THREE.MeshLambertMaterial({ color: 0x333a44 })); tracks.position.y = 0.42;
      const grille = new THREE.Mesh(grilleGeo, new THREE.MeshLambertMaterial({ color: 0x272e38 })); grille.position.set(0, 1.62, -2.8);
      const turretG = new THREE.Group(); turretG.position.y = 1.85;
      const turret = new THREE.Mesh(turretGeo, new THREE.MeshLambertMaterial({ color: new THREE.Color(color).multiplyScalar(1.15) }));
      turret.position.z = -0.25;
      const gunPivot = new THREE.Group(); gunPivot.position.set(0, 0.05, 1.5);
      const gun = new THREE.Mesh(gunGeo, new THREE.MeshLambertMaterial({ color: 0x59636f }));
      gun.rotation.x = Math.PI / 2; gun.position.z = 2.4;
      gunPivot.add(gun); turretG.add(turret); turretG.add(gunPivot);
      const hullG = new THREE.Group(); hullG.name = '__hullGroup';
      hullG.add(hull); hullG.add(grille); hullG.add(turretG);
      g.add(tracks); g.add(hullG);
      if (def.is_author) {
        const ring = new THREE.Mesh(new THREE.RingGeometry(3.6, 4.3, 32),
          new THREE.MeshBasicMaterial({ color: 0xe8b23c, side: THREE.DoubleSide, transparent: true,
                                        opacity: .85, toneMapped: false }));
        ring.rotation.x = -Math.PI / 2; ring.position.y = 0.06;
        ring.userData.keepWithGlb = true;
        g.add(ring);
      }
      const lastKnownProxy = new THREE.Mesh(trackGeo, new THREE.MeshLambertMaterial({
        color, transparent: true, opacity: 0.35, depthWrite: false,
      }));
      lastKnownProxy.visible = false;
      scene.add(lastKnownProxy);
      const v: RuntimeVehicle = { def, group: g, turretG, gunPivot, meshHull: hull, hullGroup: hullG,
        moduleTimeline, gunFireTimes: fireTimes.get(def.eid),
        detachedTurrets: [], proxyVisual: null, glbVisual: null,
        labelAnchor: new THREE.Vector3(), lastKnownPose: null, lastKnownAt: NaN, lastReplaced: false, lastKnownProxy,
        trail: { L: createTrailState(), R: createTrailState(), builtT: -Infinity }, tread: null, treadMesh: null };
      v.detachedTurrets = (data.detached_turrets || []).filter(track => track.vehicle_eid === def.eid).map(track => {
        const root = new THREE.Group(); root.userData.eid = def.eid;
        const proxy = turretG.clone();
        proxy.position.set(0, 0, 0); proxy.quaternion.identity();
        proxy.children[1].rotation.x = -gunPitchAt(v, track.pose_kf.t[0]);
        root.add(proxy); root.visible = false; scene.add(root);
        return { track, root, proxy, proxyVisual: prepareTankDestroyedVisual(proxy), glb: null, glbVisual: null };
      });
      v.proxyVisual = prepareTankDestroyedVisual(g, { cloneMaterials: false });
      if (deps.quality().treadMarks) deps.treadAttachVehicle(v);
      scene.add(g);
      V.push(v);
      setLowPoly(v, true);
    }
  }

  const { loadGlb, loadTrackDamage, loadGunEffects, capture, resetSessionCache, disposeCache, reportIssue, counts } = createVehicleModelAssets(deps)
  const { collectSuspensionParts, applyDetachedTurrets, poseGlb, poseGlbRig, glbGunWorld, frameTiming, markSeekSnap, clearSnap } = createVehicleModelPose(deps, { yawAt, hullPitchAt, turretAbsAt, gunPitchAt, rollAt, wrapPi })

  function detachVehicleGlb(v: RuntimeVehicle, scene: THREE.Scene | null): boolean {
    const hadGlb = !!v.glb;
    if (!v.glb) return false;
    (deps.contactShadows() as ContactShadowsWithDetach)?.detachModel?.(v);
    for (const head of v.detachedTurrets) {
      if (head.glb) head.root.remove(head.glb);
      disposeTankDestroyedVisual(head.glbVisual);
      head.glb = null; head.glbVisual = null;
    }
    scene?.remove(v.glb);
    disposeTankDestroyedVisual(v.glbVisual);
    v.glbVisual = null;
    disposeTankDestroyedVisual(v.trackDamageVisual);
    v.trackDamageVisual = null;
    if (v.suspParts?.disposables) {
      for (const g of v.suspParts.disposables) g.dispose();
    }
    v.glb = null; v.glbParts = null; v.suspParts = null;
    v.applyTrackDamage = null;
    return hadGlb;
  }

  function mountVehicleGlb(
    v: RuntimeVehicle,
    loaded: GlbCacheEntry,
    scene: THREE.Scene,
    cache: ReturnType<typeof capture>,
    toggle: AbortController,
    sessionSignal: AbortSignal | undefined,
    gen: number,
  ) {
    const inst = loaded.template.clone();
    inst.scale.setScalar(1);
    const mounted = resolveExactMountedConfig(v.def, loaded.sd as TankJsonLike | null);
    let parts: ReturnType<typeof collectGlbParts>;
    try {
      if (!mounted) {
        throw new Error("replay vehicle " + v.def.eid + ": missing or ambiguous client loadout (turret_local="
          + (v.def.turret_local ?? "?") + ", gun_local=" + (v.def.gun_local ?? "?") + ")");
      }
      parts = collectGlbParts(inst, loaded.sd, mounted);
    } catch (error) {
      reportIssue(v.def.tank_id, "incomplete", error);
      return;
    }
    if (!parts) {
      console.warn('[playback] GLB 部位不全，保留代理车 tank_id=' + v.def.tank_id);
      reportIssue(v.def.tank_id, 'incomplete', 'Incomplete GLB rig');
      return;
    }
    const hasTrackFailure = v.moduleTimeline?.some(item =>
      item.state === 'CRITICAL_DISABLED' && trackSide(item.component) !== null);
    v.glb = inst;
    v.glbParts = parts;
    v.tankData = loaded.sd;
    v.suspParts = collectSuspensionParts(inst, loaded.susp, v.def.tank_id);
    v.def.suspReaction = loaded.susp ? loaded.susp.wheels_reaction_speed ?? null : null;
    const shadows = deps.contactShadows();
    shadows?.setFootprint(v, measureShadowFootprint(inst));
    shadows?.attachModel(v, inst);
    v.glb.visible = v.group.visible && !deps.classIconsVisible();
    scene.add(v.glb);
    for (const head of v.detachedTurrets) {
      head.glb = cloneDetachedTurret(inst, parts, gunPitchAt(v, head.track.pose_kf.t[0]));
      head.glbVisual = prepareTankDestroyedVisual(head.glb);
      head.root.add(head.glb);
    }
    v.glbVisual = prepareTankDestroyedVisual(v.glb);
    applyPose(v);
    deps.onModelChanged?.(v.def.eid);
    deps.invalidate();
    const bgStale = () => cache.controller.signal.aborted || toggle.signal.aborted
      || Boolean(sessionSignal?.aborted) || gen !== deps.sessionGen() || deps.destroyed() || !glbOn || v.glb !== inst;
    runOrDeferSecondary(() => {
      if (bgStale()) return;
      const bg = anyAbortSignal([cache.controller.signal, toggle.signal, sessionSignal]);
      return loadGunEffects(cache, bg.signal).finally(() => bg.dispose()).then(index => {
        if (!index || bgStale()) return;
        const exact = resolveExactMountedConfig(v.def, loaded.sd as TankJsonLike);
        const gun = exact && parts.gunNodes.find(node => /^gun_\d+$/.test(node.name));
        const authored = index.vehicles[v.def.tank_id];
        v.gunRecoil = gunRecoilProfile(gun && authored?.recoil?.[gun.name]);
        v.muzzlePoint = muzzlePoint(gun && authored?.muzzles?.[gun.name]);
        v.gunEffect = mountedGunEffect(index, v.def.tank_id,
          v.def.turret_local ?? exact?.turret_local, v.def.gun_local ?? exact?.gun_local);
        if (v.gunEffect) deps.onGunEffectResolved?.(v.gunEffect);
        applyPose(v);
        deps.invalidate();
      });
    });
    if (hasTrackFailure) {
      // Optional sidecar: intact GLB mounts immediately; attach only if this exact instance is still live.
      runOrDeferSecondary(() => {
        if (bgStale() || v.applyTrackDamage) return;
        const bg = anyAbortSignal([cache.controller.signal, toggle.signal, sessionSignal]);
        void loadTrackDamage(v.def.tank_id, cache, bg.signal).finally(() => bg.dispose()).then(trackDamage => {
          if (!trackDamage || bgStale() || v.applyTrackDamage) return;
          const alternate = trackDamage.clone();
          const applyTrackDamage = attachTrackDamage(inst, alternate);
          if (!applyTrackDamage) return;
          if (deps.scopedHiddenEid?.() === v.def.eid) {
            alternate.traverse((node) => { node.layers.set(SCOPED_HIDDEN_LAYER); });
          }
          v.applyTrackDamage = applyTrackDamage;
          v.trackDamageVisual = prepareTankDestroyedVisual(alternate);
          applyTrackDamage(moduleStatesAt(v, deps.getT()));
          applyTankDestroyedVisual(v.trackDamageVisual,
            destroyedVisualAmount(deps.sceneLifeAt(v, deps.getT()), deps.getT()));
          deps.invalidate();
        });
      });
    }
  }

  async function applyGlbToggle(on: boolean, parentSignal?: AbortSignal, onProgress?: () => void) {
    const gen = deps.sessionGen();
    toggleController?.abort();
    toggleController = null;
    glbOn = on;
    deps.store.glbOn = on;
    const scene = deps.getScene();
    if (on) {
      if (!scene) return;
      const cache = capture();
      const toggle = new AbortController();
      toggleController = toggle;
      const deadline = new AbortController();
      const sessionSignal = parentSignal ?? deps.assetSignal?.();
      const linked = anyAbortSignal([cache.controller.signal, toggle.signal, deadline.signal, sessionSignal]);
      const signal = linked.signal;
      const stale = () => cache.controller.signal.aborted || toggle.signal.aborted
        || Boolean(sessionSignal?.aborted) || gen !== deps.sessionGen() || deps.destroyed() || !glbOn;
      const stopped = () => signal.aborted || stale();
      const budget = 120_000;
      let lastProgress = performance.now();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const checkProgress = () => {
        const remaining = budget - (performance.now() - lastProgress);
        if (remaining > 0) timer = setTimeout(checkProgress, remaining);
        else deadline.abort(new DOMException('Vehicle assets timed out', 'TimeoutError'));
      };
      const progress = () => { if (!stopped()) { lastProgress = performance.now(); onProgress?.(); } };
      if (!parentSignal) timer = setTimeout(checkProgress, budget);
      try {
        const byTank = new Map<number, RuntimeVehicle[]>();
        for (const v of V) {
          if (!(v.def.tank_id > 0)) continue;
          const group = byTank.get(v.def.tank_id);
          if (group) group.push(v);
          else byTank.set(v.def.tank_id, [v]);
        }
        await mapLimit([...byTank.entries()], ASSET_CONCURRENCY, async ([tankId, group]) => {
          if (stopped()) return;
          const need = group.filter(v => !v.glb);
          if (need.length) {
            const loaded = await loadGlb(tankId, cache, signal, progress);
            if (stopped()) return;
            progress();
            if (loaded && glbOn) {
              for (const v of need) {
                if (stopped()) return;
                if (!v.glb) mountVehicleGlb(v, loaded, scene, cache, toggle, sessionSignal, gen);
              }
            }
          }
          for (const v of group) if (v.glb) setLowPoly(v, false);
        }, stopped);
        if (deadline.signal.aborted && !cache.controller.signal.aborted && !toggle.signal.aborted && gen === deps.sessionGen()) {
          for (const v of V) if (v.def.tank_id > 0 && !v.glb) reportIssue(v.def.tank_id, 'timeout', deadline.signal.reason);
        }
      } finally {
        clearTimeout(timer);
        linked.dispose();
        if (toggleController === toggle && !glbOn) toggleController = null;
      }
    } else {
      for (const v of V) {
        const hadGlb = detachVehicleGlb(v, scene);
        setLowPoly(v, true);
        applyDetachedTurrets(v);
        if (hadGlb) deps.onModelChanged?.(v.def.eid);
      }
    }
  }
  function setLowPoly(v: RuntimeVehicle, show: boolean) {
    for (const c of v.group.children) {
      c.visible = c.userData.keepWithGlb ? deps.showMarkerStatus() : show && !deps.classIconsVisible();
    }
    if (v.meshHull) v.meshHull.visible = show && !deps.classIconsVisible();
  }

  const tmpV = new THREE.Vector3();

  function applyPose(v: RuntimeVehicle) {
    const perf = deps.perfAdd
    const poseStarted = perf ? performance.now() : 0
    applyDetachedTurrets(v);
    const T = deps.getT();
    const life = deps.sceneLifeAt(v, T);
    const dead = life?.lifeState === 'DESTROYED';
    const amount = destroyedVisualAmount(life, T);
    applyTankDestroyedVisual(v.proxyVisual, amount);
    applyTankDestroyedVisual(v.glbVisual, amount);
    applyTankDestroyedVisual(v.trackDamageVisual, amount);
    const vis = deps.visibleAt(v, T) || dead;
    v.group.visible = vis;
    if (v.glb) v.glb.visible = vis && !deps.classIconsVisible();
    if (!vis) {
      const spansOfForIdentity = (eid: number) => deps.visByEid().get(eid)
        ?? deps.getData()?.vehicles.find((o) => o.eid === eid)?.coverage;
      const successorStarted = perf ? performance.now() : 0;
      const replacedNow = deps.replacedAt
        ? deps.replacedAt(v.def.eid, T) === true
        : deps.getData()
          ? replacedBySuccessorAt(deps.getData()!.vehicles, spansOfForIdentity, v.def.eid, T)
          : false;
      if (perf) deps.perfAdd!('vehicleSuccessorCheckMs', performance.now() - successorStarted, 1);
      if (v.lastKnownAt !== T || v.lastReplaced !== replacedNow) {
        const resolveStarted = perf ? performance.now() : 0;
        v.lastKnownAt = T; v.lastReplaced = replacedNow;
        v.lastKnownPose = replacedNow
          ? null
          : lastKnownPoseAt(
            deps.visByEid().get(v.def.eid) ?? v.def.coverage, T, v.def.pos, deps.poseGrid.tStart);
        if (perf) deps.perfAdd!('vehicleLastKnownResolveMs', performance.now() - resolveStarted, 1);
      }
      const ghostStarted = perf ? performance.now() : 0;
      const ghost = v.lastKnownProxy;
      if (ghost) {
        const lk = v.lastKnownPose;
        if (lk) deps.perfAdd?.('ghostCandidates', 0, 1);
        ghost.visible = deps.store.lastKnownOn && lk != null;
        if (ghost.visible && lk) {
          deps.perfAdd?.('ghostVisible', 0, 1);
          ghost.position.set(-lk.pos[0], lk.pos[1] + LAST_KNOWN_PROXY_Y, lk.pos[2]);
        }
      }
      if (perf) deps.perfAdd!('vehicleGhostPresentMs', performance.now() - ghostStarted, 1);
      syncContactShadow(v);
      if (v.suspParts) {
        for (const k of ['L', 'R'] as const) if (v.suspParts.sides[k]) v.suspParts.sides[k]!.prev = null;
      }
      if (perf) deps.perfAdd!('vehiclePoseMs', performance.now() - poseStarted, 1);
      return;
    }
    v.lastKnownPose = null;
    v.lastKnownAt = T;
    if (v.lastKnownProxy) v.lastKnownProxy.visible = false;
    posAt(v, T, tmpV);
    v.group.position.copy(tmpV);
    if (v.glb) { v.applyTrackDamage?.(moduleStatesAt(v, T)); poseGlb(v); }
    v.group.rotation.order = 'YXZ';
    v.group.rotation.y = -yawAt(v, T);
    v.group.rotation.x = hullPitchAt(v, T);
    v.group.rotation.z = -rollAt(v, T);
    if (v.hullGroup) { v.hullGroup.quaternion.identity(); v.hullGroup.position.set(0, 0, 0); }
    v.turretG.rotation.y = -wrapPi(turretAbsAt(v, T) - yawAt(v, T));
    v.gunPivot.rotation.x = -gunPitchAt(v, T);
    syncContactShadow(v);
    if (perf) deps.perfAdd!('vehiclePoseMs', performance.now() - poseStarted, 1);
  }

  function syncContactShadow(v: RuntimeVehicle) {
    const shadows = deps.contactShadows();
    if (!shadows) return;
    const p = v.group.position;
    shadows.update(v, p.x, p.z, v.group.rotation.y,
      v.group.visible && !deps.classIconsVisible() && v.def.eid !== deps.scopedHiddenEid());
  }

  function vehicleByEid(eid: number) { return V.find((x) => x.def.eid === eid); }

  function dispose() {
    toggleController?.abort();
    toggleController = null;
    deferredSecondary.length = 0;
    firstFrameReady = false;
    const scene = deps.getScene();
    const released = new Set<object>();
    const disposeObject3D = deps.disposeObject3D as DisposeObject3DFn;
    for (const v of V) {
      detachVehicleGlb(v, scene);
      for (const head of v.detachedTurrets) {
        scene?.remove(head.root);
        disposeTankDestroyedVisual(head.proxyVisual);
      }
      if (v.lastKnownProxy) {
        scene?.remove(v.lastKnownProxy);
        disposeObject3D(v.lastKnownProxy, released);
        v.lastKnownProxy = null;
      }
      if (v.group) { scene?.remove(v.group); disposeObject3D(v.group, released); }
    }
    V = [];
    resetSessionCache();
  }

  function disposeCacheAll() {
    dispose();
    disposeCache();
  }

  return {
    getVehicles: () => V, moduleStatesAt, buildVehicles, syncContactShadow, loadGlb,
    assetCounts: counts, applyGlbToggle, glbOn: () => glbOn, setLowPoly, applyPose,
    applyDetachedTurrets, poseGlbRig, glbGunWorld, posAt, yawAt, hullPitchAt, turretAbsAt,
    gunPitchAt, rollAt, vehicleByEid, frameTiming, markSeekSnap, clearSnap,
    onFirstFrameReady, dispose, disposeCacheAll,
  };
}
