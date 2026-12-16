import { assetProvider } from './assetProvider.js'
import type { TankData, TankConfig, ShellSpec, PitchLimits } from './viewer/viewerContracts.js'
import { isEqualizerMode } from './playback/equalizerMode.js'
import { isTerrainBlast } from '../utils/shotResultClass.js'

export { assetProvider }

type TankId = number | string
type TankUpgradeOptions = { upgrade?: unknown; abilities?: unknown }
type ShotTankConfig = { pitch_limits?: PitchLimits | null; shell_global_ids?: Array<number | null> }
type AssetShell = ShellSpec & { type: string }
interface TankDetail extends TankData {
  configs?: (TankConfig & { shells?: AssetShell[] })[]
  shells?: AssetShell[]
  caliber?: number
}
export type ShotViewerInput = {
  index?: unknown
  shooter_tank_id?: number | null
  target_tank_id?: number | null
  target_eid?: number | null
  target_name?: string | null
  hit_flags?: number | null
  hit_token?: string | null
  terrain_impact?: object | null
  shell_id?: number | null
  shooter_config_idx?: number | null
  target_config_idx?: number | null
  shell_slot?: number | null
  is_author?: boolean | null
  /** 调用方在当前回放里捕获的战斗模式；不从跨标签页共享存储反读。 */
  gameMode?: string | null
}


export const READONLY_JSON_CACHE_MAX = 96

interface ReadonlyJsonInflight {
  controller: AbortController
  waiters: number
  promise: Promise<unknown>
}

const readonlyJsonCache = new Map<string, unknown>()
const readonlyJsonInflight = new Map<string, ReadonlyJsonInflight>()

function abortReasonOf(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('Aborted', 'AbortError')
}

function readonlyJsonCacheKey(suffix: string): string {
  try {
    const base = typeof assetProvider.url === 'function' ? assetProvider.url('') : ''
    if (base) return `${base}::${suffix}`
  } catch { /* assetBase 未配置时退回逻辑键 */ }
  return suffix
}

function putReadonlyJsonCache(key: string, value: unknown): void {
  if (value == null) return
  readonlyJsonCache.delete(key)
  readonlyJsonCache.set(key, value)
  while (readonlyJsonCache.size > READONLY_JSON_CACHE_MAX) {
    const oldest = readonlyJsonCache.keys().next().value
    if (oldest === undefined) break
    readonlyJsonCache.delete(oldest)
  }
}

function fetchSharedJson<T>(
  cacheSuffix: string,
  load: (signal: AbortSignal) => Promise<T>,
  signal?: AbortSignal,
  policy: 'cache' | 'inflight' = 'cache',
): Promise<T> {
  if (signal?.aborted) return Promise.reject(abortReasonOf(signal))
  const key = readonlyJsonCacheKey(cacheSuffix)
  if (policy === 'cache' && readonlyJsonCache.has(key)) {
    const hit = readonlyJsonCache.get(key)
    readonlyJsonCache.delete(key)
    readonlyJsonCache.set(key, hit)
    return Promise.resolve(hit as T)
  }
  let inflight = readonlyJsonInflight.get(key)
  if (!inflight) {
    const controller = new AbortController()
    const entry: ReadonlyJsonInflight = {
      controller,
      waiters: 0,
      promise: Promise.resolve(null),
    }
    entry.promise = load(controller.signal).then(
      (value) => {
        if (readonlyJsonInflight.get(key) === entry) {
          readonlyJsonInflight.delete(key)
          if (policy === 'cache') putReadonlyJsonCache(key, value)
        }
        return value
      },
      (error) => {
        if (readonlyJsonInflight.get(key) === entry) readonlyJsonInflight.delete(key)
        throw error
      },
    )
    // 防止所有等待方中途取消后底层 abort 变成未处理 rejection。
    void entry.promise.catch(() => {})
    readonlyJsonInflight.set(key, entry)
    inflight = entry
  }
  const active = inflight
  active.waiters++
  if (!signal) {
    return (active.promise as Promise<T>).finally(() => {
      active.waiters = Math.max(0, active.waiters - 1)
    })
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const release = () => {
      active.waiters = Math.max(0, active.waiters - 1)
      signal.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      if (settled) return
      settled = true
      release()
      if (active.waiters === 0 && readonlyJsonInflight.get(key) === active) {
        readonlyJsonInflight.delete(key)
        active.controller.abort(abortReasonOf(signal))
      }
      reject(abortReasonOf(signal))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    ;(active.promise as Promise<T>).then(
      (value) => {
        if (settled) return
        settled = true
        release()
        resolve(value)
      },
      (error) => {
        if (settled) return
        settled = true
        release()
        reject(error)
      },
    )
  })
}

