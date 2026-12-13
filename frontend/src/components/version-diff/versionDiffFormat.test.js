import { describe, expect, it } from 'vitest'
import {
  armorFaceLabel, armorRows, categoryLabel, deltaDiffValue, diffPathLabel, diffStatValues, faceLabel,
  fieldLabel, fmtDiffValue, mapMatchesFilter, moduleLabel, pairLabel, researchModuleChangeLabel, statusLabel,
  matchingTopConfig, needsTopConfig, onlyPairedConfig, parameterRows, tankMatchesFilter, tankRows,
} from './versionDiffFormat.js'
import { encyclopediaParameterRows } from './versionDiffParameterRows.js'

const MESSAGES = {
  // 条目名与坦克百科参数面板（agentTanks.params.*）一致
  'agentTanks.params.gunShotDispersionRadius': 'Dispersion (100m)',
  'agentTanks.params.gunShellReloadTime': 'Reload time',
  'agentTanks.params.gunCommonDamagePerMin': 'Damage per minute',
  'agentTanks.params.baseShellAvgDamage': 'Avg damage',
  'agentTanks.params.baseShellAvgPiercingPower': 'Avg piercing power',
  'agentTanks.params.gunAimingTime': 'Aiming time',
  'agentTanks.params.enginePower': 'Engine power',
  'agentTanks.params.turretRotationSpeed': 'Turret traverse speed',
  'agentTanks.params.maxHealth': 'Hit points',
  'agentTanks.params.gunClipShellCount': 'Clip capacity',
  'agentTanks.params.gunClipBurstReloadTime': 'Burst reload time',
  'agentTanks.params.gunClipShellReloadTime': 'Shell reload time',
  'agentTanks.params.gunBurstShellCount': 'Shells per burst',
  'agentTanks.params.stillInvisibility': 'Stationary concealment',
  'agentTanks.params.maxFrontSpeed': 'Forward speed',
  'agentTanks.params.maxBackSpeed': 'Reverse speed',
  'agentTanks.params.chassiRotationSpeed': 'Hull traverse speed',
  'agentTanks.params.circularVisionRadius': 'View range',
  'agentTanks.params.engineFireStartingChance': 'Engine fire chance',
  'agentTanks.params.movingInvisibility': 'Moving concealment',
  'agentTanks.params.weight': 'Weight',
  'versionDiff.fields.bbox': 'Bounding box',
  'versionDiff.fields.pitchLimits': 'Pitch limits',
  'versionDiff.fields.hullHealth': 'Hull HP',
  'versionDiff.fields.pitchSectorSpan': 'Sector span',
  'versionDiff.faces.rear': 'Rear',
  'agentTanks.params.gunPitchUpLimit': 'Elevation',
  'agentTanks.params.gunPitchDownLimit': 'Depression',
  'versionDiff.fields.tags': 'Tags',
  'versionDiff.modules.hull': 'Hull',
  'versionDiff.modules.chassis': 'Chassis',
  'versionDiff.modules.turret': 'Turret',
  'agentTanks.pen_far': 'Far-range penetration',
  'agentTanks.velocity': 'Shell speed',
  'agentTanks.module_dmg': 'Module damage',
  'agentTanks.normalization': 'Normalization angle',
  'agentTanks.ricochet': 'Ricochet angle',
  'versionDiff.fields.clip': 'Clip',
  'versionDiff.fields.engine': 'Engine',
  'versionDiff.fields.armorPlate': 'Plate',
  'versionDiff.fields.mechanics': 'Mechanics',
  'versionDiff.armor.hullFront': 'Hull front',
  'versionDiff.categories.research': 'Research',
  'versionDiff.categories.armor': 'Armor',
  'versionDiff.categories.equalizer': 'Equalizer',
  'versionDiff.equalizer.armor': 'Armor coefficient',
  'versionDiff.status.changed': 'Changed',
  'versionDiff.status.added': 'Added',
  'versionDiff.modules.gun': 'Gun',
  'versionDiff.faces.front': 'Front',
  'versionDiff.added': 'added',
  'agentTanks.dmg': 'Damage',
}
const t = key => MESSAGES[key] ?? key
const te = key => key in MESSAGES

const shellLabelFn = type => ({ ap: 'AP', ap_cr_premium: 'APCR', he: 'HE' }[type] || type)

