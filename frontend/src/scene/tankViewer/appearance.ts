export const ARMOR_GARAGE_ENABLED = true

export type CosmeticNames = Record<string, { name?: string }>
export type CosmeticChoice = { key: string; names: CosmeticNames; tankIds?: number[] }
export type CamoChoice = CosmeticChoice & {
  kind: string[]
  cover?: string
  presets?: Record<string, { preview: {
    file?: string
    error?: string
    partial?: boolean
    states?: Partial<Record<AttachmentState, { scene: number; partial?: boolean }>>
  } }>
}
export const ATTACHMENT_STATES = [
  'garage', 'battle', 'battle-rest', 'idle', 'idle-alternate', 'alarm-clock', 'kill', 'ammo-bay', 'ram', 'destroyed', 'destroyed-idle',
  'hit', 'no-penetration', 'ricochet', 'damaged', 'shoot', 'reload',
  'left-track', 'right-track', 'consumable',
  'no-league', 'bronze', 'silver', 'gold', 'platinum', 'diamond',
] as const
export type AttachmentState = typeof ATTACHMENT_STATES[number]
export type AttachmentPart = {
  file: string
  source?: string
  variants?: string[]
  variantScenes?: number[]
  states?: Partial<Record<AttachmentState, ({ file: string } | { scene: number }) & { partial?: boolean; speedPreview?: true; idlePreview?: true }>>
  hangarOnly?: boolean
  anchor: string | null
  matrix: number[]
  partial?: boolean
}

export function hasIdleAlarm(part: AttachmentPart, sceneCount = Infinity) {
  const states = part.states, timed = states?.['idle-alternate']
  if (!states || !timed || typeof timed !== 'object' || !('scene' in timed) || timed.partial !== true || part.hangarOnly
    || timed.idlePreview !== undefined || timed.speedPreview !== undefined) return false
  const indices = new Set<number>()
  for (const row of [states.idle, states['alarm-clock'], timed]) {
    if (!row || typeof row !== 'object' || !('scene' in row) || 'file' in row || !isScene(row.scene)
      || row.scene >= sceneCount || indices.has(row.scene)) return false
    indices.add(row.scene)
  }
  return !Object.entries(states).some(([key, row]) => key !== 'idle-alternate' && row && typeof row === 'object' && 'scene' in row && row.scene === timed.scene)
}

export function attachmentPreviewStates(parts: AttachmentPart[]): AttachmentState[] {
  const stateful = parts.filter(part => part.states)
  if (!stateful.length) return []
  return ATTACHMENT_STATES.filter(state => {
    if (state === 'idle-alternate') return stateful.every(part => hasIdleAlarm(part))
    return state !== 'destroyed-idle' && stateful.every(part => !!part.states?.[state])
  })
}
// A stateful legendary preset exports every state as a scene of one shared GLB
// (`preview.states[state].scene`); the states map is the selectable set.
export function camouflagePreviewStates(
  preset: NonNullable<CamoChoice['presets']>[string] | undefined,
): AttachmentState[] {
  const states = preset?.preview.states
  return states ? ATTACHMENT_STATES.filter(state => state !== 'battle-rest' && state !== 'idle-alternate' && !!states[state]
    && (state !== 'destroyed-idle' || (states.destroyed && states[state]?.partial === true
      && states.destroyed.scene !== states[state]?.scene))) : []
}
export function selectAppearancePreviewState(states: AttachmentState[], hasGarage: boolean, chosen?: AttachmentState) {
  const preferred = hasGarage ? 'garage' : 'battle'
  if (chosen && states.includes(chosen)) return chosen
  return states.includes(preferred) ? preferred : states.find(state => state !== 'battle-rest' && state !== 'destroyed-idle' && state !== 'idle-alternate')
}
export type AttachmentChoice = CosmeticChoice & {
  placements: Record<string, { error?: string; partial?: boolean; parts: AttachmentPart[] }>
}
export type GarageChoice = {
  id: string
  names: Record<string, string>
  file: string
  preview?: string
  anchor: { translation: number[]; rotation: number[]; scale: number[] }
}
export type AppearanceSelection = {
  tankId: number
  paint: CamoChoice | null
  attachment: AttachmentChoice | null
  paintState?: AttachmentState
  paintReplay?: number
  attachmentState?: AttachmentState
  attachmentReplay?: number
  /** Explicit constant speed for this preview only. Missing is not zero. */
  attachmentSpeedKmh?: number
  /** Explicit choice for the first unresolved idle completion only. */
  attachmentIdleChoice?: 'repeat' | 'alternate'
  // Omitted for random previews. Null means a recorded choice was required
  // but unavailable, so no replacement roll is allowed.
  attachmentVariant?: number | null
  garage: GarageChoice | null
}
export type AppearanceResult = Partial<Record<'paint' | 'attachment' | 'garage', 'unsupported' | 'error'>>
export type AppearanceOption = {
  value: string
  label: string
  search: string
  preview?: string
  unavailable?: boolean
  scene?: boolean
}

