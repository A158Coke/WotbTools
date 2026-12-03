import type { RuntimeVehicle } from './vehicleRuntime.js'
import type { SceneState } from './sceneHost.js'
import type { Mesh, MeshStandardMaterial, Object3D } from 'three'
import { createVehicleLife } from './vehicleLife.ts'
import { spansContainAt } from '../trackInterp.js'
import { makeReplacedAt } from './identity.ts'
import { GRID_DT } from './util.js'
import { QUALITY_PRESETS } from './quality.js'
import { boolPref, isQualityKey } from './preferences.ts'
import { buildRenderSettingsReloadUrl, type RenderSettingsPatch, type RenderTarget } from './renderSettings.ts'
import { createContactShadowControl } from './contactShadowControl.ts'
import type { PlaybackHost as Host } from './sceneHost.js'
import { bind } from '../hostBind.js'
import { configureSunShadow } from './sunShadow.js'

// 画质切换会重建场景，必须以 localStorage 中的偏好为准，排除旧 URL 覆盖的临时值。
function persistedContactShadows(S: Pick<Host, 'CONTACT_SHADOWS_PREF'>): boolean {
  try {
    const stored = localStorage.getItem('pb_contact_shadows')
    if (stored !== null) return stored === '1'
  } catch (e) {}
  return !!S.CONTACT_SHADOWS_PREF
}