it('renders research module add/remove labels with module name and level', () => {
  expect(researchModuleChangeLabel('gun:Turret_1/85 mm Zi-S-53:5', t, te)).toBe('Gun 85 mm Zi-S-53 (L5)')
  expect(researchModuleChangeLabel('turret:Turret_1:4', t, te)).toBe('Turret Turret_1 (L4)')
  expect(researchModuleChangeLabel('module:engines/V-2:1', t, te)).toBe('Engine V-2 (L1)')
  expect(researchModuleChangeLabel('module:chassis/T-34 mod. 1941:4', t, te)).toBe('Chassis T-34 mod. 1941 (L4)')
  expect(researchModuleChangeLabel('odd entry', t, te)).toBe('odd entry')
})

it('deduplicates shared encyclopedia fields only for the same client module and reading', () => {
  const key = { turretLocal: 128, gunLocal: 149 }
  const config = { path: 'reload_time', scope: 'config', config: key, old: Math.fround(16.88), new: 16.5 }
  const turret = { path: 'turret_health', scope: 'config', config: key, old: 400, new: 360 }
  const gunResearch = { path: 'gun:Donnola turret/60 mm OTO:9.stats.reloadTime', scope: 'research',
    moduleKey: key, old: 16.88, new: 16.5 }
  const turretResearch = { path: 'turret:Donnola turret:9.stats.maxHealth', scope: 'research',
    moduleKey: { turretLocal: 128 }, old: 400, new: 360 }
  const otherGun = { ...gunResearch, moduleKey: { ...key, gunLocal: 150 } }
  const otherValue = { ...gunResearch, old: 17 }
  const noIdentity = { ...gunResearch, moduleKey: undefined }
  expect(parameterRows([config, turret, gunResearch, turretResearch, otherGun, otherValue, noIdentity]))
    .toEqual([config, turret, otherGun, otherValue, noIdentity])
})

it('keeps one reading for shared pitch, hull and engine fields', () => {
  const config = { turretLocal: 119, gunLocal: 114 }
  const pitch = { path: 'pitch_limits', scope: 'config', config, old: { back: { max: 3 } }, new: { back: { max: 2 } } }
  const researchPitch = { path: 'gun:M47/105 mm:10.stats.pitchLimits.back.max', scope: 'research',
    moduleKey: config, old: 3, new: 2 }
  const hull = { path: 'weight', scope: 'config', config, old: 29000, new: 42150 }
  const researchHull = { path: 'hull.weight', scope: 'research', old: 29000, new: 42150 }
  const engine = { path: 'engines.Continental AV-1790-5B.power', scope: 'config', config, old: 785, new: 1000 }
  const researchEngine = { path: 'module:engines/Continental AV-1790-5B:10.stats.power', scope: 'research', old: 785, new: 1000 }
  const otherGun = { ...researchPitch, moduleKey: { ...config, gunLocal: 115 } }
  expect(parameterRows([pitch, researchPitch, hull, researchHull, engine, researchEngine, otherGun]))
    .toEqual([
      { ...pitch, old: 3, new: 2, displayPath: 'pitch_limits.back.max' },
      { ...hull, scope: 'vehicle', config: undefined, configLabel: undefined },
      { ...engine, scope: 'vehicle', config: undefined, configLabel: undefined },
      otherGun,
    ])
})

