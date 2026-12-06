import { ref } from 'vue'
import type { Ref, ComputedRef } from 'vue'
import type { ReplayResult } from '../../types/replay.js'
import { mapLabel } from '../../utils/helpers.js'
import {
  getExportTarget,
  computeExportDimensions,
  exportPngFilename,
  downloadBlob,
  maxFiniteDimension
} from '../../utils/exportReplayPng.js'
import {
  GUN_MARKS_ATLAS_HEIGHT,
  GUN_MARKS_ATLAS_WIDTH,
  loadGunMarksAtlas,
} from '../../utils/gunMarksAtlas.js'

function readTheme() {
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'
}

const EXPORT_THEME_CSS = {
  light: 'replay-export-light',
  dark: 'replay-export-dark'
}

const EXPORT_BG = {
  light: '#ffffff',
  dark: '#1e1e1e'
}

function createExportClone(target: HTMLElement, theme: 'light' | 'dark') {
  const clone = target.cloneNode(true) as HTMLElement
  clone.classList.add('replay-export-root', EXPORT_THEME_CSS[theme])
  const container = document.createElement('div')
  container.style.position = 'fixed'
  container.style.left = '-9999px'
  container.style.top = '0'
  container.style.pointerEvents = 'none'
  container.style.zIndex = '-1'
  container.setAttribute('aria-hidden', 'true')
  container.appendChild(clone)
  document.body.appendChild(container)
  return { clone, container }
}

function prepareReplayExportClone(clone: HTMLElement) {
  if (!clone) return
  for (const el of clone.querySelectorAll('.player-cards')) el.remove()
  for (const el of clone.querySelectorAll<HTMLElement>('.tablewrap, .scroll-hint')) el.style.display = ''
  for (const el of clone.querySelectorAll('.selected')) {
    el.classList.remove('selected')
  }
  for (const el of clone.querySelectorAll<HTMLElement>('.sticky-col')) {
    el.style.position = 'static'
    el.style.left = 'auto'
    el.style.right = 'auto'
    el.style.zIndex = 'auto'
  }
}

function expandExportTables(clone: HTMLElement) {
  for (const wrap of clone.querySelectorAll<HTMLElement>('.tablewrap')) {
    wrap.style.overflow = 'visible'
    wrap.style.maxWidth = 'none'
    wrap.style.width = 'max-content'
  }
}

function measureExportClone(clone: HTMLElement) {
  const naturalRootW = maxFiniteDimension(
    clone.scrollWidth,
    clone.getBoundingClientRect().width
  )

  let maxDescendantW = 0
  for (const wrap of clone.querySelectorAll<HTMLElement>('.tablewrap')) {
    const wrapW = maxFiniteDimension(wrap.scrollWidth, wrap.getBoundingClientRect().width)
    if (wrapW > maxDescendantW) maxDescendantW = wrapW
    for (const tbl of wrap.querySelectorAll('table')) {
      const tblW = maxFiniteDimension(tbl.scrollWidth, tbl.getBoundingClientRect().width)
      if (tblW > maxDescendantW) maxDescendantW = tblW
    }
  }
  for (const child of clone.children) {
    const csw = maxFiniteDimension(child instanceof HTMLElement ? child.scrollWidth : 0, child.getBoundingClientRect().width)
    if (csw > maxDescendantW) maxDescendantW = csw
  }

  const cs = window.getComputedStyle(clone)
  const padLeft = parseFloat(cs.paddingLeft) || 0
  const padRight = parseFloat(cs.paddingRight) || 0
  const borderLeft = parseFloat(cs.borderLeftWidth) || 0
  const borderRight = parseFloat(cs.borderRightWidth) || 0
  const hExtra = padLeft + padRight + borderLeft + borderRight

  const requiredW = maxDescendantW > naturalRootW
    ? maxDescendantW + hExtra
    : naturalRootW

  clone.style.width = Math.ceil(requiredW) + 'px'

  const finalW = maxFiniteDimension(clone.scrollWidth, clone.getBoundingClientRect().width)
  const finalH = maxFiniteDimension(clone.scrollHeight, clone.getBoundingClientRect().height)

  return { width: Math.ceil(finalW), height: Math.ceil(finalH) }
}

function waitForLayout(nextTick: () => Promise<void>) {
  return new Promise<void>(resolve => {
    nextTick().then(() => requestAnimationFrame(() => resolve()))
  })
}

