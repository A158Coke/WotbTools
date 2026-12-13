import { computed, nextTick, ref, watch, type Ref } from 'vue'
import { useDesktopFill } from '../composables/useDesktopFill.js'
import { useBreakpoint } from '../composables/useBreakpoint.js'
import { Feature } from '../app/featureCapabilities.js'
import { useFeatureGate } from '../composables/useFeatureGate.js'
import { getScrollRoot } from '../shared/scrollRoot.js'
import { useAuth } from '../composables/useAuth.js'
import { replayValueLabel } from '../utils/display.js'
import { HUNDRED_VEHICLES } from '../utils/hundredVehicles.js'
import type { parseHofQuery } from '../utils/hofQuery.js'

export type Translate = (key: string, params?: Record<string, unknown>) => string
export type TranslateExists = (key: string) => boolean
export type HofQuery = ReturnType<typeof parseHofQuery>
export type TierXVehicle = (typeof HUNDRED_VEHICLES)[number]
export interface FilterChip { key: string, label: string }
export interface PickerOption { id: number, label: string, hint: string }
export type HofBoardLayout = 'table' | 'cards'

export function useHofBoardLayout() {
  const fill = useDesktopFill()
  const { isCompact, isExpanded } = useBreakpoint()
  const useCompactFilters = computed(() => isCompact.value || (fill.value && !isExpanded.value))
  return { fill, isCompact, useCompactFilters }
}

export function useHofBoardViewMode(
  getPropLayout: () => HofBoardLayout | undefined,
  emitLayout: (value: HofBoardLayout) => void,
  isCompact: Readonly<Ref<boolean>>,
) {
  const localLayout = ref<HofBoardLayout>('table')
  const activeLayout = computed<HofBoardLayout>({
    get: () => getPropLayout() ?? localLayout.value,
    set: (value) => {
      localLayout.value = value
      emitLayout(value)
    },
  })
  const showCards = computed(() => isCompact.value && activeLayout.value === 'cards')
  return { activeLayout, showCards }
}

export function useHofAccess() {
  const { isAuthenticated, login } = useAuth()
  const { availability, requireFeature } = useFeatureGate()
  const hofAvailability = computed(() => availability(Feature.HALL_OF_FAME))
  function requireHofOnline() { return requireFeature(Feature.HALL_OF_FAME) }
  function requireLogin() {
    if (!requireHofOnline()) return false
    if (isAuthenticated()) return true
    login('hof')
    return false
  }
  return { hofAvailability, isAuthenticated, requireHofOnline, requireLogin }
}

export function useHofEpoch(hofAvailability: Readonly<Ref<{ available: boolean }>>, onLost: () => void) {
  let epoch = 0
  watch(() => hofAvailability.value.available, (available) => {
    if (available) return
    epoch++
    onLost()
  })
  return () => epoch
}

export function uniqueValues<T>(values: readonly (T | null | undefined | '')[]): T[] {
  return [...new Set(values.filter((value): value is T => Boolean(value)))].sort()
}

export function vehicleHint(...parts: string[]) {
  return parts.filter(Boolean).join(' · ')
}

export function vehicleValueLabel(t: Translate, te: TranslateExists, value: string | null | undefined): string {
  return value ? replayValueLabel(t, te, value) : ''
}

export function tierXPickerOption(t: Translate, te: TranslateExists, vehicle: TierXVehicle): PickerOption {
  return {
    id: vehicle.id,
    label: vehicle.name,
    hint: vehicleHint(vehicleValueLabel(t, te, vehicle.nation), vehicleValueLabel(t, te, vehicle.vehicleType)),
  }
}

export function withDraftVehicle(candidates: readonly TierXVehicle[], draftVehicleId: number | null): readonly TierXVehicle[] {
  const draftVehicle = HUNDRED_VEHICLES.find(vehicle => vehicle.id === Number(draftVehicleId))
  if (!draftVehicle || candidates.some(vehicle => vehicle.id === draftVehicle.id)) return candidates
  return [draftVehicle, ...candidates].sort((a, b) => a.name.localeCompare(b.name))
}

