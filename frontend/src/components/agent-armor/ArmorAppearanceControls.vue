<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ChevronDown } from 'lucide-vue-next'
import { useI18n } from 'vue-i18n'
import ArmorAppearanceDialog from './ArmorAppearanceDialog.vue'
import { assetProvider } from '../../scene/assetProvider.js'
import { ARMOR_GARAGE_ENABLED, attachmentInGarage, attachmentPreviewStates, camouflageChoices, camouflagePreviewStates, cosmeticPath, selectAppearancePreviewState } from '../../scene/tankViewer/appearance.js'
import { animationOf, resolveLooks } from '../../scene/tankViewer/projectedPaint.js'
import type { Looks } from '../../scene/tankViewer/projectedPaint.js'
import type {
  AppearanceOption, AppearanceResult, AppearanceSelection, AttachmentChoice, AttachmentState, CamoChoice, CosmeticNames, GarageChoice,
} from '../../scene/tankViewer/appearance.js'

const props = defineProps<{
  tankId: number
  ready: boolean
  apply: (selection: AppearanceSelection) => Promise<AppearanceResult> | undefined
}>()

const { locale, t } = useI18n()
const camouflages = ref<CamoChoice[]>([])
const attachments = ref<AttachmentChoice[]>([])
const garages = ref<GarageChoice[]>([])
const icons = ref<Record<string, { file: string | null }>>({})
const stock = 'stock'
const paintKey = ref(stock)
const attachmentKey = ref(stock)
const chosenPaintState = ref<AttachmentState>()
const paintReplay = ref(0)
const chosenAttachmentState = ref<AttachmentState>()
const attachmentReplay = ref(0)
const previewSpeeds = [0, 10, 25, 50]
const attachmentSpeedKmh = ref<number>()
const attachmentIdleChoice = ref<AppearanceSelection['attachmentIdleChoice']>()
const garageKey = ref(stock)
const appearanceRetry = ref(0)
const result = ref<AppearanceResult>({})
const loading = ref(false)
type Kind = 'paint' | 'attachment' | 'garage'
type LookIndex = { items: { key: string; appearance?: Looks }[] }
type PatternIndex = Record<string, { file: string; opaquePreviewFile?: string }>
const dialog = ref<Kind | null>(null)
const patternPreviews = ref<{ tankId: number; files: Record<string, string> } | null>(null)
let projectedResources: Promise<[LookIndex, PatternIndex]> | undefined
let generation = 0
let mounted = true

function localized(names: CosmeticNames, fallback: string) {
  const local = locale.value.startsWith('zh') ? 'zh-Hans' : locale.value
  return names[local]?.name || names.en?.name || names['zh-Hans']?.name || fallback
}

function previewUrl(directory: string, file?: string | null) {
  if (!file) return undefined
  try {
    return assetProvider.url(cosmeticPath(directory, file))
  } catch {
    return undefined
  }
}

function namedOption(item: CamoChoice | AttachmentChoice, unavailable?: boolean): AppearanceOption {
  const label = localized(item.names, item.key)
  return { value: item.key, label, unavailable,
    search: [label, item.key, ...Object.values(item.names).map(name => name.name ?? '')].join(' ') }
}

async function loadPatternPreviews(tankId: number) {
  projectedResources ??= Promise.all([
    assetProvider.json<LookIndex>('/camouflage/catalog.json'),
    assetProvider.json<PatternIndex>('/camouflage/patterns.json'),
  ]).catch(error => {
    projectedResources = undefined
    throw error
  })
  try {
    const [[catalog, patterns], vehicle] = await Promise.all([
      projectedResources, assetProvider.json<{ vehicle: string }>('/camouflage/vehicles/' + tankId + '.json'),
    ])
    if (!mounted || props.tankId !== tankId) return
    const files: Record<string, string> = {}
    for (const item of catalog.items) {
      if (!item.appearance) continue
      const look = resolveLooks(item.appearance, vehicle.vehicle)
      const general = { ...look, ...look.general }
      const reference = general.colorMap ?? general.texture
      const pattern = reference ? patterns[reference] : undefined
      if (!pattern) continue
      const animation = animationOf(look.animation, look.general?.animation)
      const usesAnimationMask = animation?.params.isAnimated === true && animation.params.aniMask === true
      files[item.key] = usesAnimationMask ? pattern.opaquePreviewFile ?? pattern.file : pattern.file
    }
    patternPreviews.value = { tankId, files }
  } catch {
    // Preview media is optional on datasets that only provide the item index.
  }
}

