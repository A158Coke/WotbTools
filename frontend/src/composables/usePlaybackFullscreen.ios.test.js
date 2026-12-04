// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { usePlaybackFullscreen } from './usePlaybackFullscreen.ts'
import { effectScope } from 'vue'
import { flush, stubBrowserApis, stubMatchMedia } from '../test/usePlaybackFullscreenTestHelpers.js'

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
const IPAD_DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'
const DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36'

function mountPseudoOnIos({ userAgent = IPHONE, maxTouchPoints = 5 } = {}) {
  vi.stubGlobal('navigator', { userAgent, maxTouchPoints })
  const root = document.body.lastElementChild
  const scope = effectScope()
  let api
  scope.run(() => {
    api = usePlaybackFullscreen({ target: () => root, preferPseudo: true })
  })
  return { api, root, stop: () => scope.stop() }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
  document.body.removeAttribute('style')
  document.documentElement.removeAttribute('data-pb-pseudo-fullscreen')
  document.documentElement.removeAttribute('style')
})

describe('usePlaybackFullscreen iOS pseudo fullscreen', () => {
  it('uses the in-app overlay without calling the native Fullscreen API', () => {
    stubMatchMedia()
    stubBrowserApis({ fullscreen: false })
    const request = vi.fn()
    document.body.lastElementChild.requestFullscreen = request
    const { api, stop } = mountPseudoOnIos()
    try {
      expect(api.fullscreenSupported.value).toBe(true)
      api.toggleFullscreen()
      expect(request).not.toHaveBeenCalled()
      expect(api.pseudoFullscreen.value).toBe(true)
      expect(api.isFullscreen.value).toBe(true)
      expect(document.documentElement.hasAttribute('data-pb-pseudo-fullscreen')).toBe(true)
      api.toggleFullscreen()
      expect(api.isFullscreen.value).toBe(false)
      expect(document.documentElement.hasAttribute('data-pb-pseudo-fullscreen')).toBe(false)
    } finally { stop() }
  })

  it('locks page scroll on entry and restores the saved offset on exit', () => {
    stubMatchMedia()
    stubBrowserApis({ fullscreen: false })
    const scrollTo = vi.fn()
    const scrollToDesc = Object.getOwnPropertyDescriptor(window, 'scrollTo')
    Object.defineProperty(window, 'scrollTo', { configurable: true, value: scrollTo })
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 180 })
    const { api, stop } = mountPseudoOnIos()
    try {
      api.toggleFullscreen()
      expect(document.body.style.position).toBe('fixed')
      expect(document.body.style.top).toBe('-180px')
      expect(document.body.style.overflow).toBe('hidden')
      expect(document.documentElement.style.overflow).toBe('hidden')
      api.toggleFullscreen()
      expect(document.body.style.position).toBe('')
      expect(document.body.style.top).toBe('')
      expect(document.documentElement.style.overflow).toBe('')
      expect(scrollTo).toHaveBeenCalledWith(0, 180)
    } finally {
      stop()
      if (scrollToDesc) Object.defineProperty(window, 'scrollTo', scrollToDesc)
      else delete window.scrollTo
    }
  })

  it('treats iPadOS desktop-mode UAs with touch points as iOS', () => {
    stubMatchMedia()
    stubBrowserApis({ fullscreen: false })
    const { api, stop } = mountPseudoOnIos({ userAgent: IPAD_DESKTOP, maxTouchPoints: 2 })
    try {
      expect(api.fullscreenSupported.value).toBe(true)
      api.toggleFullscreen()
      expect(api.pseudoFullscreen.value).toBe(true)
    } finally { stop() }
  })

  it('keeps the native path on non-iOS even when preferPseudo is set', async () => {
    stubMatchMedia()
    const { calls } = stubBrowserApis()
    const { api, stop } = mountPseudoOnIos({ userAgent: DESKTOP, maxTouchPoints: 0 })
    try {
      api.toggleFullscreen()
      expect(calls.request).toBe(1)
      expect(api.pseudoFullscreen.value).toBe(false)
      await flush()
      expect(api.isFullscreen.value).toBe(true)
    } finally { stop() }
  })

  it('exits on pagehide and cleans the lock/listeners on scope dispose', () => {
    stubMatchMedia()
    stubBrowserApis({ fullscreen: false })
    const { api, stop } = mountPseudoOnIos()
    api.toggleFullscreen()
    window.dispatchEvent(new Event('pagehide'))
    expect(api.pseudoFullscreen.value).toBe(false)
    expect(document.documentElement.hasAttribute('data-pb-pseudo-fullscreen')).toBe(false)

    api.toggleFullscreen()
    expect(document.body.style.position).toBe('fixed')
    stop()
    expect(document.documentElement.hasAttribute('data-pb-pseudo-fullscreen')).toBe(false)
    expect(document.body.style.position).toBe('')
  })
})