export function fetchTankJsonCached<T = Record<string, unknown>>(
  tid: TankId,
  signal?: AbortSignal,
): Promise<T> {
  return fetchSharedJson<T>(
    `tank:${String(tid)}`,
    (sig) => assetProvider.json<T>(`/tank/${String(tid)}.json`, { signal: sig }),
    signal,
  )
}

export function fetchSuspensionJsonCached<T = Record<string, unknown>>(
  tid: TankId,
  signal?: AbortSignal,
): Promise<T> {
  return fetchSharedJson<T>(
    `suspension:${String(tid)}`,
    (sig) => assetProvider.json<T>(`/suspension/${String(tid)}.json`, { signal: sig }),
    signal,
  )
}

export function clearReadonlyJsonCache(): void {
  for (const entry of readonlyJsonInflight.values()) {
    entry.controller.abort(new DOMException('Cache cleared', 'AbortError'))
  }
  readonlyJsonInflight.clear()
  readonlyJsonCache.clear()
}

function isMissingTankModules(error: unknown, nation: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  const modulePath = ['', 'research', 'modules', `${nation}.json`].join('/')
  return typeof nation === 'string'
    && message.includes(modulePath)
    && /HTTP 404\b/.test(message)
}

export function fetchTankData(id: TankId, options: TankUpgradeOptions = {}, signal?: AbortSignal) {
  // The viewer must re-read on reselection and retry. Only simultaneous consumers share a request.
  const path = `/tank/${id}.json`
  const raw = fetchSharedJson<TankDetail>(
    `viewer:${id}`,
    shared => signal ? assetProvider.json(path, { signal: shared }) : assetProvider.json(path),
    signal, 'inflight',
  )
  if (options.upgrade !== 'top' && options.upgrade !== 'custom') return raw
  return raw.then(async detail => {
    if (Number(detail?.tier) !== 11) return detail
    const [{ loadTankModules }, { findTankModules }, { projectTankUpgrades }] = await Promise.all([
      import('../utils/researchCatalog.js'),
      import('../replay-local/compute/tankSetup'),
      import('../replay-local/compute/tankUpgrades'),
    ])
    let modules: unknown = null
    try {
      modules = findTankModules(await loadTankModules(detail.nation), Number(id))
    } catch (error) {
      if (!isMissingTankModules(error, detail.nation)) throw error
      return detail
    }
    const projected = projectTankUpgrades(detail, modules, options.upgrade, options.abilities)
    if (!projected.selection.available) return detail
    if (!projected.selection.supported) {
      throw new Error(`XI upgrade data unavailable: ${projected.selection.unsupported.join(', ') || id}`)
    }
    return projected.detail
  })
}

export async function fetchShotTankData(id: TankId) {
  const data = await fetchTankData(id)
  const configs = (Array.isArray(data?.configs) ? data.configs : []).map((config: Record<string, unknown>): ShotTankConfig => {
    const compact: Record<string, unknown> = {}
    for (const key of ['pitch_limits', 'shell_global_ids']) {
      if (key in config) compact[key] = config[key]
    }
    return compact
  })
  return { configs }
}


let tankCachePromise: ReturnType<typeof assetProvider.json> | null = null

function fetchTankCacheStatic() {
  if (!tankCachePromise) {
    tankCachePromise = assetProvider.json('/data/tank_cache.json')
      .catch((e) => {
        tankCachePromise = null
        throw e
      })
  }
  return tankCachePromise
}

export function fetchTankEncyclopedia() {
  return fetchTankCacheStatic()
}

export function loadTankMechanics() {
  if (!tankMechanicsPromise) {
    tankMechanicsPromise = assetProvider.json('/data/tankMechanics.json')
      .catch((e) => {
        tankMechanicsPromise = null
        throw e
      })
  }
  return tankMechanicsPromise
}

