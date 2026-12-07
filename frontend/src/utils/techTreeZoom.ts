export const TECH_TREE_MIN_SCALE = 0.35
export const TECH_TREE_MAX_SCALE = 1.4
export const TECH_TREE_ZOOM_STEP = 0.12
export const TECH_TREE_PORTRAIT_INITIAL_SCALE = 0.72

export function clampTechTreeScale(scale: number): number {
  if (Number.isNaN(scale)) return 1
  return Math.min(TECH_TREE_MAX_SCALE, Math.max(TECH_TREE_MIN_SCALE, scale))
}

export function computeTechTreeInitialScale(portrait: boolean): number {
  return portrait ? TECH_TREE_PORTRAIT_INITIAL_SCALE : 1
}

export function computeTechTreeFitScale(
  viewportW: number,
  viewportH: number,
  rawW: number,
  rawH: number,
  padding = 16,
): number {
  if (
    !Number.isFinite(viewportW) || !Number.isFinite(viewportH)
    || !Number.isFinite(rawW) || !Number.isFinite(rawH)
    || viewportW <= 0 || viewportH <= 0 || rawW <= 0 || rawH <= 0
  ) {
    return 1
  }
  const pad = Number.isFinite(padding) && padding > 0 ? padding : 0
  const availW = viewportW > pad * 2 ? viewportW - pad * 2 : viewportW
  const availH = viewportH > pad * 2 ? viewportH - pad * 2 : viewportH
  const fit = Math.min(availW / rawW, availH / rawH, 1)
  return Math.min(1, clampTechTreeScale(fit))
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
