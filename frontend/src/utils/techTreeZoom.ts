export const TECH_TREE_CELL_WIDTH = 216
export const TECH_TREE_CELL_HEIGHT = 96
export const TECH_TREE_MIN_TOUCH_TARGET = 44
/** 保底单格命中区 >= 44×44px（96 × 0.46 = 44.16px）的可交互缩放下限 */
export const TECH_TREE_MIN_SCALE = Math.ceil(
  (TECH_TREE_MIN_TOUCH_TARGET / Math.min(TECH_TREE_CELL_WIDTH, TECH_TREE_CELL_HEIGHT)) * 100,
) / 100
export const TECH_TREE_MAX_SCALE = 1.4
export const TECH_TREE_ZOOM_STEP = 0.12
export const TECH_TREE_PORTRAIT_INITIAL_SCALE = 0.72

export interface TechTreeFitTarget {
  /** 不受下限钳制时完整放下整棵树所需的理想比例（上限 1） */
  rawFitScale: number
  /** 钳制到可交互缩放区间 [TECH_TREE_MIN_SCALE, 1] 后的实际目标比例 */
  scale: number
  /** 在守住 44px 节点触控底线的前提下，当前视口能否一屏完整放下整棵树 */
  fitsEntireTree: boolean
}

export function clampTechTreeScale(scale: number): number {
  if (Number.isNaN(scale)) return 1
  return Math.min(TECH_TREE_MAX_SCALE, Math.max(TECH_TREE_MIN_SCALE, scale))
}

export function computeTechTreeInitialScale(portrait: boolean): number {
  return portrait ? TECH_TREE_PORTRAIT_INITIAL_SCALE : 1
}

export function resolveTechTreeFitTarget(
  viewportW: number,
  viewportH: number,
  rawW: number,
  rawH: number,
  padding = 16,
): TechTreeFitTarget {
  if (
    !Number.isFinite(viewportW) || !Number.isFinite(viewportH)
    || !Number.isFinite(rawW) || !Number.isFinite(rawH)
    || viewportW <= 0 || viewportH <= 0 || rawW <= 0 || rawH <= 0
  ) {
    return { rawFitScale: 1, scale: 1, fitsEntireTree: true }
  }
  const pad = Number.isFinite(padding) && padding > 0 ? padding : 0
  const availW = viewportW > pad * 2 ? viewportW - pad * 2 : viewportW
  const availH = viewportH > pad * 2 ? viewportH - pad * 2 : viewportH
  const rawFitScale = Math.min(availW / rawW, availH / rawH, 1)
  return {
    rawFitScale,
    scale: Math.min(1, clampTechTreeScale(rawFitScale)),
    fitsEntireTree: rawFitScale >= TECH_TREE_MIN_SCALE - 1e-6,
  }
}

export function computeTechTreeFitScale(
  viewportW: number,
  viewportH: number,
  rawW: number,
  rawH: number,
  padding = 16,
): number {
  return resolveTechTreeFitTarget(viewportW, viewportH, rawW, rawH, padding).scale
}

export function computeZoomScrollOffset(
  scrollPos: number,
  anchorInViewport: number,
  prevScale: number,
  nextScale: number,
): number {
  const safeScroll = Number.isFinite(scrollPos) ? scrollPos : 0
  if (
    !Number.isFinite(anchorInViewport)
    || !Number.isFinite(prevScale) || prevScale <= 0
    || !Number.isFinite(nextScale) || nextScale <= 0
  ) {
    return Math.max(0, safeScroll)
  }
  const next = (safeScroll + anchorInViewport) * (nextScale / prevScale) - anchorInViewport
  return Math.max(0, next)
}

export function stepTechTreeScale(current: number, direction: 1 | -1): number {
  const base = clampTechTreeScale(current)
  const stepped = Math.round((base + direction * TECH_TREE_ZOOM_STEP) * 100) / 100
  return clampTechTreeScale(stepped)
}