function populateGunMarksImages(clone: HTMLElement, atlasUrl: string) {
  for (const svg of clone.querySelectorAll('[data-gun-marks] svg')) {
    const existing = svg.querySelector('image')
    if (existing) {
      if (!existing.getAttribute('href')) existing.setAttribute('href', atlasUrl)
      continue
    }
    const image = document.createElementNS('http://www.w3.org/2000/svg', 'image')
    image.setAttribute('href', atlasUrl)
    image.setAttribute('width', String(GUN_MARKS_ATLAS_WIDTH))
    image.setAttribute('height', String(GUN_MARKS_ATLAS_HEIGHT))
    svg.appendChild(image)
  }
}

function cleanupExportClone(container: HTMLElement) {
  if (container && container.parentNode) {
    container.parentNode.removeChild(container)
  }
}

/**
 * @param {{
 *  loading: import('vue').Ref<boolean>,
 *  error: import('vue').Ref<string>,
 *  isSummaryView: import('vue').ComputedRef<boolean>,
 *  currentSingleIndex: import('vue').ComputedRef<number>,
 *  resp: import('vue').Ref<object|null>,
 *  aggregateRef: import('vue').Ref<HTMLElement|null>,
 *  battleRefs: import('vue').Ref<HTMLElement[]>,
 *  t: (key: string) => string,
 *  locale: import('vue').Ref<string>,
 *  nextTick: () => Promise<void>,
 * }} ctxIn
 */
type ExportContext = {
  loading: Ref<boolean>; error: Ref<string>; isSummaryView: ComputedRef<boolean>
  currentSingleIndex: ComputedRef<number>; resp: Ref<ReplayResult | null>
  aggregateRef: Ref<HTMLElement | null>; battleRefs: Ref<HTMLElement[]>
  t: (key: string) => string; locale: Ref<string>; nextTick: () => Promise<void>
}
export function useReplayPngExport(ctxIn: ExportContext) {
  const exportingPng = ref(false)

  async function downloadResultPng() {
    if (exportingPng.value || ctxIn.loading.value) return

    const exportSummary = ctxIn.isSummaryView.value
    const exportBattleIdx = exportSummary ? NaN : ctxIn.currentSingleIndex.value
    const exportTab = exportSummary ? 'aggregate' : `b${exportBattleIdx}`
    const exportTheme = readTheme()
    const exportLocale = ctxIn.locale.value
    const exportMapName = !exportSummary && ctxIn.resp.value?.battles?.[exportBattleIdx]?.mapName
      ? mapLabel(ctxIn.resp.value.battles[exportBattleIdx].mapName, exportLocale)
      : undefined

    const target = getExportTarget(exportTab, ctxIn.aggregateRef.value, ctxIn.battleRefs.value)
    if (!target) return

    let cloneCtx = null

    exportingPng.value = true
    ctxIn.error.value = ''

    try {
      let gunMarksUrl: string | null = null
      if (target.querySelector('[data-gun-marks] svg')) {
        gunMarksUrl = await loadGunMarksAtlas()
        await ctxIn.nextTick()
      }
      cloneCtx = createExportClone(target, exportTheme)
      if (gunMarksUrl) populateGunMarksImages(cloneCtx.clone, gunMarksUrl)
      prepareReplayExportClone(cloneCtx.clone)
      expandExportTables(cloneCtx.clone)
      await waitForLayout(ctxIn.nextTick)
      const measured = measureExportClone(cloneCtx.clone)
      const dims = computeExportDimensions(measured)

      const html2canvas = (await import('html2canvas')).default
      const canvas = await html2canvas(cloneCtx.clone, {
        scale: dims.scale,
        useCORS: true,
        backgroundColor: EXPORT_BG[exportTheme],
        width: dims.width,
        height: dims.height
      })

      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
      if (!blob) throw new Error('Replay PNG export: canvas.toBlob returned null')

      const filename = exportPngFilename(exportTab, isNaN(exportBattleIdx) ? 0 : exportBattleIdx, exportMapName)
      await downloadBlob(blob, filename)
    } catch (e) {
      console.error('[Replay PNG Export] failed', e)
      ctxIn.error.value = ctxIn.t('replay.png_export_failed')
    } finally {
      if (cloneCtx) cleanupExportClone(cloneCtx.container)
      exportingPng.value = false
    }
  }

  return { exportingPng, downloadResultPng }
}
