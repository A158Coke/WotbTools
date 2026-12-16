import { createLoadProgress } from '../loadProgress.js'
import { armorObserver } from '../../testing/scenarios/armorObserver.js'
import { resetViewerGlobals } from './viewerGlobals.js'
import type { TankHost as Host, TankState } from './sceneHost.js'
import { bindHost } from '../hostBind.js'

import type { LoadReportState } from '../viewer/dataLoader.js'

const ESCAPES: Record<string, string> = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}

const defaultLabels = {
  loading: 'Loading tank model...',
  shellUnavailable: 'Shell data is missing or invalid.',
  loadFailed: (phase: string, msg: string) => 'Failed to load ' + phase + ': ' + msg,
  contextLost: '3D rendering context was lost (GPU/driver reset). Please retry.',
  type: (value: string) => value,
  nation: (value: string) => value,
  showCollision: 'Show Collision',
  hideCollision: 'Hide Collision',
  partName: (name: string | null | undefined) => name ?? '', resultName: (result: string) => result,
  shotDamage: 'damage',
  shotRicochetSeg: 'ricochet (-25% penetration)',
  shotLoss: 'loss',
  shotNominal: 'nominal',
  shotBlocked: 'blocked',
  shotDistance: 'Engagement distance', distanceUnit: 'm',
  effectivePenetration: 'effective penetration',
  shotMinDamage: 'min damage', shotMaxDamage: 'max damage', shotAvgDamage: 'avg damage', shotAvgShort: 'avg',
  shotPenChance: 'penetration chance', shotPenDamage: 'penetration damage',
  shotSplashDamage: 'splash damage', heRadius: 'splash radius', heBestSample: 'best sample',
  directHit: 'direct hit', expectedDamage: 'expected damage',
  heSamplingUnavailable: 'splash sampling unavailable',
  noPrimaryBlocked: 'No primary armor hit; treated as non-penetration',
  heBestSampleUpper: 'best sample (upper)', heBestSampleLower: 'best sample (lower)',
  sectionName: (section: string | null | undefined) => section ?? '',
  mayPenetrate: 'May penetrate',
  heatmap: 'Penetration map', hideHeatmap: 'Hide penetration map',
  technicalEvidence: 'Technical evidence', shotView: 'Shot view', relativeView: 'Impact view', worldView: 'Overview',
  phase: (phase: string) => phase,
  armorStateCheckbox: 'Dynamic armor',
  armorStateAutoTitle: 'Replay-detected (armor state at impact)',
  pitchDevice: 'Improved Vertical Stabilizer',
  replayEquipmentAutoTitle: 'Replay-detected (Type5 equipment)',
}

export type TankViewerLabels = Partial<typeof defaultLabels> & {
  fragMismatch?: string
  armorStateLabel?: string
  armorStateDefaultSuffix?: string
}

function reportContextLost(S: Host, event?: Event) {
            if (event && typeof event.preventDefault === 'function') event.preventDefault();
            if (S.destroyed) return;
            S.contextLost = true;
            S.loadGen++;
            S.targetLoadGen++;
            S.dl.bumpShooterLoadGen();
            if (S.rafId) { cancelAnimationFrame(S.rafId); S.rafId = 0; }
            S.reportLoad({ state: 'error', message: S.contextLostMessage(), contextLost: true });
        }

function reportContextRestored(S: Host) {
            if (!S.destroyed && S.contextLost) S.reportLoad({ state: 'error', message: S.contextLostMessage(), contextLost: true });
        }

export function bindTankStatus(host: () => Host) {
  return {
    reportContextLost: bindHost(host, reportContextLost),
    reportContextRestored: bindHost(host, reportContextRestored),
  }
}

