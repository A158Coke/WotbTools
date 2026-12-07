<script setup lang="ts">
import { computed, ref, type CSSProperties } from 'vue'
import { useI18n } from 'vue-i18n'
import { Maximize2, Minimize2, RotateCcw, TriangleAlert, ZoomIn, ZoomOut } from 'lucide-vue-next'
import { formatXpCompact } from '../utils/xpFormat.js'
import { romanLevel } from '../utils/tierFormat.js'
import { TECH_TREE_CELL_HEIGHT, TECH_TREE_CELL_WIDTH } from '../utils/techTreeZoom.ts'
import { useTechTreeZoom } from '../composables/useTechTreeZoom.ts'
import EmptyState from './EmptyState.vue'
import AppButton from './AppButton.vue'
import TankCoverNation from './TankCoverNation.vue'

interface TechNode {
  stem: string
  tankId: number
  tier: number
  x: number
  y: number
  preview?: boolean
}

interface TechEdge {
  from: string
  to: string
  sourceModule?: string
  cost?: { xp?: number }
  x1: number
  y1: number
  x2: number
  y2: number
  fromNode: TechNode
  toNode: TechNode
}

interface PendingNode {
  stem: string
  x: number
  y: number
}

interface GridLayout {
  columns: number[]
  rows: number[]
  colIndex: ReadonlyMap<number, number>
  rowIndex: ReadonlyMap<number, number>
  cells: ReadonlyMap<string, TechNode>
  drawnEdges: TechEdge[]
  pending: PendingNode[]
  minTier: number | null
  maxTier: number | null
}

interface TankSummary {
  name?: string
  is_premium?: boolean
  is_collector?: boolean
}

const props = defineProps<{
  state: 'loading' | 'ready' | 'error'
  error: string
  grid: GridLayout | null
  /** 当前树国别：节点卡封面用它取布旗背景（整棵树同一国）。 */
  nation: string
  portrait?: boolean
  summaries: Readonly<Record<string, TankSummary>>
  costByStem: ReadonlyMap<string, number>
  imageUrl: (tankId: number) => string
  iconStyle: (tankId: number) => CSSProperties | null
}>()

const emit = defineEmits<{
  retry: []
  selectNode: [node: TechNode]
}>()

const { t } = useI18n()
const CELL_W = TECH_TREE_CELL_WIDTH
const CELL_H = TECH_TREE_CELL_HEIGHT
const summaryOf = (node: TechNode) => props.summaries[String(node.tankId)] || null
const nameOf = (node: TechNode) => summaryOf(node)?.name || null

const scrollEl = ref<HTMLElement | null>(null)
const rulerEl = ref<HTMLElement | null>(null)

const rawSize = computed(() => ({
  width: (props.grid?.columns.length || 0) * CELL_W,
  height: (props.grid?.rows.length || 0) * CELL_H,
}))

const {
  scale,
  canZoomIn,
  canZoomOut,
  canFitEntireTree,
  zoomPercent,
  zoomIn,
  zoomOut,
  resetZoom,
  fitTree,
  panning,
  panEvents,
  interceptCanvasClick,
} = useTechTreeZoom({
  scrollEl,
  nation: () => props.nation,
  portrait: () => !!props.portrait,
  rawWidth: () => rawSize.value.width,
  rawHeight: () => rawSize.value.height,
  rulerHeight: () => rulerEl.value?.offsetHeight || 24,
})

const fitButtonLabel = computed(() => (canFitEntireTree.value ? t('research.zoom_fit') : t('research.zoom_min')))

const scaledSize = computed(() => ({
  width: Math.ceil(rawSize.value.width * scale.value),
  height: Math.ceil(rawSize.value.height * scale.value),
}))

const canvasStyle = computed(() => ({
  minInlineSize: `${scaledSize.value.width}px`,
  '--tt-scale': String(scale.value),
}))

const sizerStyle = computed(() => ({
  inlineSize: `${scaledSize.value.width}px`,
  blockSize: `${scaledSize.value.height}px`,
}))

const bodyStyle = computed(() => ({
  inlineSize: `${rawSize.value.width}px`,
  blockSize: `${rawSize.value.height}px`,
  gridTemplateColumns: `repeat(${props.grid?.columns.length || 0}, ${CELL_W}px)`,
  gridTemplateRows: `repeat(${props.grid?.rows.length || 0}, ${CELL_H}px)`,
  transform: `scale(${scale.value})`,
}))

