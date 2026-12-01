import { createVehicleLife } from './vehicleLife.ts'
import { spansContainAt } from '../trackInterp.js'
import { makeReplacedAt } from './identity.ts'
import { GRID_DT } from './util.js'
import { QUALITY_PRESETS } from './quality.js'
import { boolPref, resolveQualityKey } from './preferences.ts'
import { buildRenderSettingsReloadUrl, type RenderSettingsPatch, type RenderTarget } from './renderSettings.ts'
import { createContactShadowControl } from './contactShadowControl.ts'
import type { Host } from '../playbackScene.js'
import { bind } from '../hostBind.ts'

// 画质切换会重建场景，必须以 localStorage 中的偏好为准，排除旧 URL 覆盖的临时值。
function persistedContactShadows(S: Host): boolean {
  try {
    const stored = localStorage.getItem('pb_contact_shadows')
    if (stored !== null) return stored === '1'
  } catch (e) {}
  return !!S.CONTACT_SHADOWS_PREF
}

export function installSceneState(S: Host, contactShadowOverride?: boolean) {
  Object.assign(S, {
    setQuality: (qualityKey: keyof typeof QUALITY_PRESETS) => S.applyRenderSettings({ qualityKey }),
    applyRenderSettings: (patch: RenderSettingsPatch) => S.session.applySettings(patch),
    applyGlbGate: bind(S, applyGlbGate),
    idxOf: bind(S, idxOf),
    hpAt: bind(S, hpAt),
    visibleAt: bind(S, visibleAt),
  })

  S.DATA = null;
  S.VIS_BY_EID = new Map();
  S.POSE_GRID = { tStart: 0, samples: 0 };
  S.T = 0;
  S.PLAYING = false;
  S.SPEED = S.store.speed;
  S.START = 0;
  S.END = 0;
  S.sceneClock = null;
  S.canonicalClock = null;
  S.renderer = null;
  S.scene = undefined;
  S.camera = undefined;
  S.controls = undefined;
  S.clock = undefined;
  S.raycaster = undefined;
  S.hemiLight = null;
  S.sunLight = null;
  S.sizeObserver = null;
  S.destroyed = false;
  S.MAP_BASES_KIND = null;
  S.MAP_SPAWN_POINTS = null;
  S.rafId = 0;
  S.paused = false;
  S.DEBUG = (() => { try { return new URLSearchParams(location.search).has('debug'); } catch (e) { return false; } })();
  S.PICK_DEBUG = (() => {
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
    : boolPref('pb_contact_shadows', 'contactshadows', false);

  S.QKEY = resolveQualityKey();
  S.Q = QUALITY_PRESETS[S.QKEY as keyof typeof QUALITY_PRESETS];
  S.store.qualityKey = S.QKEY;
  S.store.qualityLabel = '画质 · ' + S.Q.label;
  S.store.logdepth = S.LOGDEPTH;
  S.store.dynres = S.DYNRES;
  S.store.armorHighlight = S.ARMOR_HIGHLIGHT;
  S.store.contactShadowsPref = S.CONTACT_SHADOWS_PREF;

  S.contactShadowCtl = createContactShadowControl({
    store: S.store, qualityKey: () => S.QKEY, getScene: () => S.scene, getSunLight: () => S.sunLight,
    surfaceHeightAt: (x, z) => S.mapWorld.annotationSurfaceHeightAt(x, z), stencilAssembled: () => !!S.rendererCaps?.stencil,
  });
  S.contactShadowCtl.setEnabled(S.CONTACT_SHADOWS_PREF);
  S.applyQualityFeatures = () => {};
  S.requestWaterReflectionRefresh = () => {};
  S.confirmedSettings = (): RenderTarget => ({
    qualityKey: S.store.qualityKey, logdepth: S.store.logdepth,
    dynres: S.store.dynres, contactShadows: S.store.contactShadowsPref,
  })
  S.resolveSettings = (patch: RenderSettingsPatch, pending?: RenderTarget): RenderTarget => {
    const base: RenderTarget = pending ?? S.confirmedSettings()
    const qualityKey = patch.qualityKey && Object.hasOwn(QUALITY_PRESETS, patch.qualityKey)
      ? patch.qualityKey : base.qualityKey
    return {
      qualityKey, logdepth: patch.logdepth ?? base.logdepth, dynres: patch.dynres ?? base.dynres,
      contactShadows: patch.contactShadows ?? (!pending && qualityKey !== base.qualityKey
        ? persistedContactShadows(S) : base.contactShadows),
    }
  }
  S.configureRenderer = (target: RenderTarget) => {
    S.QKEY = target.qualityKey
    S.Q = QUALITY_PRESETS[target.qualityKey]
    S.LOGDEPTH = target.logdepth
    S.DYNRES = target.dynres
    S.contactShadowCtl.setEnabled(target.contactShadows)
    S.applyGlbGate()
    S.applyQualityFeatures()
  }
  S.commitSettings = (target: RenderTarget) => {
    const previous: RenderTarget = S.confirmedSettings()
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
  function applyGlbGate(S: Host) {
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


  function idxOf(S: Host, t: number) { return Math.floor((t - S.DATA.meta.t_start) / GRID_DT); }


  function hpAt(_S: Host, v: { def: { hp: ReadonlyArray<readonly [number, number]>; max_hp: number } }, t: number) {
    const hp = v.def.hp; let cur = v.def.max_hp;
    for (const [ht, hv] of hp) { if (ht <= t) cur = hv; else break; }
    return cur;
  }
  S.vehicleLife = createVehicleLife({ getCanonical: () => S.store.playbackSession?.canonical, getVehicles: () => S.vehicles.getVehicles() });
  S.sceneLifeAt = S.vehicleLife.sceneLifeAt;
  S.deathAt = S.vehicleLife.deathAt;
  S.deathTimesOf = S.vehicleLife.deathTimesOf;
  S.replacedAt = makeReplacedAt({
    canonical: () => S.store.playbackSession?.canonical,
    vehicles: () => S.vehicles.getVehicles().map((v: { def: { eid: unknown; account_id: unknown; coverage: unknown } }) => ({ eid: v.def.eid, account_id: v.def.account_id, coverage: v.def.coverage })),
    spansOf: (id) => S.VIS_BY_EID.get(id),
  });
  function visibleAt(S: Host, v: { def: { eid: unknown; coverage: unknown } }, t: number) {
    return spansContainAt(S.VIS_BY_EID.get(v.def.eid) ?? v.def.coverage, t);
  }
}