describe('versionDiffFormat values', () => {
  it('formats numbers, booleans, nulls and objects for display', () => {
    expect(fmtDiffValue(null)).toBe('—')
    expect(fmtDiffValue(undefined)).toBe('—')
    expect(fmtDiffValue(12)).toBe('12')
    expect(fmtDiffValue(1.234)).toBe('1.23')
    expect(fmtDiffValue(12.5)).toBe('12.5')
    expect(fmtDiffValue(150.25)).toBe('150.3')
    expect(fmtDiffValue(true)).toBe('✓')
    expect(fmtDiffValue(false)).toBe('—')
    expect(fmtDiffValue({ a: 1 })).toBe('{"a":1}')
    expect(fmtDiffValue({ text: 'x'.repeat(200) })).toHaveLength(138)
    expect(fmtDiffValue({ text: 'x'.repeat(200) }).endsWith('…')).toBe(true)
  })

  it('only reports a numeric delta with a sign', () => {
    expect(deltaDiffValue(100, 110)).toBe('+10')
    expect(deltaDiffValue(110, 100)).toBe('-10')
    expect(deltaDiffValue(1.5, 1.25)).toBe('-0.25')
    expect(deltaDiffValue(5, 5)).toBe('')
    expect(deltaDiffValue('5', 6)).toBe('')
  })

  it('labels fields, modules, faces and categories with fallbacks', () => {
    expect(fieldLabel('dispersion', t, te)).toBe('Dispersion (100m)')
    expect(fieldLabel('reload_time', t, te)).toBe('Reload time')
    expect(fieldLabel('unknown_field', t, te)).toBe('unknown_field')
    expect(moduleLabel('gun', t, te)).toBe('Gun')
    expect(faceLabel('front', t, te)).toBe('Front')
    expect(armorFaceLabel('hull.front', t, te)).toBe('Hull front')
    expect(categoryLabel('armor', t, te)).toBe('Armor')
    expect(statusLabel('changed', t, te)).toBe('Changed')
    expect(pairLabel({ from: { dataset: 'a' }, to: { dataset: 'b' } })).toBe('a → b')
  })
})

describe('versionDiffFormat change paths', () => {
  it('labels shell fields through the shell-name callback', () => {
    expect(diffPathLabel('shells.ap.penetration', t, te, shellLabelFn))
      .toBe('AP · Avg piercing power')
    expect(diffPathLabel('shells.he.damage', t, te, shellLabelFn))
      .toBe('HE · Avg damage')
  })

  it('labels armor plates and engine changes', () => {
    expect(diffPathLabel('armorModel.gun.2.added', t, te, shellLabelFn))
      .toBe('Gun · Plate #2 (added)')
    expect(diffPathLabel('engines.V-12-6B.power', t, te, shellLabelFn))
      .toBe('Engine V-12-6B · Engine power')
    expect(diffPathLabel('hp', t, te, shellLabelFn)).toBe('Hit points')
    expect(diffPathLabel('hull_hp', t, te, shellLabelFn)).toBe('Hull HP')
    expect(diffPathLabel('mechanics', t, te, shellLabelFn)).toBe('Mechanics')
    expect(diffPathLabel('equalizer.armor', t, te, shellLabelFn)).toBe('Armor coefficient')
    expect(categoryLabel('equalizer', t, te)).toBe('Equalizer')
  })

  it('routes bare configuration fields through the encyclopedia param names', () => {
    // 配置级 change.path 是裸字段：必须走 fieldLabel，不能原样回显。
    expect(diffPathLabel('reload_time', t, te, shellLabelFn)).toBe('Reload time')
    expect(diffPathLabel('dpm', t, te, shellLabelFn)).toBe('Damage per minute')
    expect(diffPathLabel('standard_damage', t, te, shellLabelFn)).toBe('Avg damage')
    expect(diffPathLabel('aim_time', t, te, shellLabelFn)).toBe('Aiming time')
    expect(diffPathLabel('weight', t, te, shellLabelFn)).toBe('Weight')
    expect(diffPathLabel('turret_traverse_speed', t, te, shellLabelFn)).toBe('Turret traverse speed')
  })

  it('labels research module stats with the encyclopedia names', () => {
    expect(diffPathLabel('research.gun:Panther II/8,8 cm Kw.K. 36 L/56:7.stats.reloadTime', t, te, shellLabelFn))
      .toBe('Gun Panther II/8,8 cm Kw.K. 36 L/56 · Reload time')
    expect(diffPathLabel('research.hull.hp', t, te, shellLabelFn)).toBe('Hull · Hit points')
    expect(diffPathLabel('research.bbox.chassis.max', t, te, shellLabelFn)).toBe('Chassis · Bounding box (max)')
    expect(diffPathLabel('research.gun:Lorraine 120/105 mm 105F:9.stats.pitchLimits.back.max', t, te, shellLabelFn))
      .toBe('Gun Lorraine 120/105 mm 105F · Rear · Depression')
    expect(diffPathLabel('research.invisibility.moving', t, te, shellLabelFn))
      .toBe('Moving concealment')
    expect(diffPathLabel('research.tags', t, te, shellLabelFn)).toBe('Tags')
  })
})