const rulerStyle = computed(() => ({
  inlineSize: `${scaledSize.value.width}px`,
  gridTemplateColumns: `repeat(${props.grid?.columns.length || 0}, calc(${CELL_W}px * var(--tt-scale)))`,
}))

function edgePath(edge: TechEdge) {
  const xOut = (edge.x1 + 1) * CELL_W - 20
  const yFrom = edge.y1 * CELL_H + CELL_H / 2
  const xBoundary = edge.x2 * CELL_W
  const yTo = edge.y2 * CELL_H + CELL_H / 2
  const xIn = edge.x2 * CELL_W + 13
  if (edge.y1 === edge.y2) return `M ${xOut} ${yFrom} L ${xIn} ${yTo}`
  return `M ${xOut} ${yFrom} L ${xBoundary} ${yFrom} L ${xBoundary} ${yTo} L ${xIn} ${yTo}`
}

function hideBrokenImage(event: Event) {
  if (event.currentTarget instanceof HTMLImageElement) event.currentTarget.hidden = true
}
</script>

<template>
  <p v-if="state === 'loading'" data-scroll-id="techtree:canvas" class="tt-status" role="status">{{ t('research.loading') }}</p>
  <EmptyState
    v-else-if="state === 'error'"
    role="alert"
    data-testid="techtree-error"
    data-scroll-id="techtree:canvas"
    :icon="TriangleAlert"
    :title="t('research.load_error_title')"
    :description="error || t('agentTanks.error_desc')"
  >
    <AppButton variant="primary" @click="emit('retry')">
      <RotateCcw :size="16" aria-hidden="true" />
      {{ t('agentTanks.retry') }}
    </AppButton>
  </EmptyState>

  <div v-else-if="grid" class="tt-viewport">
    <div
      ref="scrollEl"
      class="tt-scroll ui-section"
      data-scroll-id="techtree:canvas"
      :class="{ 'is-panning': panning }"
      data-testid="techtree-grid"
      v-on="panEvents"
      @click.capture="interceptCanvasClick"
      @dragstart.prevent
    >
      <div class="tt-canvas" :style="canvasStyle">
        <div class="tt-stage-sizer" :style="sizerStyle">
          <div class="tt-body" :style="bodyStyle">
            <svg class="tt-edges" :width="rawSize.width" :height="rawSize.height" aria-hidden="true">
              <defs>
                <marker id="tt-arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
                  <path d="M0,0 L7,3.5 L0,7 z" class="tt-arrow-head" />
                </marker>
              </defs>
              <path
                v-for="edge in grid.drawnEdges"
                :key="`${edge.from}-${edge.to}-${edge.sourceModule}`"
                class="tt-edge"
                :d="edgePath(edge)"
                marker-end="url(#tt-arrow)"
              >
                <title>{{ `${nameOf(edge.fromNode) || edge.from} → ${nameOf(edge.toNode) || edge.to}` }}{{ edge.cost?.xp != null ? ` · ${t('research.xp_cost', { xp: edge.cost.xp.toLocaleString() })}` : '' }}</title>
              </path>
            </svg>
            <button
              v-for="[key, node] in grid.cells"
              :key="key"
              :data-scroll-anchor="node.stem"
              type="button"
              class="tt-cell"
              :class="{
                'is-preview': node.preview,
                'is-premium': summaryOf(node)?.is_premium,
                'is-collector': !summaryOf(node)?.is_premium && summaryOf(node)?.is_collector,
              }"
              :style="{ gridColumn: String(grid.colIndex.get(node.x)! + 1), gridRow: String(grid.rowIndex.get(node.y)! + 1) }"
              :data-testid="`techtree-cell-${node.stem}`"
              :aria-label="`${nameOf(node) || node.stem} · ${t('agentTanks.tier_n', { tier: node.tier })}`"
              @click="emit('selectNode', node)"
            >
              <span class="tt-card">
                <span class="tt-card-icon">
                  <TankCoverNation :nation="nation" />
                  <img :src="imageUrl(node.tankId)" alt="" loading="lazy" decoding="async" :style="iconStyle(node.tankId)" @error="hideBrokenImage">
                </span>
                <span class="tt-card-name">{{ nameOf(node) || node.stem }}</span>
                <span class="tt-card-meta">
                  <span class="tt-pill">{{ romanLevel(node.tier) }}</span>
                  <span v-if="node.preview" class="tt-pill is-preview">{{ t('research.preview') }}</span>
                </span>
                <span v-if="costByStem.get(node.stem) != null" class="tt-card-cost">{{ t('research.xp_short', { xp: formatXpCompact(costByStem.get(node.stem)!) }) }}</span>
              </span>
            </button>
            <span
              v-for="node in grid.pending"
              :key="`pending-${node.stem}`"
              :data-scroll-anchor="node.stem"
              class="tt-cell is-pending"
              :style="{ gridColumn: String(grid.colIndex.get(node.x)! + 1), gridRow: String(grid.rowIndex.get(node.y)! + 1) }"
              :title="t('research.pending_title', { stem: node.stem })"
              :data-testid="`techtree-pending-${node.stem}`"
            >
              <span class="tt-card is-placeholder">
                <span class="tt-pending-label">{{ t('research.pending') }}</span>
              </span>
            </span>
          </div>
        </div>
        <div ref="rulerEl" class="tt-ruler surface-glass-1" :style="rulerStyle" data-testid="techtree-levels">
          <span v-for="(x, i) in grid.columns" :key="`ruler-${x}`" class="tt-ruler-cell">
            {{ grid.minTier != null && grid.minTier + i <= grid.maxTier! ? romanLevel(grid.minTier + i) : '' }}
          </span>
        </div>
      </div>
    </div>

    <div
      class="tt-zoom-controls surface-glass-2"
      role="group"
      :aria-label="t('research.zoom_controls')"
      data-testid="techtree-zoom-controls"
    >
      <button
        type="button"
        class="tt-zoom-btn"
        data-testid="techtree-zoom-out"
        :aria-label="t('research.zoom_out')"
        :title="t('research.zoom_out')"
        :disabled="!canZoomOut"
        @click="zoomOut"
      >
        <ZoomOut :size="18" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="tt-zoom-btn tt-zoom-percent"
        data-testid="techtree-zoom-reset"
        :aria-label="t('research.zoom_reset')"
        :title="t('research.zoom_reset')"
        @click="resetZoom"
      >
        {{ zoomPercent }}
      </button>
      <button
        type="button"
        class="tt-zoom-btn"
        data-testid="techtree-zoom-in"
        :aria-label="t('research.zoom_in')"
        :title="t('research.zoom_in')"
        :disabled="!canZoomIn"
        @click="zoomIn"
      >
        <ZoomIn :size="18" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="tt-zoom-btn"
        data-testid="techtree-zoom-fit"
        :data-fit-mode="canFitEntireTree ? 'fit' : 'min'"
        :aria-label="fitButtonLabel"
        :title="fitButtonLabel"
        @click="fitTree"
      >
        <Maximize2 v-if="canFitEntireTree" :size="18" aria-hidden="true" />
        <Minimize2 v-else :size="18" aria-hidden="true" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.tt-status { margin: 0; color: var(--color-text-secondary); font: var(--type-body); }