export function vehicleChips(t: Translate, te: TranslateExists, nation: string, type: string, vehicleName: string): FilterChip[] {
  return compactChips([
    nation && { key: 'nation', label: vehicleValueLabel(t, te, nation) },
    type && { key: 'type', label: vehicleValueLabel(t, te, type) },
    vehicleName && { key: 'vehicle', label: vehicleName },
  ])
}

export function compactChips(chips: readonly (FilterChip | '' | 0 | false | null | undefined)[]): FilterChip[] {
  return chips.filter((chip): chip is FilterChip => Boolean(chip))
}

export function findVehicleStatus<T extends { vehicleId: number }>(items: readonly T[] | null | undefined, vehicleId: number | string | null | undefined): T | null {
  if (!vehicleId) return null
  return (items || []).find(item => Number(item.vehicleId) === Number(vehicleId)) || null
}

export function pageTotalItems(res: { totalItems?: number | null } | null | undefined): number | null {
  const total = res?.totalItems
  return Number.isInteger(total) ? Number(total) : null
}

export function rankClass(rank: number | null | undefined) {
  return rank === 1 ? 'rk-gold' : rank === 2 ? 'rk-silver' : rank === 3 ? 'rk-bronze' : ''
}

export function formatHofNumber(value: number | string | null | undefined) {
  const number = Number(value)
  return Number.isFinite(number) ? number.toLocaleString() : '—'
}

export function formatHofWinRate(value: number | string | null | undefined) {
  const number = Number(value)
  return Number.isFinite(number)
    ? `${number.toLocaleString(undefined, { maximumFractionDigits: 2 })}%`
    : '—'
}

export function fmtDate(s: string | null | undefined) {
  if (!s) return ''
  const d = new Date(s)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined
  return typeof error.code === 'string' ? error.code : undefined
}

export function scrollBoardIntoView(paneRef: Readonly<Ref<HTMLElement | null>>) {
  nextTick(() => {
    const pane = paneRef.value
    const body = pane?.querySelector<HTMLElement>('[data-scroll-id]')
    if (!pane || !body) return
    const main = getScrollRoot()
    if (main?.contains(pane) && pane.closest('[data-scroll-mode="pane"]')) {
      body.scrollTo({ top: 0, left: 0 })
      return
    }
    const board = body.querySelector<HTMLElement>('[data-hof-board]') ?? body
    const inset = parseFloat(getComputedStyle(board).scrollMarginTop) || 0
    const delta = board.getBoundingClientRect().top - (main?.getBoundingClientRect().top ?? 0) - inset
    if (delta < 0) (main ?? window).scrollBy({ top: delta, behavior: 'instant' })
  })
}

export function replayFileKey(file: File) {
  return `${file.name}\u0000${file.size}\u0000${file.lastModified}`
}

export const REPLAY_EVIDENCE_COUNT = 5

export function mergeReplayFiles(existing: readonly File[], files: readonly File[]) {
  if (files.some(file => !file.name.toLowerCase().endsWith('.wotbreplay'))) {
    return { error: 'type' as const, additions: [], duplicateCount: 0 }
  }
  const knownKeys = new Set(existing.map(replayFileKey))
  const additions: File[] = []
  let duplicateCount = 0
  for (const file of files) {
    const key = replayFileKey(file)
    if (knownKeys.has(key)) {
      duplicateCount++
      continue
    }
    knownKeys.add(key)
    additions.push(file)
  }
  if (existing.length + additions.length > REPLAY_EVIDENCE_COUNT) {
    return { error: 'limit' as const, additions: [], duplicateCount }
  }
  return { error: null, additions, duplicateCount }
}

export function takeInputFiles(event: Event): File[] {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  return files
}