const availablePaint = computed(() => camouflageChoices(camouflages.value, props.tankId))
const availableAttachments = computed(() => attachments.value.filter(item => item.tankIds?.includes(props.tankId)
  || !!item.placements[props.tankId]))
type Control = { kind: Kind; title: string; key: string; base: string; options: AppearanceOption[];
  set: (value: string) => void }
const controls = computed(() => ([
  {
    kind: 'paint',
    title: t('armor.appearance_paint'),
    key: paintKey.value,
    base: t('armor.appearance_default'),
    options: availablePaint.value.map(item => {
      const preset = item.presets?.[props.tankId]
      const pattern = patternPreviews.value?.tankId === props.tankId ? patternPreviews.value.files[item.key] : undefined
      return {
        ...namedOption(item, !!preset && !preset.preview.file),
        preview: previewUrl('camouflage', icons.value[item.key]?.file ?? pattern),
      }
    }),
    set: (value: string) => { paintKey.value = value },
  },
  {
    kind: 'attachment',
    title: t('armor.appearance_attachment'),
    key: attachmentKey.value,
    base: t('armor.appearance_none'),
    options: availableAttachments.value.map(item => ({
      ...namedOption(item, !item.placements[props.tankId]?.parts.length || !!item.placements[props.tankId]?.error),
      preview: previewUrl('camouflage', icons.value[item.key]?.file),
    })),
    set: (value: string) => { attachmentKey.value = value },
  },
  {
    kind: 'garage',
    title: t('armor.appearance_garage'),
    key: garageKey.value,
    base: t('armor.appearance_no_garage'),
    options: garages.value.map(item => {
      const label = item.names[locale.value.startsWith('zh') ? 'zh-Hans' : locale.value] || item.names.en || item.id
      return { value: item.id, label, scene: true, search: [item.id, ...Object.values(item.names)].join(' '),
        preview: previewUrl('garage', item.preview) }
    }),
    set: (value: string) => { garageKey.value = value },
  },
] satisfies Control[]).filter(control => control.options.length))
const active = computed(() => controls.value.find(control => control.kind === dialog.value))
const dialogOptions = computed(() => active.value
  ? [{ value: stock, label: active.value.base, search: active.value.base }, ...active.value.options]
  : [])
const activeControl = computed(() => Object.values(result.value).includes('error')
  ? 'armor.appearance_load_failed'
  : Object.values(result.value).includes('unsupported') ? 'armor.appearance_unsupported' : null)

function openDialog(kind: Kind) {
  dialog.value = kind
  if (kind === 'paint' && patternPreviews.value?.tankId !== props.tankId) void loadPatternPreviews(props.tankId)
}

function select(value: string) {
  const control = active.value
  if (!control || !props.ready) return
  if (control.key === value && result.value[control.kind] === 'error') {
    appearanceRetry.value += 1
  } else {
    control.set(value)
  }
  dialog.value = null
}

onMounted(async () => {
  const [paint, attachment, garage, previewIcons] = await Promise.allSettled([
    assetProvider.json<{ schema: number; profile: string; items: CamoChoice[] }>('/camouflage/index.json'),
    assetProvider.json<{ schema: number; items: AttachmentChoice[] }>('/attachments/index.json'),
    ARMOR_GARAGE_ENABLED
      ? assetProvider.json<{ schema: number; scenes: GarageChoice[] }>('/garage/index.json')
      : null,
    assetProvider.json<Record<string, { file: string | null }>>('/camouflage/icons.json'),
  ])
  if (!mounted) return
  if (previewIcons.status === 'fulfilled') icons.value = previewIcons.value
  if (paint.status === 'fulfilled' && paint.value.schema === 1 && paint.value.profile === 'runtime') {
    camouflages.value = paint.value.items ?? []
  }
  if (attachment.status === 'fulfilled' && attachment.value.schema === 1) {
    attachments.value = attachment.value.items ?? []
  }
  if (garage.status === 'fulfilled' && garage.value?.schema === 1) {
    garages.value = garage.value.scenes ?? []
  }
})