.tt-viewport {
  position: relative;
  display: flex;
  flex: none;
  flex-direction: column;
  min-inline-size: 0;
  min-block-size: 0;
}
.tt-scroll {
  flex: none;
  block-size: clamp(320px, 80dvh, 780px);
  overflow: auto;
  scroll-padding-bottom: var(--space-10);
  touch-action: pan-x pan-y;
  cursor: grab;
  user-select: none;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--color-tree-connector) 55%, transparent) transparent;
}
.techtree.page-fill > .tt-viewport { flex: 1 1 0; min-block-size: 0; }
.techtree.page-fill > .tt-viewport > .tt-scroll { flex: 1 1 0; block-size: auto; min-block-size: 0; }
.techtree.page-fill > [data-scroll-id] { flex: 1 1 0; block-size: auto; min-block-size: 0; }
.techtree[data-scroll-mode='main'] > .tt-viewport > .tt-scroll,
.techtree[data-scroll-mode='main'] > [data-scroll-id] { block-size: auto; }
.is-panning, .is-panning .tt-cell { cursor: grabbing; }

.tt-canvas { display: flex; flex-direction: column; min-block-size: 100%; }
.tt-stage-sizer { position: relative; flex: none; margin: auto; overflow: hidden; }
.tt-body {
  position: absolute;
  inset-block-start: 0;
  inset-inline-start: 0;
  display: grid;
  transform-origin: top left;
}
.tt-edges { position: absolute; inset: 0; pointer-events: none; overflow: visible; }
.tt-edge { fill: none; stroke: var(--color-tree-connector); stroke-width: 1.5; }
.tt-arrow-head { fill: var(--color-tree-connector); }
.tt-ruler {
  position: sticky;
  inset-block-end: 0;
  z-index: var(--table-z-row);
  display: grid;
  flex: none;
  justify-content: center;
  min-inline-size: 100%;
  margin-inline: auto;
  border-block-start: var(--border-width) solid var(--color-card-border);
}
.tt-ruler-cell { display: grid; place-items: center; block-size: 24px; color: var(--color-text-secondary); font: var(--type-caption); font-weight: 700; }
.tt-cell {
  inline-size: 100%;
  block-size: 100%;
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  background: transparent;
  min-inline-size: 0;
  cursor: pointer;
}
.tt-cell:focus-visible { outline: none; }
.tt-cell:focus-visible .tt-card { outline: var(--focus-outline); outline-offset: var(--focus-outline-offset); }
.tt-card { position: relative; display: block; inline-size: 176px; block-size: 64px; overflow: hidden; border: 1px solid var(--color-card-border); border-radius: var(--radius-md); background: var(--color-card); }
.tt-cell.is-premium .tt-card { border-color: color-mix(in oklab, var(--color-warning) 45%, var(--color-border-subtle)); }
.tt-cell.is-collector .tt-card { border-color: color-mix(in oklab, var(--color-info) 55%, var(--color-border-subtle)); }
.tt-cell.is-preview .tt-card { border-style: dashed; border-color: color-mix(in oklab, var(--color-warning) 55%, var(--color-border-subtle)); }
.tt-cell.is-pending { cursor: default; }
.tt-card.is-placeholder { display: grid; place-items: center; border-style: dashed; background: var(--color-surface-2); opacity: 0.72; }
.tt-pending-label { color: var(--color-text-secondary); font: var(--type-caption); }
.tt-card-icon { position: absolute; inset-block-start: 4px; inset-inline-start: 40px; inline-size: 97px; block-size: 60px; overflow: hidden; }
.tt-card-icon img { position: absolute; inset: 0; inline-size: 100%; block-size: 100%; object-fit: contain; }
.tt-card-name { position: absolute; inset-block-end: 0; inset-inline: 0; padding: 0 4px 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: center; background: linear-gradient(to top, var(--color-surface-1) 70%, transparent); color: var(--color-text-primary); font: var(--type-caption); font-weight: 600; }
.tt-card-meta { position: absolute; inset-block-start: 2px; inset-inline-start: 4px; display: flex; gap: 2px; }
.tt-card-cost { position: absolute; inset-block-start: 2px; inset-inline-end: 4px; color: var(--color-warning); font: var(--type-caption); font-variant-numeric: tabular-nums; font-weight: 600; }
.tt-pill { padding: 0 var(--space-1); border-radius: var(--radius-full); corner-shape: round; background: var(--color-surface-3); color: var(--color-text-secondary); font: var(--type-caption); font-weight: 600; white-space: nowrap; }
.tt-pill.is-preview { background: color-mix(in oklab, var(--color-info) 14%, var(--color-surface-1)); color: var(--color-info); }

