import { tankCategory } from '../../utils/tankopediaQuery.js'
import type { DiffChange, DiffConfigKey } from './versionDiffFormat.js'

interface VehicleFlags {
  premium?: boolean
  collector?: boolean
}

type DiffSchema = { added: Record<string, unknown>; removed: Record<string, unknown> }

function categoryChanges(changes: DiffChange[], schema?: DiffSchema, flags?: VehicleFlags) {
  const premium = changes.find(change => change.path === 'is_premium')
  const collector = changes.find(change => change.path === 'is_collector')
  const first = changes.find(change => change === premium || change === collector)
  if (!first) return changes
  function flagAt(path: string, row: DiffChange | undefined, side: 'old' | 'new', fallback: boolean | undefined) {
    if (row) return typeof row[side] === 'boolean' ? row[side] : undefined
    // A field present on only one side is recorded in the schema, not in the numeric/identity diff.
    if (schema?.added && schema.removed && !Object.hasOwn(schema.added, path) && !Object.hasOwn(schema.removed, path)) return fallback
    return undefined
  }
  const categoryAt = (side: 'old' | 'new') => {
    const is_premium = flagAt('is_premium', premium, side, flags?.premium)
    const is_collector = flagAt('is_collector', collector, side, flags?.collector)
    // The encyclopedia gives premium precedence and requires both flags for the regular category.
    if (is_premium === undefined && is_collector === true) return 'unknown'
    return tankCategory({ is_premium, is_collector })
  }
  const old = categoryAt('old')
  const next = categoryAt('new')
  if (old === 'unknown' || next === 'unknown') return changes
  return changes.flatMap(change => {
    if (change === first && old !== next) return [{ path: 'vehicle_category', category: 'identity', old, new: next }]
    return change === premium || change === collector ? [] : [change]
  })
}

export function comparableGunHealth(change: { old?: unknown; new?: unknown }) {
  return Number.isFinite(change.old) && Number.isFinite(change.new)
}

export function isModelGeometryPath(path: string) {
  return /^(?:model_origins|collision_boxes|gun_collision|gun_node|turret_node|model_has_turret|model_mapping_error|model_gun_count|model_turret_count|gun_origin)(?:\.|$)/.test(path)
    || /^(?:research\.)?(?:bbox|turretOrigin|(?:(?:module|turret|gun):.+\.)?stats\.(?:bbox|hullPosition))(?:\.|$)/.test(path)
}

function isGeometryChange(change: DiffChange) {
  return change.category === 'geometry' || isModelGeometryPath(change.displayPath || change.changePath || change.path || '')
}

// The comparison retains exact source records while the page summarizes geometry once.
function displayChange(change: DiffChange) {
  const path = change.displayPath || change.changePath || change.path || ''
  if (/^research\.gun:.+\.stats\.maxHealth$/.test(path)) return comparableGunHealth(change)
  return !isGeometryChange(change)
}