describe('versionDiffFormat rows', () => {
  const detail = {
    changes: [{ path: 'hp', category: 'survivability', old: 1500, new: 1600 }],
    configs: {
      configs: [
        {
          key: { gun: '85 mm Škoda 29', gunLocal: 106, turretLocal: 94 },
          changes: [
            { path: 'shells.ap.penetration', category: 'firepower', old: 200, new: 210 },
            { path: 'reload_time', category: 'firepower', old: 7, new: 6.5 },
          ],
        },
      ],
    },
    research: {
      changes: [{ path: 'modules.gun_2.research_cost', old: 10000, new: 9000 }],
    },
  }

  it('combines rarity flags into a single vehicle category transition', () => {
    const changes = [
      { path: 'is_premium', category: 'identity', old: true, new: false },
      { path: 'is_collector', category: 'identity', old: false, new: true },
    ]
    expect(tankRows({ changes })).toEqual([{
      path: 'vehicle_category', displayPath: 'vehicle_category', scope: 'summary',
      category: 'identity', old: 'premium', new: 'collector',
    }])
    const oneFlag = [changes[0]]
    const completeSchema = { added: {}, removed: {} }
    expect(tankRows({ changes: oneFlag, schema: completeSchema }, { collector: false })[0])
      .toMatchObject({ path: 'vehicle_category', old: 'premium', new: 'regular' })
    expect(tankRows({ changes: oneFlag, schema: { added: { is_collector: 1 }, removed: {} } }, { collector: false })[0].path)
      .toBe('is_premium')
  })

  it('merges summary, config and research changes without decoding the gun name into the path', () => {
    const rows = tankRows(detail)
    expect(rows.map(row => row.scope)).toEqual(['summary', 'config', 'config', 'research'])
    expect(rows[1].displayPath).toBe('shells.ap.penetration')
    expect(rows[1].configLabel).toBe('85 mm Škoda 29')
    expect(diffPathLabel(rows[1].displayPath, t, te, shellLabelFn))
      .toBe('AP · Avg piercing power')
  })

  it('flattens directional, plate and structure armor rows', () => {
    const rows = armorRows({
      summary: { 'hull.front': { old: 100, new: 120 } },
      model: {
        plates: [{ module: 'gun', plate: '1', old: 100, new: 110 }],
        addedPlates: [{ module: 'gun', plate: '2', thickness: 144 }],
        removedPlates: [{ module: 'hull', plate: '3', thickness: 40 }],
        primary: [{ module: 'hull', side: 'front', old: 100, new: 120 }],
        // model 级 spaced 的 old/new 是板件 id 列表 → 展开成逐板 新增/移除 行。
        spaced: [{ module: 'turret', old: ['5'], new: ['6'] }],
        chassis: [{ field: 'left_track', old: 30, new: 40 }],
      },
    })
    expect(rows.map(row => row.kind)).toEqual([
      'direction', 'plate', 'addedPlate', 'removedPlate', 'primary', 'configSpaced', 'configSpaced', 'chassis',
    ])
    const spacedRows = rows.filter(row => row.kind === 'configSpaced')
    expect(spacedRows).toEqual([
      { kind: 'configSpaced', module: 'turret', plate: '5', added: false },
      { kind: 'configSpaced', module: 'turret', plate: '6', added: true },
    ])
  })

  it('adds configuration-level plate and spaced rows from the config diff', () => {
    const rows = armorRows({ summary: {} }, { configs: { configs: [{
      key: { turret: 'Turret A', gun: 'Gun X', turretLocal: 1, gunLocal: 11 },
      changes: [
        { path: 'gun_plates', category: 'armor', old: { '5': 50 }, new: { '5': 60, '6': 90 } },
        { path: 'turret_spaced', category: 'armor', old: ['1'], new: ['2'] },
      ],
    }] } })
    expect(rows).toEqual([
      { kind: 'configPlate', module: 'gun', plate: '5', configKey: '1/11', configLabel: 'Turret A / Gun X', old: 50, new: 60 },
      { kind: 'configPlate', module: 'gun', plate: '6', configKey: '1/11', configLabel: 'Turret A / Gun X', old: null, new: 90 },
      { kind: 'configSpaced', module: 'turret', plate: '1', configKey: '1/11', configLabel: 'Turret A / Gun X', added: false },
      { kind: 'configSpaced', module: 'turret', plate: '2', configKey: '1/11', configLabel: 'Turret A / Gun X', added: true },
    ])
  })

  it('keeps configuration identity when multiple configs change the same plate', () => {
    const rows = armorRows({ summary: {} }, { configs: { configs: [
      {
        // 同一门炮装在两个炮塔：只显示炮名无法区分，必须带炮塔（缺名回退 local id）。
        key: { turret: 'Turret A', gun: 'Gun X', turretLocal: 1, gunLocal: 9 },
        changes: [{ path: 'gun_plates', category: 'armor', old: { '5': 50 }, new: { '5': 60 } }],
      },
      {
        key: { gun: 'Gun X', turretLocal: 2, gunLocal: 9 },
        changes: [{ path: 'gun_plates', category: 'armor', old: { '5': 70 }, new: { '5': 80 } }],
      },
    ] } })
    expect(rows).toEqual([
      { kind: 'configPlate', module: 'gun', plate: '5', configKey: '1/9', configLabel: 'Turret A / Gun X', old: 50, new: 60 },
      { kind: 'configPlate', module: 'gun', plate: '5', configKey: '2/9', configLabel: '#2 / Gun X', old: 70, new: 80 },
    ])
    expect(new Set(rows.map(row => `${row.configKey}-${row.module}-${row.plate}`)).size).toBe(2)
  })

  it('skips configuration rows already covered by model-level rows (no duplicates)', () => {
    const rows = armorRows(
      {
        summary: {},
        model: {
          plates: [{ module: 'gun', plate: '5', old: 50, new: 60 }],
          addedPlates: [{ module: 'gun', plate: '6', thickness: 90 }],
          removedPlates: [], primary: [], spaced: [], chassis: [], changed: true,
        },
      },
      { configs: { configs: [{
        key: { gun: 'X' },
        changes: [
          { path: 'gun_plates', category: 'armor', old: { '5': 50, '7': 30 }, new: { '5': 60, '6': 90, '7': 35 } },
        ],
      }] } },
    )
    expect(rows.filter(row => row.kind === 'configPlate').map(row => row.plate)).toEqual(['7'])
    expect(rows.some(row => row.plate === '5' && row.kind === 'configPlate')).toBe(false)
    expect(rows.some(row => row.plate === '6' && row.kind === 'configPlate')).toBe(false)
  })

  it('keeps every configuration row and drops the duplicate model row in multi-config tanks', () => {
    // 多配置车的 model 炮/塔行没有配置身份（3D 也不能用它定位配置）：同值的配置行必须保留，
    // model 行移除；数值不同的配置行同样保留。
    const model = {
      plates: [{ module: 'gun', plate: '5', old: 50, new: 60 }],
      addedPlates: [], removedPlates: [], primary: [], spaced: [], chassis: [], changed: true,
    }
    const config = (turretLocal, oldValue, newValue) => ({
      key: { gun: 'Gun X', turretLocal, gunLocal: 9 },
      changes: [{ path: 'gun_plates', category: 'armor', old: { '5': oldValue }, new: { '5': newValue } }],
    })
    const rows = armorRows({ summary: {}, model }, { configs: { configs: [config(1, 50, 60), config(2, 70, 80)] } })
    expect(rows.filter(row => row.kind === 'plate')).toEqual([])
    expect(rows.filter(row => row.kind === 'configPlate')).toEqual([
      { kind: 'configPlate', module: 'gun', plate: '5', configKey: '1/9', configLabel: '#1 / Gun X', old: 50, new: 60 },
      { kind: 'configPlate', module: 'gun', plate: '5', configKey: '2/9', configLabel: '#2 / Gun X', old: 70, new: 80 },
    ])
    // 同数值、不同配置：两条配置行都要保留，不能只剩一条无配置的 model 行。
    const same = armorRows({ summary: {}, model }, { configs: { configs: [config(1, 50, 60), config(2, 50, 60)] } })
    expect(same.filter(row => row.kind === 'plate')).toEqual([])
    expect(same.filter(row => row.kind === 'configPlate').map(row => row.configKey)).toEqual(['1/9', '2/9'])
  })

  it('filters tanks by status, category and model-only rows', () => {
    expect(tankMatchesFilter({ status: 'added', categories: ['added'] }, 'all')).toBe(true)
    expect(tankMatchesFilter({ status: 'changed', categories: ['armor'] }, 'armor')).toBe(true)
    expect(tankMatchesFilter({ status: 'changed', categories: ['armor'] }, 'research')).toBe(false)
    expect(tankMatchesFilter({ status: 'modelOnly', categories: ['model'] }, 'modelOnly')).toBe(true)
    expect(mapMatchesFilter({ categories: ['scenery'] }, 'scenery')).toBe(true)
    expect(mapMatchesFilter({ categories: ['scenery'] }, 'lighting')).toBe(false)
  })
})
describe('parameterRows', () => {
  it('keeps unmapped gameplay research rows and drops economy/tree metadata', () => {
    const detail = {
      changes: [],
      configs: { configs: [] },
      research: {
        changes: [
          { path: 'tags', category: 'research', old: ['a'], new: ['b'] },
          { path: 'gun:T/85 mm:5.stats.dispersionFactors.afterShot', category: 'research', old: 1.2, new: 1.1 },
          { path: 'gun:T/85 mm:5.price', category: 'research', old: 100, new: 90 },
          { path: 'gun:T/85 mm:5.unlocks', category: 'research', old: [], new: ['x'] },
          { path: 'invisibility.firePenalty', category: 'research', old: 0.1, new: 0.2 },
          { path: 'module:chassis/T-34:4.stats.terrainResistance', category: 'research', old: [1.1], new: [1.0] },
        ],
      },
    }
    const paths = encyclopediaParameterRows({ chips: [] }, detail)
      .map(row => row.displayPath || row.path)
    expect(paths).toEqual([
      'research.gun:T/85 mm:5.stats.dispersionFactors.afterShot',
      'research.invisibility.firePenalty',
      'research.module:chassis/T-34:4.stats.terrainResistance',
    ])
  })
  const change = (path, old, next) => ({ path, old, new: next, category: 'firepower' })
  const penetration = change('shells.ap.penetration', 225, 205)
  const engine = change('engines.Ford GAA.power', 490, 520)

  it('uses the shared top identity across versions, retains different configs and keeps far penetration', () => {
    const stock = { turret_local: 63, gun_local: 46 }
    const top = { turret_local: 64, gun_local: 8 }
    const detail = {
      changes: [penetration],
      configs: { configs: [
        { key: { turretLocal: 64, gunLocal: 8 }, changes: [penetration, change('shells.ap.penetration_far', 195, 185), engine] },
        { key: { turretLocal: 63, gunLocal: 46 }, changes: [penetration, engine] },
      ] },
    }
    expect(needsTopConfig(detail)).toBe(true)
    const topId = matchingTopConfig([stock, top], [stock, top])
    expect(topId).toBe('64/8')
    expect(matchingTopConfig([stock, top], [top, stock])).toBeUndefined()
    expect(matchingTopConfig([stock, top, top], [stock, top])).toBeUndefined()
    const rows = parameterRows(tankRows(detail), topId)
    expect(rows.filter(row => row.path === penetration.path).map(row => row.config.gunLocal)).toEqual([8, 46])
    expect(rows.filter(row => row.path === 'shells.ap.penetration_far')).toHaveLength(1)
    expect(rows.filter(row => row.path === engine.path)).toMatchObject([{ scope: 'vehicle' }])
    expect(parameterRows(tankRows(detail)).filter(row => row.path === penetration.path)).toHaveLength(3)
    expect(onlyPairedConfig({ configs: [detail.configs.configs[0]], unpairedOld: [stock] })).toBeUndefined()
  })

  it('shows each changed pitch limit once and suppresses the derived AP damage field', () => {
    const detail = {
      changes: [change('gun_depression', 7, 10), change('shells.ap.damage', 135, 130)],
      configs: { configs: [{
        key: { turretLocal: 121, gunLocal: 117 },
        changes: [
          change('pitch_limits', { min: -20, max: 7, back: { min: -18, max: 3, range: 35 } },
            { min: -20, max: 10, back: { min: -18, max: 2, range: 30 } }),
          change('standard_damage', 135, 130),
          change('shells.ap.damage', 135, 130),
        ],
      }] },
    }
    const rows = parameterRows(tankRows(detail), onlyPairedConfig(detail.configs))
    expect(rows.map(row => row.displayPath)).toEqual([
      'pitch_limits.max', 'shells.ap.damage', 'pitch_limits.back.max', 'pitch_limits.back.range',
    ])
    expect(rows.filter(isPitch => isPitch.displayPath.startsWith('pitch_limits.'))
      .map(row => diffPathLabel(row.displayPath, t, te))).toEqual(['Depression', 'Rear · Depression', 'Rear · Sector span'])
  })
})