let tankMechanicsPromise: ReturnType<typeof assetProvider.json> | null = null

export function tankImageUrl(id: TankId) {
  return assetProvider.url(`/tank_images/${id}.webp`)
}

type TankIconCrops = Record<string, { canvas_w: number; canvas_h: number; x: number; y: number; w: number; h: number }>
let tankIconCropsPromise: Promise<TankIconCrops | null> | null = null

export function loadTankIconCrops() {
  if (!tankIconCropsPromise) {
    const request = assetProvider
      .json<{ icons?: TankIconCrops | null } | null>('/tank_images/crops.json')
      .then((doc) => doc?.icons ?? null)
      .catch(() => null)
    tankIconCropsPromise = request
    // Share in-flight work, but let the next consumer recover after a transient failure.
    void request.then(icons => {
      if (!icons && tankIconCropsPromise === request) tankIconCropsPromise = null
    })
  }
  return tankIconCropsPromise
}


export async function fetchShells(id: TankId, options: TankUpgradeOptions = {}) {
  const data = await fetchTankData(id, options)
  const cfgs = data.configs || []
  const cfg = cfgs.length ? cfgs[cfgs.length - 1] : null
  const shells = (cfg && cfg.shells ? cfg.shells : data.shells || []).map((s, i) => ({
    ...s,
    type: s.type,
    global_id: (cfg && cfg.shell_global_ids && cfg.shell_global_ids[i]) ?? null,
    name: s.name || '',
    penetration: s.penetration,
    damage: s.damage,
    module_damage: s.module_damage,
    explosion_radius: s.explosion_radius,
  }))
  const caliber = (cfg && typeof cfg.caliber === 'number' && Number.isFinite(cfg.caliber) && cfg.caliber > 0)
    ? cfg.caliber
    : ((typeof data.caliber === 'number' && Number.isFinite(data.caliber) && data.caliber > 0) ? data.caliber : 0)
  return { caliber, shells }
}


export interface PenetrationHit {
  section: string
  plate_id: number | string
  thickness: number
  normal: number[]
  point: number[]
  part_name: string
  contact_normal?: number[]
  contact_point?: number[]
  contact_thickness?: number
  contact_part_name?: string | null
}

export interface PenetrationRequest {
  shell_type: string | null
  shell_type_id?: number | null
  penetration: number
  caliber: number
  damage?: number
  explosion_radius?: number
  calibrated_shells?: boolean | number
  enhanced_armor?: boolean | number
  normalization_deg?: number | null
  ricochet_deg?: number | null
  allow_ricochet?: boolean
  require_primary?: boolean
  distance_m?: number
  penetration_far?: number
  he_splash?: unknown
  he_splash_error?: string | null
  view_dir: number[]
  hits: PenetrationHit[]
}

export interface PenetrationLayer {
  part_name: string
  contact_part_name: string | null
  contact_thickness?: number | null
  thickness: number
  effective: number
  penetrated: boolean
  ricochet: boolean
  angle_deg: number | null
  remaining_before: number
  gap: boolean
  point: number[] | null
  normal: number[] | null
  [key: string]: unknown
}

export interface HeSplashBestLayer {
  section?: string | null
  armor?: number | null
  [key: string]: unknown
}

export interface HeSplashBest {
  upper: number
  lower: number
  armor: number
  distance: number
  direction: number[] | null
  layers: HeSplashBestLayer[]
}

export interface HeSplashData {
  splash_min: number
  splash_max: number
  splash_avg: number
  full_damage: number
  explosion_radius: number
  samples: number
  best: HeSplashBest | null
  best_lower?: HeSplashBest | null
  source: string
  degraded?: boolean
  unavailable?: boolean
  reason?: string
  [key: string]: unknown
}

export interface PenetrationResult {
  result: string
  blocked_no_primary: boolean
  total_effective: number
  layers: PenetrationLayer[]
  probability_layers: PenetrationLayer[]
  probability_penetration: number
  ricochet: boolean
  ricochet_remaining_pen: number
  damage: number
  he: HeSplashData | null
  [key: string]: unknown
}

export async function judgePenetration(req: PenetrationRequest): Promise<PenetrationResult> {
  const { calculate } = await import('./penetration.js')
  const result = calculate(req) as PenetrationResult
  return result
}