export function camouflageChoices(items: CamoChoice[], tankId: number): CamoChoice[] {
  const applicable = items.filter(item => !item.kind.some(kind => kind === 'customization' || kind === 'voiceover')
    && (item.tankIds?.includes(tankId) || !!item.presets?.[tankId]))
  // WG registers one numbered skin visual once per auction lot, each lot
  // carrying the same name and the same look. The viewer list picks a look,
  // so registrations whose resolved preview and names are identical are one
  // choice; extra lots only duplicate the row. Failed exports and paints
  // without a preview keep their own row so failures stay visible.
  const seen = new Set<string>()
  const choices: CamoChoice[] = []
  for (const item of applicable) {
    const file = item.presets?.[tankId]?.preview.file
    const group = file ? `${file}|${JSON.stringify(item.names)}` : null
    if (group && seen.has(group)) continue
    if (group) seen.add(group)
    choices.push(item)
  }
  return choices
}

type PreviewAsset = { file: string; scene?: number }

export function attachmentPartial(parts: AttachmentPart[], state: AttachmentState | undefined, placementPartial?: boolean) {
  return placementPartial === true || parts.some(part => {
    const override = state ? part.states?.[state]?.partial : undefined
    return (override ?? part.partial) === true
  })
}

export function attachmentInGarage(state: AttachmentState | undefined, hasGarage: boolean) {
  return state === 'garage' || (hasGarage && (state === undefined || state === 'idle' || state === 'idle-alternate' || state === 'alarm-clock'))
}

const isScene = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const isFile = (value: unknown): value is string => typeof value === 'string' && value.length > 0

function stateAsset(file: string, entry: unknown): PreviewAsset | null {
  if (!entry || typeof entry !== 'object' || ('file' in entry) === ('scene' in entry)) return null
  const partial = 'partial' in entry ? entry.partial : undefined
  if (partial !== undefined && typeof partial !== 'boolean') return null
  if ('file' in entry && isFile(entry.file)) return { file: entry.file }
  if ('scene' in entry && isScene(entry.scene)) return { file, scene: entry.scene }
  return null
}

// Legacy state files and consolidated scenes are alternative representations.
// An explicit but invalid selector cannot fall back to the GLB default scene.
export function attachmentOptions(part: AttachmentPart, state?: AttachmentState): PreviewAsset[] {
  const { file, states, variants, variantScenes } = part
  if (!isFile(file) || [states, variants, variantScenes].filter(value => value !== undefined).length > 1) return []
  if (states !== undefined) {
    const selected = state && stateAsset(file, states?.[state])
    return selected ? [selected] : []
  }
  if (variantScenes !== undefined) {
    return Array.isArray(variantScenes) && variantScenes.every(isScene) ? variantScenes.map(scene => ({ file, scene })) : []
  }
  if (variants !== undefined) {
    return Array.isArray(variants) && variants.every(isFile) ? variants.map(file => ({ file })) : []
  }
  return [{ file }]
}

// Roll once for all variant-bearing anchors. Static parts impose no limit.
export function attachmentVariants(parts: AttachmentPart[], random = Math.random, state?: AttachmentState,
  recorded?: number | null): PreviewAsset[] {
  const options = parts.map(part => attachmentOptions(part, state))
  if (options.some(list => !list.length)) return []
  const counts = options.flatMap((list, i) => parts[i].variants || parts[i].variantScenes ? [list.length] : [])
  const variants = counts.length ? Math.min(...counts) : 1
  if (recorded !== undefined && (recorded === null || !isScene(recorded) || recorded >= variants || !counts.length)) return []
  const index = recorded ?? (variants > 1 ? Math.min(variants - 1, Math.floor(random() * variants)) : 0)
  return options.map(list => list[index] ?? list[0])
}

// A missing list is the old single-file contract. An empty list explicitly
// owns no clips, even if other scenes animate identically named joints.
export function previewAnimations<T>(clips: T[], indices: unknown, sharedAttachment = false): T[] | null {
  if (indices === undefined) return sharedAttachment && clips.length ? null : clips
  if (!Array.isArray(indices) || new Set(indices).size !== indices.length
      || !indices.every(index => isScene(index) && index < clips.length)) return null
  return indices.map(index => clips[index])
}

export function cosmeticPath(directory: string, file: string): string {
  const parts = file.split('/')
  if (parts.some(part => !part || part === '.' || part === '..' || /[\\:?#]/u.test(part))) {
    throw new Error('Invalid cosmetic asset path')
  }
  return `/${directory}/${parts.map(encodeURIComponent).join('/')}`
}