describe('diffStatValues', () => {
  const translate = (key, params) => {
    if (key.endsWith('upgrade_percentage_points')) return params.value + ' pp'
    return key.slice(key.lastIndexOf('.') + 1)
  }
  it('formats identity fields as localized before and after values', () => {
    const translate = key => ({
      'versionDiff.fields.isPremium': 'Premium vehicle',
      'versionDiff.fields.isCollector': 'Collector vehicle',
      'agentTanks.nations.usa': 'USA',
      'agentTanks.types.light': 'Light tank',
    }[key] || key)
    expect(diffStatValues('vehicle_category', 'premium', 'collector', translate))
      .toMatchObject({ old: 'Premium vehicle', new: 'Collector vehicle', delta: '', good: null })
    expect(diffStatValues('tier', 8, 9, translate))
      .toMatchObject({ old: 'VIII', new: 'IX', delta: '', good: null })
    expect(diffStatValues('type', 'lightTank', 'heavyTank', translate, null, key => key === 'agentTanks.types.light').old)
      .toBe('Light tank')
    expect(diffStatValues('nation', 'usa', 'european', translate, null, key => key === 'agentTanks.nations.usa').old).toBe('USA')
  })

  it('uses schema units for shell, config and research fields including dotted names', () => {
    expect(diffStatValues('shells.ap.penetration', 258, 248, translate)).toEqual({
      old: '258', new: '248', delta: '-10', unit: 'MILLIMETER', good: null,
    })
    expect(diffStatValues('engines.Ford GAA.power', 490, 520, translate).unit).toBe('HORSE_POWER')
    expect(diffStatValues('research.gun:Turm-Panther/7,5 cm Kw.K. L/100:8.stats.reloadTime', 5.129, 4.92, translate))
      .toEqual({ old: '5.129', new: '4.92', delta: '-0.209', unit: 'SECOND', good: null })
  })
  it('expresses gun pitch and the delta in the same direction as the encyclopedia', () => {
    expect(diffStatValues('pitch_limits.min', -18, -20, translate))
      .toEqual({ old: '18', new: '20', delta: '+2', unit: 'DEGREE', good: null })
    expect(diffStatValues('pitch_limits.max', 7, 10, translate))
      .toEqual({ old: '7', new: '10', delta: '+3', unit: 'DEGREE', good: null })
    expect(diffStatValues('research.gun:M47 Chevalier/105 mm CN-105-F1:10.stats.pitchLimits.back.range', 35, 30, translate))
      .toEqual({ old: '35', new: '30', delta: '-5', unit: 'DEGREE', good: null })
  })
  it('uses the encyclopedia rules for positive, inverted and neutral deltas', () => {
    const format = {
      gunShellReloadTime: { biggerIsBetter: false },
      gunPitchUpLimit: {},
      baseShellAvgPiercingPower: {},
      gunCommonDamagePerMin: {},
    }
    const good = (path, old, next) => diffStatValues(path, old, next, translate, format).good
    expect(good('reload_time', 5, 4)).toBe(true)
    expect(good('reload_time', 4, 5)).toBe(false)
    expect(good('research.gun:Gun Name:7.stats.reloadTime', 5, 4)).toBe(true)
    expect(good('pitch_limits.min', -18, -20)).toBe(true)
    expect(good('shells.ap.penetration', 225, 205)).toBe(false)
    expect(good('dpm', 1500, 1600)).toBe(true)
    expect(good('pitch_limits.back.range', 35, 30)).toBeNull()
    expect(good('unknown', 6, 7)).toBeNull()
    expect(good('reload_time', 5, 5)).toBeNull()
  })
  it('converts kilograms and fractions uniformly, and keeps unknown paths unitless', () => {
    expect(diffStatValues('research.hull.weight', 35000, 35004, translate))
      .toEqual({ old: '35', new: '35.004', delta: '+0.004', unit: 'TON', good: null })
    expect(diffStatValues('research.invisibility.moving', 0.12, 0.14, translate))
      .toEqual({ old: '12', new: '14', delta: '+2 pp', unit: 'PERCENT', good: null })
    expect(diffStatValues('modded.power', 490, 520, translate).unit).toBe('')
  })
})