const SHOTS_KEY = 'wotb_agent_shots'
const SHOTS_TTL_MS = 30 * 60 * 1000

export async function shotViewerQuery(shot: ShotViewerInput) {
  const shooterTank = shot.shooter_tank_id || 0
  const targetTank = isTerrainBlast(shot) && shooterTank ? 0 : (shot.target_tank_id || 0)
  const tank = targetTank || shooterTank
  if (!tank) return null
  const reportedConfig = shot.shooter_config_idx
  let shooterConfig = reportedConfig != null && Number.isSafeInteger(reportedConfig) && reportedConfig >= 0
    ? reportedConfig : null
  let matchedShellIndex: number | null = null
  if (shot.shell_id && shooterTank) {
    try {
      const data = await fetchShotTankData(shooterTank)
      const configs = data.configs || []
      if (shooterConfig == null && configs.length === 1) shooterConfig = 0
      const config = shooterConfig == null ? null : configs[shooterConfig]
      const index = config?.shell_global_ids?.indexOf(shot.shell_id) ?? -1
      if (index >= 0) matchedShellIndex = index
    } catch { /* Keep the existing slot fallback when local inputs are unavailable. */ }
  }
  const shellIdx = matchedShellIndex ?? (shot.is_author ? shot.shell_slot : null)
  const targetConfig = targetTank ? shot.target_config_idx : shooterConfig
  return {
    view: 'agent-armor', tank: String(tank),
    ...(shooterTank ? { shooter: String(shooterTank) } : {}),
    shot: String(shot.index),
    ...(shellIdx != null ? { shell: String(shellIdx) } : {}),
    ...(shooterConfig != null ? { scfg: String(shooterConfig) } : {}),
    ...(targetConfig != null ? { config: String(targetConfig) } : {}),
    // 射击复现自动识别并驾齐驱：模式由调用方从当前回放显式传入，命中时装甲查看器按客户端静态系数缩放。
    ...(isEqualizerMode(shot.gameMode) ? { equalize: '1' } : {}),
    world: '1', heatmap: '1',
  }
}

export function shotBallisticLength(shot: { ball_a?: unknown; via?: unknown; ball_b?: unknown } | null | undefined) {
  if (!shot) return 0
  const pts = [shot.ball_a, ...(Array.isArray(shot.via) ? shot.via : []), shot.ball_b] as number[][]
  for (const p of pts) {
    if (!Array.isArray(p) || p.length !== 3 || !p.every((v) => Number.isFinite(v))) return 0
  }
  let len = 0
  for (let i = 1; i < pts.length; i++) {
    len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2])
  }
  return len
}

export function storeShotsForViewer(shots: unknown, meta: { battleStartRaw?: number; gameMode?: string } = {}) {
  const payload = JSON.stringify({ at: Date.now(), shots, battleStartRaw: meta.battleStartRaw ?? 0, gameMode: meta.gameMode ?? '' })
  try {
    localStorage.setItem(SHOTS_KEY, payload)
  } catch { /* 配额/隐私模式：剩余通道兜底 */ }
  try {
    sessionStorage.setItem(SHOTS_KEY, payload)
  } catch { /* 同上 */ }
}

export async function fetchReplayShots() {
  for (const store of [localStorage, sessionStorage]) {
    try {
      const raw = store.getItem(SHOTS_KEY)
      if (!raw) continue
      const parsed = JSON.parse(raw)
      const shots = Array.isArray(parsed) ? parsed : parsed.shots
      const at = Array.isArray(parsed) ? 0 : parsed.at || 0
      if (Array.isArray(shots) && shots.length && Date.now() - at < SHOTS_TTL_MS) {
        const start = Array.isArray(parsed) ? 0 : Number(parsed.battleStartRaw)
        const gameMode = Array.isArray(parsed) || typeof parsed.gameMode !== 'string' ? '' : parsed.gameMode
        return { shots, battleStartRaw: Number.isFinite(start) ? start : 0, gameMode }
      }
    } catch { /* 损坏条目按下个通道处理 */ }
  }
  throw new Error(
    '射击复现数据缺失：请从「射击复现」页点击行进入（shots 经本地交接，无服务端通道）',
  )
}
