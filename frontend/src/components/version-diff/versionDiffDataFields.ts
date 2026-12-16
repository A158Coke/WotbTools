import type { Exists, Translate } from './versionDiffFormat.js'

export const RESEARCH_FIELD_KEYS: Record<string, string> = {
  'speedLimits.forward': 'agentTanks.params.maxFrontSpeed',
  'speedLimits.backward': 'agentTanks.params.maxBackSpeed',
  hasTurret: 'versionDiff.fields.hasTurret',
  terrainResistance: 'versionDiff.fields.terrainResistance',
  invisibilityFactorAtShot: 'versionDiff.fields.shotFactor',
  'dispersionFactors.afterShot': 'agentTanks.params.dispersionShooting',
  'dispersionFactors.turretRotation': 'agentTanks.params.dispersionTurretTraversing',
  'dispersionFactors.whileGunDamaged': 'agentTanks.params.dispersionGunDamaged',
  shotDispersionRadius: 'agentTanks.params.gunShotDispersionRadius',
  circularVisionRadius: 'agentTanks.params.circularVisionRadius',
  fireStartingChance: 'agentTanks.params.engineFireStartingChance',
  reloadTime: 'agentTanks.params.gunShellReloadTime',
  aimingTime: 'agentTanks.params.gunAimingTime',
  power: 'agentTanks.params.enginePower',
  maxHealth: 'agentTanks.params.maxHealth',
  rotationSpeed: 'agentTanks.params.turretRotationSpeed',
  hp: 'agentTanks.params.maxHealth',
  weight: 'agentTanks.params.weight',
  tags: 'versionDiff.fields.tags',
  turretOrigin: 'versionDiff.fields.turretOrigin',
}

const dataKeys: Record<string, string> = {
  'stats.maxHealth': 'vehicleCard.legacyGunHealth',
  'stats.clip': 'fields.clip',
  'stats.pitchLimits.back': 'fields.pitchBack',
  'stats.pitchLimits.front': 'fields.pitchFront',
  'stats.pitchLimits.transition': 'fields.pitchTransition',
  'effects.lobbyIcon': 'fields.lobbyIcon',
  'auxiliaryGun.reloadTime': 'fields.auxReload',
  'auxiliaryGun.shots': 'fields.auxShots',
  gun_thickness: 'fields.gunThickness',
}

export function dataFieldLabel(path: string, t: Translate, te: Exists) {
  const key = 'versionDiff.' + (dataKeys[path] ?? 'fields.' + path.split('.').at(-1))
  return te(key) ? t(key) : path
}

const propertyKeys: Record<string, string> = {
  traverse_speed: 'agentTanks.params.chassiRotationSpeed',
  resistance_hard: 'versionDiff.fields.resistanceHard',
  resistance_medium: 'versionDiff.fields.resistanceMedium',
  resistance_soft: 'versionDiff.fields.resistanceSoft',
  weight: 'versionDiff.fields.moduleWeight',
  power: 'agentTanks.params.enginePower',
  fire_chance: 'agentTanks.params.engineFireStartingChance',
  speed: 'agentTanks.velocity',
  damage: 'agentTanks.params.baseShellAvgDamage',
  penetration: 'agentTanks.params.baseShellAvgPiercingPower',
  penetration_far: 'agentTanks.pen_far',
  type_id: 'versionDiff.fields.shellType',
  maxDistance: 'versionDiff.fields.range',
}

function propertyValue(key: string, value: unknown, t: Translate) {
  if (typeof value !== 'number') return String(value)
  if (key === 'type_id') return ['AP', 'APCR', 'HEAT', 'HE'][value] ?? String(value)
  if (key === 'fire_chance') return Number((value * 100).toFixed(3)) + '%'
  if (key === 'weight') return Number((value / 1000).toFixed(3)) + ' ' + t('agentTanks.units.TON')
  return String(Number(value.toFixed(4)))
}

// Keep module boundaries and client order. No attempt to pair modules by similar stats.
export function structuredValue(path: string, value: unknown, t: Translate): string | undefined {
  if (!value || typeof value !== 'object') return
  if (path.endsWith('.stats.terrainResistance') && Array.isArray(value)) return value.join(' / ')
  const shots = path === 'auxiliaryGun.shots'
  if (!shots && path !== 'tracks' && !path.startsWith('engines.')) return
  const entries = Array.isArray(value) ? value : [value]
  if (!entries.length || entries.some(item => !item || typeof item !== 'object')) return
  return entries.map(item => {
    const properties = Object.entries(item)
      .filter(([key]) => !['name', 'stem', 'module_id'].includes(key))
      .map(([key, val]) => (propertyKeys[key] ? t(propertyKeys[key]) : key) + ' ' + propertyValue(key, val, t))
    return [item.name, ...properties].filter(Boolean).join(' · ')
  }).join(' / ')
}