function collectTankRows(detail: unknown, flags?: VehicleFlags): DiffChange[] {
  const rows: DiffChange[] = []
  const source = (detail ?? {}) as {
    changes?: DiffChange[]
    schema?: DiffSchema
    configs?: {
      configs?: Array<{ key?: DiffConfigKey; changes?: DiffChange[] }>
      added?: Array<{ turret?: string; gun?: string; gunLocal?: number }>
      removed?: Array<{ turret?: string; gun?: string; gunLocal?: number }>
    }
    research?: { changes?: DiffChange[]; modulesAdded?: unknown[]; modulesRemoved?: unknown[] }
  }
  for (const change of categoryChanges(source.changes || [], source.schema, flags)) {
    rows.push({ ...change, scope: 'summary', displayPath: change.path })
  }
  for (const config of source.configs?.configs || []) {
    const configName = config.key?.gun || config.key?.turret || ''
    for (const change of config.changes || []) {
      rows.push({
        ...change,
        scope: 'config',
        config: config.key,
        configLabel: configName,
        displayPath: change.path,
      })
    }
  }
  for (const change of source.research?.changes || []) {
    rows.push({ ...change, scope: 'research', displayPath: `research.${change.path}` })
  }
  // 真实的研发模块增删是玩家可见变化（旧版详情弹窗的研发页曾列出它们）；
  // 原始研究标签（testTank 等）仍不进参数行。
  for (const [field, side] of [['modulesAdded', 'new'], ['modulesRemoved', 'old']] as const) {
    for (const label of (source.research?.[field] as string[] | undefined) || []) {
      rows.push({
        path: `research.${field}`,
        category: 'research',
        scope: 'research-module',
        old: side === 'old' ? label : null,
        new: side === 'new' ? label : null,
        displayPath: `research.${field}`,
      })
    }
  }
  // 炮塔/炮管组合增删（configs.added/removed）：可以在不新增研发模块的情况下
  // 只出现组合变化；不与 configs.configs[].changes 的数值行重复。
  for (const [field, side] of [['added', 'new'], ['removed', 'old']] as const) {
    for (const combo of source.configs?.[field] || []) {
      rows.push({
        path: `configs.${field}`,
        category: 'research',
        scope: 'config-change',
        old: side === 'old' ? combo : null,
        new: side === 'new' ? combo : null,
        displayPath: `configs.${field}`,
      })
    }
  }
  return rows
}

export function tankRows(detail: unknown, flags?: VehicleFlags): DiffChange[] {
  return collectTankRows(detail, flags).filter(displayChange)
}

export function hasVehicleModelChange(detail: unknown) {
  const { artifacts, schema, research } = (detail ?? {}) as {
    artifacts?: { glb?: boolean; suspension?: boolean; tread?: boolean }
    schema?: DiffSchema
    research?: { schema?: DiffSchema }
  }
  if (artifacts?.glb || artifacts?.suspension || artifacts?.tread || collectTankRows(detail).some(isGeometryChange)) return true
  return [schema, research?.schema].some(fields =>
    [fields?.added, fields?.removed].some(side => Object.keys(side ?? {}).some(isModelGeometryPath)))
}

// Both sides must resolve to the same exported turret/gun pair before replacing a summary projection.
function configIdentity(turret: unknown, gun: unknown): string | undefined {
  if (Number.isInteger(turret) && Number.isInteger(gun)) return String(turret) + '/' + String(gun)
  return undefined
}

export function diffConfigIdentity(key?: DiffConfigKey) {
  return configIdentity(key?.turretLocal, key?.gunLocal)
}

type ExportedConfig = { turret_local?: number; gun_local?: number }

function exportedTopConfig(configs?: ExportedConfig[]) {
  if (!Array.isArray(configs)) return
  // dump-tank-data enumerates turrets and guns in the same order as the summary resolver.
  const top = configs.at(-1)
  const identity = configIdentity(top?.turret_local, top?.gun_local)
  if (identity && configs.filter(item => configIdentity(item?.turret_local, item?.gun_local) === identity).length === 1) {
    return identity
  }
  return undefined
}

export function matchingTopConfig(oldConfigs?: ExportedConfig[], newConfigs?: ExportedConfig[]) {
  const oldTop = exportedTopConfig(oldConfigs)
  return oldTop === exportedTopConfig(newConfigs) ? oldTop : undefined
}

type ConfigDiff = {
  configs?: { key?: DiffConfigKey; changes?: DiffChange[] }[]
  added?: unknown[]
  removed?: unknown[]
  unpairedOld?: unknown[]
  unpairedNew?: unknown[]
}

export function onlyPairedConfig(configs?: ConfigDiff) {
  if (configs?.configs?.length !== 1 || configs.added?.length || configs.removed?.length
    || configs.unpairedOld?.length || configs.unpairedNew?.length) return
  return diffConfigIdentity(configs.configs[0].key)
}