export function installSceneState(S: SceneState, ready: () => Host, contactShadowOverride?: boolean) {
  const bindings = {
    setQuality: (qualityKey: keyof typeof QUALITY_PRESETS) => bindings.applyRenderSettings({ qualityKey }),
    applyRenderSettings: (patch: RenderSettingsPatch) => ready().session.applySettings(patch),
    applyGlbGate,
    idxOf: bind(S, idxOf),
    hpAt,
    visibleAt: bind(S, visibleAt),
  }

  S.SPEED = S.store.speed;
  const DEBUG = (() => { try { return new URLSearchParams(location.search).has('debug'); } catch (e) { return false; } })();
  const PICK_DEBUG = (() => {
    if (!import.meta.env.DEV) return false;
    try {
      const q = new URLSearchParams(location.search);
      return q.has('admin') || q.has('debug');
    } catch (e) { return false; }
  })();
  S.LOGDEPTH = boolPref('pb_logdepth', 'logdepth', false);
  S.DYNRES = boolPref('pb_dynres', 'dynres', true);
  S.ARMOR_HIGHLIGHT = boolPref('pb_armor_highlight', 'armorhl', false);
  S.CONTACT_SHADOWS_PREF = contactShadowOverride !== undefined
    ? !!contactShadowOverride
    : boolPref('pb_contact_shadows', 'contactshadows', true);

  S.store.qualityKey = S.QKEY;
  S.store.qualityLabel = '画质 · ' + S.Q.label;
  S.store.logdepth = S.LOGDEPTH;
  S.store.dynres = S.DYNRES;
  S.store.armorHighlight = S.ARMOR_HIGHLIGHT;
  S.store.contactShadowsPref = S.CONTACT_SHADOWS_PREF;

  const contactShadowCtl = createContactShadowControl({
    store: S.store, qualityKey: () => S.QKEY, getScene: () => S.scene ?? null, getSunLight: () => S.sunLight,
    surfaceHeightAt: (x, z) => ready().mapWorld.annotationSurfaceHeightAt(x, z), stencilAssembled: () => !!S.rendererCaps?.stencil,
  });
  contactShadowCtl.setEnabled(S.CONTACT_SHADOWS_PREF);
  let sunShadow = { enabled: false, range: 0 };
  const syncSunShadow = () => {
    const S = ready();
    if (S.renderer && S.sunLight) {
      const wasEnabled = !!sunShadow?.enabled;
      sunShadow = configureSunShadow(S.renderer, S.sunLight, S.QKEY,
        !!S.CONTACT_SHADOWS_PREF && S.session.sessionMode() === 'replay');
      // three compiles shadow sampling into the material program: when the
      // shadow map turns on/off mid-session the standard materials must rebuild.
      if (sunShadow.enabled !== wasEnabled && S.scene) {
        S.scene.traverse((node: Object3D) => {
          const mesh = node as Mesh
          const mats = Array.isArray(mesh.material) ? mesh.material : (mesh.material ? [mesh.material] : [])
          for (const m of mats) if (m && (m as MeshStandardMaterial).isMeshStandardMaterial) m.needsUpdate = true
        });
      }
    }
  };
  const confirmedSettings = (): RenderTarget => ({
    qualityKey: isQualityKey(S.store.qualityKey) ? S.store.qualityKey : S.QKEY, logdepth: S.store.logdepth,
    dynres: S.store.dynres, contactShadows: S.store.contactShadowsPref,
  })
  const resolveSettings = (patch: RenderSettingsPatch, pending?: RenderTarget): RenderTarget => {
    const base: RenderTarget = pending ?? confirmedSettings()
    const qualityKey = patch.qualityKey && Object.hasOwn(QUALITY_PRESETS, patch.qualityKey)
      ? patch.qualityKey : base.qualityKey
    return {
      qualityKey, logdepth: patch.logdepth ?? base.logdepth, dynres: patch.dynres ?? base.dynres,
      contactShadows: patch.contactShadows ?? (!pending && qualityKey !== base.qualityKey
        ? persistedContactShadows(S) : base.contactShadows),
    }
  }
  const configureRenderer = (target: RenderTarget) => {
    S.QKEY = target.qualityKey
    S.Q = QUALITY_PRESETS[target.qualityKey]
    S.LOGDEPTH = target.logdepth
    S.DYNRES = target.dynres
    contactShadowCtl.setEnabled(target.contactShadows)
    bindings.applyGlbGate()
    syncSunShadow()
    ready().applyQualityFeatures()
  }
  const commitSettings = (target: RenderTarget) => {
    const previous: RenderTarget = confirmedSettings()
    const patch: RenderSettingsPatch = { armorHighlight: S.ARMOR_HIGHLIGHT }
    let saved = true
    function save(key: string, value: string) {
      try { localStorage.setItem(key, value) } catch { saved = false }
    }
    if (previous.qualityKey !== target.qualityKey) {
      patch.qualityKey = target.qualityKey
      patch.contactShadows = target.contactShadows
      save('pb_quality', target.qualityKey)
    }
    for (const key of ['logdepth', 'dynres', 'contactShadows'] as const) {
      if (target[key] === previous[key]) continue
      patch[key] = target[key]
      save(key === 'contactShadows' ? 'pb_contact_shadows' : 'pb_' + key, target[key] ? '1' : '0')
    }
    Object.assign(S.store, { qualityKey: target.qualityKey, qualityLabel: '画质 · ' + S.Q.label,
      logdepth: target.logdepth, dynres: target.dynres, contactShadowsPref: target.contactShadows })
    S.CONTACT_SHADOWS_PREF = target.contactShadows
    try {
      const url = buildRenderSettingsReloadUrl(location.href, patch)
      if (url.href !== location.href) history.replaceState(history.state, '', url)
    } catch { saved = false }
    return saved ? 'saved' : 'warning'
  }
  function applyGlbGate() {
    const S = ready();
    S.store.glbAllowed = S.Q.allowGlb && !S.Q.forceGlb;
    S.store.treadAllowed = !!S.Q.treadMarks;
    if (S.Q.forceGlb) {
      S.store.glbOn = true;
      if (!S.vehicles.glbOn()) S.vehicles.applyGlbToggle(true);
    } else if (!S.Q.allowGlb) {
      S.store.glbOn = false;
      if (S.vehicles.glbOn()) S.vehicles.applyGlbToggle(false);
    }
  }

  function idxOf(S: Pick<Host, 'DATA'>, t: number) { return Math.floor((t - (S.DATA?.meta.t_start ?? 0)) / GRID_DT); }

  function hpAt(v: RuntimeVehicle, t: number) {
    const hp = v.def.hp ?? []; let cur = v.def.max_hp ?? 0;
    for (const [ht, hv] of hp) { if (ht <= t) cur = hv; else break; }
    return cur;
  }
  const vehicleLife = createVehicleLife({ getCanonical: () => S.store.playbackSession?.canonical, getVehicles: () => ready().vehicles.getVehicles() });
  const sceneLifeAt = vehicleLife.sceneLifeAt;
  const deathAt = vehicleLife.deathAt;
  const deathTimesOf = vehicleLife.deathTimesOf;
  const replacedAt = makeReplacedAt({
    canonical: () => S.store.playbackSession?.canonical,
    vehicles: () => ready().vehicles.getVehicles().map(v => ({ eid: v.def.eid, account_id: v.def.account_id, coverage: v.def.coverage })),
    spansOf: (id) => S.VIS_BY_EID.get(id),
  });
  function visibleAt(S: Pick<Host, 'VIS_BY_EID'>, v: RuntimeVehicle, t: number) {
    return spansContainAt(S.VIS_BY_EID.get(v.def.eid) ?? v.def.coverage, t);
  }

  return Object.assign(S, bindings, {
    DEBUG, PICK_DEBUG, contactShadowCtl,
    confirmedSettings, resolveSettings, configureRenderer, commitSettings, vehicleLife,
    sceneLifeAt, deathAt, deathTimesOf, replacedAt,
  })
}