onBeforeUnmount(() => { mounted = false; generation += 1 })
watch(() => props.tankId, () => {
  dialog.value = null
  paintKey.value = stock
  attachmentKey.value = stock
}, { flush: 'sync' })
const selectedAttachment = computed(() => availableAttachments.value.find(item => item.key === attachmentKey.value))
const selectedPaint = computed(() => availablePaint.value.find(item => item.key === paintKey.value))
const paintStates = computed(() => camouflagePreviewStates(selectedPaint.value?.presets?.[props.tankId]))
const attachmentStates = computed(() => attachmentPreviewStates(selectedAttachment.value?.placements[props.tankId]?.parts ?? []))
watch(paintKey, () => { chosenPaintState.value = undefined }, { flush: 'sync' })
watch(attachmentKey, () => { chosenAttachmentState.value = undefined }, { flush: 'sync' })
const paintState = computed({
  get: () => selectAppearancePreviewState(paintStates.value, garageKey.value !== stock, chosenPaintState.value),
  set: state => { chosenPaintState.value = state },
})
const attachmentState = computed({
  get: () => selectAppearancePreviewState(attachmentStates.value, garageKey.value !== stock, chosenAttachmentState.value),
  set: state => { chosenAttachmentState.value = state },
})
function supportsAttachmentInput(key: 'speedPreview' | 'idlePreview') {
  const state = attachmentState.value
  const placement = selectedAttachment.value?.placements[props.tankId]
  if (!state || !placement || placement.error) return false
  const inGarage = attachmentInGarage(state, garageKey.value !== stock)
  return placement.parts.some(part => (!part.hangarOnly || inGarage) && part.states?.[state]?.[key] === true)
}
const hasSpeedPreview = computed(() => supportsAttachmentInput('speedPreview'))
const hasIdlePreview = computed(() => supportsAttachmentInput('idlePreview'))
watch([attachmentKey, () => props.tankId, hasIdlePreview], () => {
  attachmentIdleChoice.value = undefined
}, { flush: 'sync' })
watch([attachmentKey, () => props.tankId, hasSpeedPreview], () => {
  attachmentSpeedKmh.value = undefined
}, { flush: 'sync' })

function changeIdleChoice(event: Event) {
  if (!props.ready || !hasIdlePreview.value) return
  const raw = (event.target as HTMLSelectElement).value
  if (raw !== 'stop' && raw !== 'repeat' && raw !== 'alternate') return
  const next = raw === 'stop' ? undefined : raw
  if (next === attachmentIdleChoice.value) return
  attachmentIdleChoice.value = next
  attachmentReplay.value++
}

function changeSpeed(event: Event) {
  if (!props.ready || !hasSpeedPreview.value) return
  const raw = (event.target as HTMLSelectElement).value
  const next = previewSpeeds.find(speed => String(speed) === raw)
  if (next === attachmentSpeedKmh.value) return
  attachmentSpeedKmh.value = next
  // This is a controlled input for the entire preview, not a mid-flight change.
  attachmentReplay.value++
}

watch([paintKey, paintState, paintReplay, attachmentKey, attachmentState, attachmentReplay, garageKey, appearanceRetry,
  () => props.ready, () => props.tankId], async () => {
  const run = ++generation
  loading.value = false
  result.value = {}
  if (!props.ready) return
  const request = props.apply({
    tankId: props.tankId,
    paint: selectedPaint.value ?? null,
    paintState: paintState.value,
    paintReplay: paintReplay.value,
    attachment: selectedAttachment.value ?? null,
    attachmentState: attachmentState.value,
    attachmentReplay: attachmentReplay.value,
    ...(hasSpeedPreview.value && attachmentSpeedKmh.value !== undefined
      ? { attachmentSpeedKmh: attachmentSpeedKmh.value } : {}),
    ...(hasIdlePreview.value && attachmentIdleChoice.value
      ? { attachmentIdleChoice: attachmentIdleChoice.value } : {}),
    garage: garages.value.find(item => item.id === garageKey.value) ?? null,
  })
  if (!request) return
  loading.value = true
  try {
    const next = await request
    if (run === generation) result.value = next
  } finally {
    if (run === generation) loading.value = false
  }
})
</script>

