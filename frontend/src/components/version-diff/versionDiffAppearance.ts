/**
 * 版本变更页的外观条目的类别、名称和字段标签。
 * 只做纯数据转换，便于单测；不依赖 Vue 或网络。
 */
import type { Exists, Translate } from './versionDiffFormat.js'

export interface AppearanceVehicle {
  id: string | number
  name?: string
  [key: string]: unknown
}

export interface AppearanceItem {
  stem?: string
  icon?: string
  kind?: string[]
  group?: string
  vehicles?: AppearanceVehicle[]
  [key: string]: unknown
}

export interface AppearanceChangeRow {
  id: string
  field: string
  status: string
  item: AppearanceItem
  old?: unknown
  new?: unknown
  kind?: string
  affectedVehicles?: string[]
  vehicleScoped?: boolean
  vehicles?: Record<'added' | 'removed', Array<{ id: string; name: string }>>
  [key: string]: unknown
}

export type AppearanceKind = 'voiceover' | 'garage' | 'attachment' | 'skin' | 'camo'

const CAMO_SEASONS = new Set(['desert', 'summer', 'winter'])

export function appearanceKind(item: AppearanceItem): AppearanceKind {
  const kind = (item.kind || []).map(String)
  if (kind.includes('voiceover')) return 'voiceover'
  if (kind.includes('garage')) return 'garage'
  if (kind.includes('customization')) return 'attachment'
  if (item.group === 'legendary' && kind.some(value => CAMO_SEASONS.has(value))) return 'skin'
  return 'camo'
}

export function appearanceKindLabel(item: AppearanceItem, t: Translate, te: Exists): string {
  const key = `versionDiff.appearanceKinds.${appearanceKind(item)}`
  return te(key) ? t(key) : appearanceKind(item)
}

export function appearanceGroupLabel(item: AppearanceItem, t: Translate, te: Exists): string {
  if (!item.group) return ''
  const key = `versionDiff.rarity.${item.group}`
  return te(key) ? t(key) : String(item.group)
}

export function appearanceVehicleText(item: AppearanceItem): string {
  const names = (item.vehicles || [])
    .map(vehicle => vehicle.name || `#${vehicle.id}`)
    .filter(Boolean)
  return names.length ? names.join(' · ') : ''
}

export function appearanceDescription(item: AppearanceItem, locale: string): string {
  const lang = locale.startsWith('zh') ? 'zh' : locale.startsWith('ru') ? 'ru' : 'en'
  const keys = [`description_${lang}`, 'description_en', 'description_zh', 'description_ru']
  for (const key of keys) {
    const value = item[key]
    if (typeof value === 'string' && value.trim()) return value
  }
  return ''
}

export function appearanceFieldLabel(field: string, t: Translate, te: Exists): string {
  const key = `versionDiff.items.appearanceFields.${field}`
  return te(key) ? t(key) : field
}