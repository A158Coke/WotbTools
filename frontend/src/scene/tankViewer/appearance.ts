export const ARMOR_GARAGE_ENABLED = true

export type CosmeticNames = Record<string, { name?: string }>
export type CosmeticChoice = { key: string; names: CosmeticNames; tankIds?: number[] }
export type CamoChoice = CosmeticChoice & {
  kind: string[]
  cover?: string
  presets?: Record<string, { preview: {
    file?: string
    error?: string
    states?: Partial<Record<AttachmentState, { scene: number; partial?: boolean }>>
  } }>
}
export const ATTACHMENT_STATES = [
  'garage', 'battle', 'kill', 'ammo-bay', 'ram', 'destroyed',
  'hit', 'no-penetration', 'ricochet', 'damaged', 'shoot', 'reload',
  'left-track', 'right-track', 'consumable',
  'no-league', 'bronze', 'silver', 'gold', 'platinum', 'diamond',
] as const
export type AttachmentState = typeof ATTACHMENT_STATES[number]
export type AttachmentPart = {
  file: string
  variants?: string[]
  states?: Partial<Record<AttachmentState, { file: string; partial?: boolean }>>
  hangarOnly?: boolean
  anchor: string | null
  matrix: number[]
  partial?: boolean
}

export function attachmentPreviewStates(parts: AttachmentPart[]): AttachmentState[] {
  const stateful = parts.filter(part => part.states)
  return stateful.length
    ? ATTACHMENT_STATES.filter(state => stateful.every(part => !!part.states?.[state]?.file))
    : []
}
// A stateful legendary preset exports every state as a scene of one shared GLB
// (`preview.states[state].scene`); the states map is the selectable set.
export function camouflagePreviewStates(
  preset: NonNullable<CamoChoice['presets']>[string] | undefined,
): AttachmentState[] {
  const states = preset?.preview.states
  return states ? ATTACHMENT_STATES.filter(state => !!states[state]) : []
}
// The paint and the attachment switch independently, so their common selector
// offers the union; each consumer falls back to its own preferred state when
// the chosen one is missing.
export function mergeAppearanceStates(groups: AttachmentState[][]): AttachmentState[] {
  const seen = new Set<AttachmentState>()
  const merged: AttachmentState[] = []
  for (const group of groups) {
    for (const state of group) {
      if (seen.has(state)) continue
      seen.add(state)
      merged.push(state)
    }
  }
  return merged
}
export function selectAttachmentPreviewState(states: AttachmentState[], hasGarage: boolean, chosen?: AttachmentState) {
  const preferred = hasGarage ? 'garage' : 'battle'
  if (chosen && states.includes(chosen)) return chosen
  return states.includes(preferred) ? preferred : states[0]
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
  attachmentState?: AttachmentState
  attachmentReplay?: number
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

// One attachment item can occupy several anchors (turret_01/turret_02/...).
// The client state script switches the whole item, so every part must use the
// same variant index instead of rolling independently per mesh.
export function attachmentVariantFiles(parts: AttachmentPart[], random = Math.random): string[] {
  const counts = parts
    .map(part => part.variants?.length ?? 0)
    .filter(count => count > 0)
  if (!counts.length) return parts.map(part => part.file)
  const variants = Math.min(...counts)
  const index = Math.min(variants - 1, Math.floor(random() * variants))
  return parts.map(part => part.variants?.[index] ?? part.file)
}

export function cosmeticPath(directory: string, file: string): string {
  const parts = file.split('/')
  if (parts.some(part => !part || part === '.' || part === '..' || /[\\:?#]/u.test(part))) {
    throw new Error('Invalid cosmetic asset path')
  }
  return `/${directory}/${parts.map(encodeURIComponent).join('/')}`
}