.tt-zoom-controls {
  position: absolute;
  inset-block-start: var(--space-2);
  inset-inline-end: var(--space-3);
  z-index: var(--table-z-head);
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border: var(--border-width) solid var(--color-card-border);
  border-radius: var(--radius-full);
  corner-shape: round;
  box-shadow: var(--elevation-2);
}
.tt-zoom-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-inline-size: var(--hit-min-comfortable);
  min-block-size: var(--hit-min-comfortable);
  padding: 0 var(--space-2);
  border: 0;
  border-radius: var(--radius-full);
  corner-shape: round;
  background: transparent;
  color: var(--color-text-primary);
  font: var(--type-caption);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color var(--duration-fast) var(--ease-standard), color var(--duration-fast) var(--ease-standard);
}
.tt-zoom-percent { min-inline-size: var(--space-12); }
.tt-zoom-btn:disabled { opacity: 0.4; cursor: not-allowed; }
.tt-zoom-btn:focus-visible { outline: var(--focus-outline); outline-offset: var(--focus-outline-offset); }
.tt-zoom-btn:active:not(:disabled) { background: var(--color-surface-3); }

@media (hover: hover) {
  .tt-cell:hover .tt-card { border-color: var(--color-border-strong); }
  .tt-zoom-btn:hover:not(:disabled) { background: var(--color-surface-3); color: var(--color-accent-text); }
}

@media (width < 768px) {
  .tt-scroll { block-size: clamp(320px, 70dvh, 780px); }
}

@media (orientation: landscape) and (height <= 520px) {
  .tt-scroll { block-size: max(240px, 78dvh); }
}

@media (prefers-reduced-transparency: reduce), (prefers-contrast: more) {
  .tt-scroll { scrollbar-color: auto; }
}
</style>