export function initTankStatus<T extends TankState>(S: T) {
  resetViewerGlobals();
  const status = Object.assign(S, {
    QP: new URLSearchParams(location.search),
    cleanups: new Array<() => void>(),
    controlEvents: new AbortController(),
    rafId: 0,
    destroyed: false,
    contextLost: false,
    gpuLabel: '',
    pendingTimers: new Set<number>(),
    initPhase: 'tank list',
    loadGen: 0,
    targetLoadGen: 0,
  })

  const shotMode = status.QP.has('shot');
  const upgradeOptions = (side: 'shooter' | 'target') => {
      const rawUpgrade = status.QP.get(side === 'shooter' ? 'supgrade' : 'upgrade');
      const explicit = rawUpgrade === 'top' ? 'top'
          : rawUpgrade === 'stock' ? 'stock'
              : rawUpgrade === 'custom' ? 'custom' : undefined;
      return {
          upgrade: explicit ?? (shotMode ? undefined : 'top'),
          abilities: status.QP.get(side === 'shooter' ? 'sabilities' : 'abilities'),
      };
  };
  const L = { ...defaultLabels, ...S.labels };
  const loadFailed = (phase: string, msg: string) => L.loadFailed(L.phase(phase), msg);

  const ARMOR_REF_DIST = 15;
  const ARMOR_BASE_FOV = 18.75;
  const ARMOR_MAX_FOV = 40;
  const ARMOR_MIN_FOV = 0.5;
  const ARMOR_FAR_PRODUCT_GAIN = 0.028;
  const ARMOR_FAR_PRODUCT_MAX = 3.8;
  const ARMOR_PRODUCT_SCALE = 1.1;
  const OVERVIEW_BASE_FOV = 50;

  const escapeText = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, ch => ESCAPES[ch]);

  const setTimeout = (callback: () => void, delay: number) => {
      const timer = window.setTimeout(() => {
          status.pendingTimers.delete(timer);
          if (!status.destroyed) callback();
      }, delay);
      status.pendingTimers.add(timer);
      return timer;
  };
  status.cleanups.push(() => { status.pendingTimers.forEach(window.clearTimeout); status.pendingTimers.clear(); });

  const reportLoad = (state: LoadReportState) => {
      if (status.destroyed || typeof S.onLoadState !== 'function') return;
      if (status.contextLost && !(state && state.contextLost)) return;
      if (import.meta.env.MODE === 'windows-testing' && state.state === 'error') armorObserver?.error(!!state.contextLost);
      try { S.onLoadState(state); } catch (_) {}
  };
  const errorMessage = (error: unknown) => {
      if (typeof error === 'string') return error;
      if (error instanceof Error) return error.message || String(error);
      if (error && typeof error === 'object') {
          const e = error as { message?: unknown; statusText?: unknown };
          const text = e.message ?? e.statusText;
          if (text) return String(text);
      }
      return String(error ?? 'unknown');
  };
  const contextLostMessage = () => status.gpuLabel ? `${L.contextLost} (${status.gpuLabel})` : L.contextLost;

  const modelProgress = createLoadProgress((snap) => reportLoad({ state: 'loading', progress: snap.fraction }));
  const onWin = <K extends keyof WindowEventMap>(type: K, fn: (event: WindowEventMap[K]) => void) => {
      window.addEventListener(type, fn);
      status.cleanups.push(() => window.removeEventListener(type, fn));
  };

  onWin('error', function(e: ErrorEvent) {
      var el = document.getElementById('loading');
      if (el) { el.textContent = 'JS Error: ' + (e.message || e.error) + ' @ ' + (e.filename || '') + ':' + (e.lineno || ''); el.style.color = '#f44336'; el.style.whiteSpace = 'pre-wrap'; }
  });
  onWin('unhandledrejection', function(e: PromiseRejectionEvent) {
      var el = document.getElementById('loading');
      if (el) { el.textContent = 'Promise Rejection: ' + (e.reason && (e.reason.message || e.reason)); el.style.color = '#f44336'; el.style.whiteSpace = 'pre-wrap'; }
  });
  return Object.assign(status, {
    shotMode, upgradeOptions, L, loadFailed, escapeText, setTimeout, reportLoad, errorMessage,
    contextLostMessage, modelProgress, onWin, ARMOR_REF_DIST, ARMOR_BASE_FOV, ARMOR_MAX_FOV,
    ARMOR_MIN_FOV, ARMOR_FAR_PRODUCT_GAIN, ARMOR_FAR_PRODUCT_MAX, ARMOR_PRODUCT_SCALE, OVERVIEW_BASE_FOV,
  })
}