<template>
  <div v-if="controls.length" class="armor-appearance" :aria-label="t('armor.appearance')" role="group" :aria-busy="loading">
    <button
      v-for="control in controls"
      :key="control.kind"
      :data-testid="'armor-appearance-' + control.kind"
      :aria-label="control.title"
      type="button"
      aria-haspopup="dialog"
      :aria-expanded="dialog === control.kind"
      class="armor-scene-button armor-appearance-button"
      :disabled="!ready"
      @click="openDialog(control.kind)"
    >
      <span class="armor-appearance-title">{{ control.title }} <ChevronDown :size="14" aria-hidden="true" /></span>
      <span v-if="control.key !== stock" class="armor-appearance-selected">
        {{ control.options.find(item => item.value === control.key)?.label }}
      </span>
    </button>
    <div v-if="paintStates.length" class="armor-appearance-preview">
      <label>
        <span>{{ t('armor.appearance_paint_preview_state') }}</span>
        <select v-model="paintState" :disabled="!ready" data-testid="armor-paint-preview-state">
          <option v-for="state in paintStates" :key="state" :value="state">
            {{ t('armor.appearance_state_' + state) }}
          </option>
        </select>
      </label>
      <button type="button" class="armor-scene-button" :disabled="!ready" @click="paintReplay++">
        {{ t('armor.appearance_paint_preview_replay') }}
      </button>
    </div>
    <div v-if="attachmentStates.length > 1" class="armor-appearance-preview">
      <label>
        <span>{{ t('armor.appearance_preview_state') }}</span>
        <select v-model="attachmentState" :disabled="!ready" data-testid="armor-attachment-preview-state">
          <option v-for="state in attachmentStates" :key="state" :value="state">
            {{ t('armor.appearance_state_' + state) }}
          </option>
        </select>
      </label>
      <button type="button" class="armor-scene-button" :disabled="!ready" @click="attachmentReplay++">
        {{ t('armor.appearance_preview_replay') }}
      </button>
    </div>
    <div v-if="hasSpeedPreview" class="armor-appearance-preview">
      <label>
        <span>{{ t('armor.appearance_preview_speed') }}</span>
        <select :value="attachmentSpeedKmh ?? ''" :disabled="!ready" data-testid="armor-attachment-preview-speed" @change="changeSpeed">
          <option value="">{{ t('armor.appearance_preview_speed_unset') }}</option>
          <option v-for="speed in previewSpeeds" :key="speed" :value="speed">
            {{ speed }} {{ t('agentTanks.units.KILOMETER_PER_HOUR') }}
          </option>
        </select>
      </label>
    </div>
    <div v-if="hasIdlePreview" class="armor-appearance-preview">
      <label>
        <span>{{ t('armor.appearance_preview_idle_end') }}</span>
        <select :value="attachmentIdleChoice ?? 'stop'" :disabled="!ready" data-testid="armor-attachment-preview-idle" @change="changeIdleChoice">
          <option value="stop">{{ t('armor.appearance_preview_idle_unset') }}</option>
          <option value="repeat">{{ t('armor.appearance_preview_idle_repeat') }}</option>
          <option value="alternate">{{ t('armor.appearance_preview_idle_alternate') }}</option>
        </select>
      </label>
    </div>
    <span v-if="activeControl" class="armor-appearance-status" role="status">{{ t(activeControl) }}</span>
    <ArmorAppearanceDialog
      :open="!!active"
      :title="active?.title ?? ''"
      :selected="active?.key ?? stock"
      :options="dialogOptions"
      @select="select"
      @close="dialog = null"
    />
  </div>
</template>

<style>
.armor-appearance {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
  margin-block-end: var(--space-1);
}
.armor-appearance-preview {
  display: flex;
  flex: 1 1 100%;
  align-items: center;
  gap: var(--space-2);
}
.armor-appearance-preview label {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.armor-appearance-preview select {
  min-block-size: var(--hit-min);
  max-inline-size: 100%;
}
.armor-appearance-button {
  flex: 1 1 auto;
  min-block-size: var(--hit-min);
  text-align: start;
}
.armor-appearance-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-1);
}
.armor-appearance-selected,
.armor-appearance-status {
  display: block;
  white-space: normal;
  overflow-wrap: anywhere;
}
.armor-appearance-status {
  flex-basis: 100%;
  font: var(--type-caption);
}
</style>
