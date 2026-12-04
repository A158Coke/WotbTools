import type { PerspectiveCamera } from 'three'

// The 3D stage carries page/HUD chrome at the top; keeping the orbit target
// dead-centre leaves a large slab of foreground ground at the bottom. Shift the
// principal point up so the target projects at ~2/3 of the viewport height from
// the top (~1/3 from the bottom): the composition breathes toward the sky and the
// lower third stays ground, without moving the orbit pivot. Shift = height/6
// (centre H/2 + H/6 = 2H/3); proportional so the framing holds at any size.
export const VIEW_SHIFT_RATIO = 1 / 6

export function viewShiftPx(heightPx: number): number {
  if (!Number.isFinite(heightPx) || heightPx <= 0) return 0
  return Math.round(heightPx * VIEW_SHIFT_RATIO)
}

/**
 * Apply the replay view composition to a camera viewport: `setViewOffset` keeps
 * aspect/projection in sync while moving the principal point `shift` px up.
 * Call on creation and on every resize; other `updateProjectionMatrix()` calls
 * keep the offset because the camera view stays enabled.
 */
export function applyViewComposition(camera: PerspectiveCamera, width: number, height: number): void {
  const w = Math.max(1, Math.round(width))
  const h = Math.max(1, Math.round(height))
  camera.setViewOffset(w, h, 0, -viewShiftPx(h), w, h)
}