function summaryConfigPath(path?: string): string | undefined {
  if (path === 'gun_depression') return 'pitch_limits.max'
  if (path === 'gun_elevation') return 'pitch_limits.min'
  if (path === 'turret_traverse_speed' || path === 'view_range') return path
  // Upgraded *_top fields have their own bonuses. This only matches base shell data.
  if (/^shells\.[^.]+\.(damage|penetration|module_damage|explosion_radius|caliber|normalization|ricochet)$/.test(path || '')) return path
  return undefined
}

export function needsTopConfig(detail: { changes?: DiffChange[]; configs?: ConfigDiff }) {
  if (onlyPairedConfig(detail.configs)) return false
  const paths = new Set(detail.configs?.configs?.flatMap(config => config.changes?.map(row => row.path) || []))
  return detail.changes?.some(row => {
    const source = summaryConfigPath(row.path)
    return source !== undefined && paths.has(source.startsWith('pitch_limits.') ? 'pitch_limits' : source)
  }) ?? false
}

function pitchRecord(value: unknown): Record<string, unknown> | undefined {
  if (value != null && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  return undefined
}

function pitchRows(row: DiffChange): DiffChange[] {
  const path = row.displayPath || row.changePath || row.path || ''
  if (path !== 'pitch_limits') return [row]
  const before = pitchRecord(row.old)
  const after = pitchRecord(row.new)
  if (!before || !after) return [row]
  const rows: DiffChange[] = []
  const push = (field: string, old: unknown, next: unknown) => {
    if (Object.is(old, next)) return
    rows.push({ ...row, old, new: next, displayPath: path + '.' + field })
  }
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (key === 'front' || key === 'back') {
      const oldSector = pitchRecord(before[key])
      const newSector = pitchRecord(after[key])
      if ((oldSector || before[key] == null) && (newSector || after[key] == null)) {
        for (const edge of new Set([...Object.keys(oldSector || {}), ...Object.keys(newSector || {})])) {
          push(key + '.' + edge, oldSector?.[edge], newSector?.[edge])
        }
        continue
      }
    }
    push(key, before[key], after[key])
  }
  return rows
}

const MODULE_CONFIG_FIELDS: Record<string, string> = {
  'gun.reloadTime': 'reload_time',
  'gun.aimingTime': 'aim_time',
  'gun.shotDispersionRadius': 'dispersion',
  'turret.maxHealth': 'turret_health',
}

const VEHICLE_CONFIG_FIELDS: Record<string, string> = {
  'hull.hp': 'hull_hp',
  'hull.weight': 'weight',
  'speedLimits.forward': 'speed_forward',
  'speedLimits.backward': 'speed_reverse',
}

export function deduplicateResearchRows(rows: DiffChange[]): DiffChange[] {
  const projections = rows.filter(row => row.scope === 'config' || row.scope === 'summary')
  // Both archives encode the same client fields. The config archive includes binary32 readings.
  const sameReading = (a: unknown, b: unknown) =>
    typeof a === 'number' && typeof b === 'number' && Math.fround(a) === Math.fround(b)
  return rows.filter(row => {
    if (row.scope !== 'research') return true
    const path = row.path || ''
    const engine = /^module:engines\/(.+):\d+\.stats\.(power|fireStartingChance)$/.exec(path)
    const vehicleField = engine
      ? `engines.${engine[1]}.${engine[2] === 'power' ? 'power' : 'fire_chance'}`
      : VEHICLE_CONFIG_FIELDS[path]
    const sameValues = (projection: DiffChange) => sameReading(row.old, projection.old) && sameReading(row.new, projection.new)
    if (vehicleField) return !projections.some(projection => projection.path === vehicleField && sameValues(projection))
    if (!row.moduleKey) return true

    const module = /^(gun|turret):.+\.stats\.(.+)$/.exec(path)
    if (!module) return true
    const [, kind, stat] = module
    const pitch = kind === 'gun' && stat.startsWith('pitchLimits.') ? stat.slice('pitchLimits.'.length) : ''
    const field = pitch ? `pitch_limits.${pitch}` : MODULE_CONFIG_FIELDS[`${kind}.${stat}`]
    const { turretLocal, gunLocal } = row.moduleKey
    if (!field || !Number.isInteger(turretLocal) || (kind === 'gun' && !Number.isInteger(gunLocal))) return true
    return !projections.some(projection => (projection.displayPath || projection.path) === field
      && projection.config?.turretLocal === turretLocal
      && (gunLocal === undefined || projection.config?.gunLocal === gunLocal)
      && sameValues(projection))
  })
}

