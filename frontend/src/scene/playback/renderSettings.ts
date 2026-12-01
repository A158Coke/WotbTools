import { shadowQualityEligible, type QualityKey } from './quality.js'

export interface Replay3DSettings {
  qualityKey: QualityKey
  logdepth: boolean
  dynres: boolean
  armorHighlight: boolean
  contactShadows: boolean
  battleSound: boolean
}

export interface RenderSettingsPatch {
  qualityKey?: QualityKey
  logdepth?: boolean
  dynres?: boolean
  contactShadows?: boolean
  armorHighlight?: boolean
}

export type RenderTarget = Required<Pick<RenderSettingsPatch, 'qualityKey' | 'logdepth' | 'dynres' | 'contactShadows'>>

export type SettingsPhase = 'idle' | 'loading' | 'queued' | 'building' | 'inactive' | 'failed'

export function renderSettingsLocked(phase: SettingsPhase): boolean {
  return phase === 'queued' || phase === 'building' || phase === 'inactive' || phase === 'failed'
}

export function changedRenderSettings(target: RenderTarget, previous: RenderTarget): RenderSettingsPatch {
  const patch: RenderSettingsPatch = {}
  if (target.qualityKey !== previous.qualityKey) patch.qualityKey = target.qualityKey
  if (target.logdepth !== previous.logdepth) patch.logdepth = target.logdepth
  if (target.dynres !== previous.dynres) patch.dynres = target.dynres
  if (target.contactShadows !== previous.contactShadows) patch.contactShadows = target.contactShadows
  return patch
}

// One replacement may build while a superseded decoder drains. Count the underlying
// world build until it settles, independently of the Save promise returned to the UI.
export function createRenderBuildRunner() {
  let running = 0
  const slots = new EventTarget()
  return async (signal: AbortSignal, build: () => Promise<boolean>): Promise<boolean> => {
    while (running >= 2 && !signal.aborted) {
      await new Promise<void>(resolve => {
        function wake() {
          slots.removeEventListener('available', wake)
          signal.removeEventListener('abort', wake)
          resolve()
        }
        slots.addEventListener('available', wake)
        signal.addEventListener('abort', wake)
      })
    }
    if (signal.aborted) return false
    running++
    try { return await build() } finally {
      running--
      slots.dispatchEvent(new Event('available'))
    }
  }
}

export interface SessionRenderSettings {
  confirmed(): RenderTarget
  resolve(patch: RenderSettingsPatch, pending?: RenderTarget): RenderTarget
  configure(target: RenderTarget): void
  commit(target: RenderTarget): 'saved' | 'warning'
  capture(): { restore(): void; playing: boolean }
  disposeCore(): void
  refreshLive(): void
  freeze(): void
  thaw(): void
  drawable(): boolean
  prepareHandoff(): { playing?: boolean; commit(): void } | undefined
  draw(): void
  recorderPending(): boolean
}

export type ApplyResult =
  | { status: 'noop' | 'superseded' }
  | { status: 'applied'; mode: 'live' | 'rebuilt'; persistence: 'saved' | 'warning' }
  | { status: 'deferred'; reason: 'inactive' | 'loading' }
  | { status: 'failed'; message: string }

export function requiresRenderBuild(a: RenderTarget, b: RenderTarget): boolean {
  return a.qualityKey !== b.qualityKey || a.logdepth !== b.logdepth
    || (a.contactShadows !== b.contactShadows && shadowQualityEligible(b.qualityKey))
}

export interface ReplaySettingsLive {
  armorHighlight?: boolean
  battleSound?: boolean
}

export interface ReplaySettingsDiff {
  changed: boolean
  live: ReplaySettingsLive
  render: RenderSettingsPatch | null
}

export function replaySettingsDiff(draft: Replay3DSettings, current: Replay3DSettings): ReplaySettingsDiff {
  const render = changedRenderSettings(draft, current)

  const live: ReplaySettingsLive = {}
  if (draft.armorHighlight !== current.armorHighlight) live.armorHighlight = draft.armorHighlight
  if (draft.battleSound !== current.battleSound) live.battleSound = draft.battleSound

  const renderChanged = Object.keys(render).length > 0
  return {
    changed: renderChanged || live.armorHighlight !== undefined || live.battleSound !== undefined,
    live,
    render: renderChanged ? render : null,
  }
}

export function buildRenderSettingsReloadUrl(href: string, patch: RenderSettingsPatch): URL {
  const url = new URL(href)
  if (patch.qualityKey !== undefined) url.searchParams.set('q', patch.qualityKey)
  if (patch.logdepth !== undefined && url.searchParams.has('logdepth')) {
    url.searchParams.set('logdepth', patch.logdepth ? '1' : '0')
  }
  if (patch.dynres !== undefined && url.searchParams.has('dynres')) {
    url.searchParams.set('dynres', patch.dynres ? '1' : '0')
  }
  url.searchParams.delete('shadows')
  if (patch.contactShadows !== undefined) url.searchParams.delete('contactshadows')
  if (patch.armorHighlight !== undefined && url.searchParams.has('armorhl')) {
    url.searchParams.set('armorhl', patch.armorHighlight ? '1' : '0')
  }
  return url
}
