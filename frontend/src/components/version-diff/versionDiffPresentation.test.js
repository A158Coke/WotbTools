import { describe, expect, it } from 'vitest'
import { encyclopediaParameterRows, tankRows } from './versionDiffParameterRows.js'
import { diffPathLabel, diffStatValues } from './versionDiffFormat.js'
import { dataFieldLabel, structuredValue } from './versionDiffDataFields.js'
import messages from '../../locales/feature-messages.json'

const barrel = 'research.gun:T/85 mm:8.stats.maxHealth'

describe('version comparison presentation', () => {
  it('requires two numeric barrel readings in both summary chips and detail', () => {
    const changes = [
      { path: barrel, old: null, new: 100 }, { path: barrel, old: 110, new: null },
      { path: barrel, old: 0, new: 120 }, { path: 'hp', old: 750, new: 800 },
    ]
    for (const rows of [encyclopediaParameterRows({ chips: changes }), encyclopediaParameterRows({}, { changes })]) {
      expect(rows.map(row => row.old)).toEqual([0, 750])
    }
  })

  it('excludes geometry but retains armor, mobility, and turret HP', () => {
    const paths = ['bbox.hull.min', 'bbox.chassis.max', 'turretOrigin', 'turret:T:8.stats.bbox.max',
      'module:chassis/T:8.stats.hullPosition', 'turret:T:8.stats.maxHealth', 'module:chassis/T:8.stats.rotationSpeed']
    const detail = {
      changes: ['model_origins', 'collision_boxes', 'gun_collision', 'armor.hull.front'].map(path => ({ path })),
      research: { changes: paths.map(path => ({ path, old: 10, new: 20 })) },
    }
    expect(tankRows(detail).map(row => row.path)).toEqual(['armor.hull.front', ...paths.slice(-2)])
    expect(encyclopediaParameterRows({}, detail).map(row => row.path)).toEqual(paths.slice(-2))
  })

  it.each(['zh', 'en', 'ru'])('localizes the supertest fields in %s and keeps unknown keys', locale => {
    const t = key => key.split('.').reduce((data, part) => data?.[part], messages[locale])
    const te = key => typeof t(key) === 'string'
    for (const key of ['stats.clip', 'stats.pitchLimits.front', 'stats.pitchLimits.transition', 'gun_thickness',
      'effects.lobbyIcon', 'auxiliaryGun.reloadTime', 'auxiliaryGun.shots', 'script.params.pitchLimits']) {
      expect(dataFieldLabel(key, t, te)).not.toBe(key)
    }
    expect(dataFieldLabel('future.unknown', t, te)).toBe('future.unknown')
    for (const path of ['research.hasTurret', 'research.module:chassis/T:8.stats.terrainResistance',
      'research.turret:T:8.primaryArmor.sides', 'research.gun:T/G:8.stats.invisibilityFactorAtShot',
      'shells.ap.damage_top', 'shells.ap.penetration_top']) {
      expect(diffPathLabel(path, t, te)).not.toContain(path.split('.').at(-1))
    }
    const shots = structuredValue('auxiliaryGun.shots', [{ type_id: 1, speed: 840 }], key => t(key) || key)
    expect(shots).toContain('APCR')
    expect(shots).toContain('840')
    expect(diffStatValues('tracks', [{ name: 'T', resistance_hard: 1 }], [{ name: 'T', resistance_hard: 2 }], t).new)
      .toBe('T · ' + t('versionDiff.fields.resistanceHard') + ' 2')
  })
})
