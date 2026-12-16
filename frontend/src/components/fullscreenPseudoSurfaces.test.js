import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const read = (path) => readFileSync(resolve(here, path), 'utf8')

const surfaces = [
  ['Replay3DPane.vue', "'pb-pseudo-fullscreen': pseudoFullscreen"],
  ['MapPreview2DPane.vue', "'pb-pseudo-fullscreen': pseudoFullscreen"],
  ['MapPreview3DPane.vue', "'pb-pseudo-fullscreen': pseudoFullscreen"],
  ['ReplayShotsPane.vue', "'pb-pseudo-fullscreen': pseudoFullscreen"],
]

describe('pseudo fullscreen surfaces', () => {
  it.each(surfaces)('%s binds the shared pseudo root class', (file, marker) => {
    expect(read(file)).toContain(marker)
  })

  it('styles every pseudo root as a fixed viewport overlay with safe areas', () => {
    expect(read('../styles/playback-workspace-3d.css')).toContain('.pb-root.playback-workspace.pb-pseudo-fullscreen')
    for (const file of ['MapPreview2DPane.css', 'MapPreview3DPane.css', 'replay-shots.css']) {
      const css = read(file)
      expect(css).toMatch(/\.(map2d|map3d|shots-pane)\.pb-pseudo-fullscreen/)
      expect(css).toContain('position: fixed')
      expect(css).toContain('100dvh')
      expect(css).toContain('env(safe-area-inset-top')
    }
  })

  it('measurement and overlay helpers recognise the pseudo root', () => {
    expect(read('../composables/usePaneFillHeight.js')).toContain('isElementFullscreen(el)')
    expect(read('./replay3dPaneC.ts')).toContain('isElementFullscreen(root)')
    expect(read('./PlaybackMobileOverlay.vue')).toContain('activeFullscreenRoot()')
  })

  it('does not disable touch gestures on the pseudo roots', () => {
    for (const file of ['../styles/playback-workspace-3d.css', 'MapPreview2DPane.css', 'MapPreview3DPane.css', 'replay-shots.css']) {
      expect(read(file)).not.toMatch(/\.pb-pseudo-fullscreen[^{]*\{[^}]*touch-action:\s*none/s)
    }
  })
})
