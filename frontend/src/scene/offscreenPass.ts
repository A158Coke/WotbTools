import type { WebGLRenderer } from 'three'

// Water and soft particles use different targets and exclusion lists. Neither
// pass owns a pending shadow refresh, the caller's cube face or its mip level.
export function withOffscreenPass(renderer: WebGLRenderer, draw: () => void) {
  const target = renderer.getRenderTarget()
  const face = renderer.getActiveCubeFace()
  const mip = renderer.getActiveMipmapLevel()
  const autoClear = renderer.autoClear
  const { autoUpdate, needsUpdate } = renderer.shadowMap
  try {
    renderer.shadowMap.autoUpdate = false
    renderer.shadowMap.needsUpdate = false
    draw()
  } finally {
    renderer.autoClear = autoClear
    renderer.shadowMap.autoUpdate = autoUpdate
    renderer.shadowMap.needsUpdate = needsUpdate
    renderer.setRenderTarget(target, face, mip)
  }
}