export function parameterRows(rows: DiffChange[], topConfig?: string): DiffChange[] {
  const expanded = deduplicateResearchRows(rows.flatMap(pitchRows))
  const topRows = new Map<string, DiffChange>()
  const apDamageConfigs = new Set<DiffConfigKey>()
  for (const row of expanded) {
    if (row.scope !== 'config' || !row.config) continue
    if (row.displayPath && topConfig && diffConfigIdentity(row.config) === topConfig) topRows.set(row.displayPath, row)
    if (row.path === 'shells.ap.damage') apDamageConfigs.add(row.config)
  }
  const configRowsUsed = new Set<DiffChange>()
  const vehicleFieldsUsed = new Set<string>()
  // Prefer the configuration's precision, while keeping summary fields in their original order.
  return expanded.flatMap(change => {
    const alias = change.scope === 'summary' ? summaryConfigPath(change.path) : undefined
    const row = (alias ? topRows.get(alias) : undefined) ?? change
    if (row.scope !== 'config') return [row]
    if (configRowsUsed.has(row)) return []
    configRowsUsed.add(row)
    if (row.path === 'standard_damage' && row.config && apDamageConfigs.has(row.config)) return []
    // The exporter copies vehicle-wide fields into every turret/gun configuration.
    const field = row.path || ''
    if (['hull_hp', 'weight', 'tracks'].includes(field) || field.startsWith('engines.')) {
      if (vehicleFieldsUsed.has(field)) return []
      vehicleFieldsUsed.add(field)
      return [{ ...row, scope: 'vehicle', config: undefined, configLabel: undefined }]
    }
    return [row !== change && row.category !== change.category ? { ...row, category: change.category } : row]
  })
}

// 研究差异里的经济/树元数据（标签、价格、解锁）不是百科玩法参数；其余研究行
// （stats、primaryArmor、invisibility、speedLimits 等）一律保留——格式化映射
// （encyclopediaParamKey/RESEARCH_FIELD_KEYS）只决定标签与单位，不是可见性白名单，
// 未映射字段（dispersionFactors、terrainResistance 等）由 researchPathLabel 回退显示。
const RESEARCH_METADATA_PATH = /(?:^|\.)(?:tags|price|unlocks)$/

export function encyclopediaParameterRows(
  row: VehicleFlags & { chips?: DiffChange[] },
  detail?: unknown,
  topConfig?: string,
): DiffChange[] {
  return parameterRows(detail ? tankRows(detail, row) : (row.chips || []).filter(displayChange), topConfig).filter(change => {
    const path = change.displayPath || change.changePath || change.path || ''
    if (change.category === 'armor' || /^(?:armor|armorModel)\./.test(path)) return false
    if (change.old === 'changed' && change.new === 'changed') return false
    if (change.scope === 'research' || change.scope === 'research-module' || change.scope === 'config-change') {
      return !RESEARCH_METADATA_PATH.test(path)
    }
    return change.category !== 'geometry' && change.category !== 'other'
  })
}

export function isPitchChange(row: DiffChange) {
  const path = row.displayPath || row.changePath || row.path || ''
  return path === 'gun_depression' || path === 'gun_elevation' || path.startsWith('pitch_limits.')
}
