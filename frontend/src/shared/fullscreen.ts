/**
 * Fullscreen DOM contract shared by every scene surface (2D / 3D replay, map
 * preview, shots viewer).
 *
 * Native fullscreen is owned by `document.fullscreenElement`; iOS never gets a
 * native element there, so the app uses the same root class + `<html>` marker
 * for an in-app overlay. Consumers must not invent a second class or attribute.
 */
export const PSEUDO_FULLSCREEN_CLASS = 'pb-pseudo-fullscreen'
export const PSEUDO_SCROLL_LOCK_ATTR = 'data-pb-pseudo-fullscreen'

export function isPseudoFullscreenElement(el: Element | null | undefined): boolean {
  return !!el && el.classList.contains(PSEUDO_FULLSCREEN_CLASS)
}

/** True when `el` owns native fullscreen or is the current in-app pseudo root. */
export function isElementFullscreen(el: Element | null | undefined): boolean {
  if (!el || typeof document === 'undefined') return false
  return document.fullscreenElement === el || isPseudoFullscreenElement(el)
}

/** The active fullscreen root, native first, then the in-app pseudo root. */
export function activeFullscreenRoot(doc: Document | null = typeof document !== 'undefined' ? document : null): Element | null {
  if (!doc) return null
  return doc.fullscreenElement ?? doc.querySelector(`.${PSEUDO_FULLSCREEN_CLASS}`)
}
