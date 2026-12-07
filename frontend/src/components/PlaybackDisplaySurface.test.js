// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import PlaybackDisplaySurface from './PlaybackDisplaySurface.vue'

const wrappers = []
const containers = []
afterEach(() => {
  wrappers.splice(0).forEach(wrapper => wrapper.unmount())
  containers.splice(0).forEach(container => container.remove())
  vi.restoreAllMocks()
})
const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height })
async function openSurface(hostRect, anchorRect, { transportRect, transportClass = 'pb-transport-slot', compact = false, dropdown = false, avoid } = {}) {
  const host = document.createElement('div')
  const anchor = document.createElement('button')
  host.getBoundingClientRect = () => hostRect
  anchor.getBoundingClientRect = () => anchorRect
  if (transportRect) {
    const transport = document.createElement('div')
    transport.className = transportClass
    transport.getBoundingClientRect = () => transportRect
    transport.appendChild(anchor)
  }
  if (compact) {
    vi.spyOn(window, 'matchMedia').mockImplementation(query => ({
      matches: query === '(pointer: coarse) and (orientation: landscape) and (height <= 520px)',
      media: query,
      onchange: null,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent: () => false,
    }))
  }
  const container = document.createElement('div')
  document.body.appendChild(container)
  containers.push(container)
  const wrapper = mount(PlaybackDisplaySurface, {
    props: { host, anchor, dropdown, avoid },
    slots: { default: '<label>Settings</label>' },
    global: { mocks: { $t: key => key } },
    attachTo: container,
  })
  wrappers.push(wrapper)
  await wrapper.setProps({ open: true })
  const panel = wrapper.get('section').element
  Object.defineProperty(panel, 'offsetWidth', { configurable: true, value: 300 })
  Object.defineProperty(panel, 'scrollHeight', { configurable: true, value: 280 })
  window.dispatchEvent(new Event('resize'))
  await wrapper.vm.$nextTick()
  return { wrapper, anchor }
}
describe('PlaybackDisplaySurface', () => {
  it('opens above Gear and shifts left to stay inside workspace', async () => {
    const { wrapper } = await openSurface(rect(20, 20, 600, 600), rect(570, 500, 44, 44))
    expect(wrapper.get('section').element.style.left).toBe('292px')
    expect(wrapper.get('section').element.style.top).toBe('196px')
    expect(wrapper.get('section').element.style.maxHeight).toBe('468px')
  })
  it('counts the panel borders in max-height so fitting content does not scroll', async () => {
    const { wrapper } = await openSurface(rect(20, 20, 600, 600), rect(570, 500, 44, 44))
    const panel = wrapper.get('section').element
    Object.defineProperty(panel, 'offsetHeight', { configurable: true, value: 282 })
    Object.defineProperty(panel, 'clientHeight', { configurable: true, value: 280 })
    window.dispatchEvent(new Event('resize'))
    await wrapper.vm.$nextTick()
    expect(panel.style.maxHeight).toBe('470px')
  })

  it('stacks above the compact landscape transport bar instead of the gear', async () => {
    const { wrapper } = await openSurface(rect(0, 0, 844, 390), rect(700, 330, 36, 36), {
      transportRect: rect(0, 318, 844, 46),
      compact: true,
    })
    expect(wrapper.get('section').element.style.top).toBe('34px')
    expect(wrapper.get('section').element.style.maxHeight).toBe('306px')
  })
  it('uses the lower side when above has insufficient room', async () => {
    const { wrapper } = await openSurface(rect(20, 20, 600, 600), rect(200, 40, 44, 44))
    expect(wrapper.get('section').element.style.top).toBe('68px')
  })
  it('opens below the header and limits the scrollable panel before overlapping progress', async () => {
    const { wrapper } = await openSurface(rect(20, 80, 600, 44), rect(560, 80, 44, 44), {
      dropdown: true,
      avoid: { getBoundingClientRect: () => rect(200, 280, 360, 80) },
    })
    const { style } = wrapper.get('section').element
    expect(style.top).toBe('48px')
    expect(style.maxHeight).toBe('148px')
  })

  it('follows an anchor that moves without resizing and stops tracking when closed', async () => {
    const frames = vi.spyOn(globalThis, 'requestAnimationFrame').mockReturnValue(27)
    const cancel = vi.spyOn(globalThis, 'cancelAnimationFrame')
    const { wrapper, anchor } = await openSurface(rect(20, 80, 600, 44), rect(560, 80, 44, 44), { dropdown: true })
    const { style } = wrapper.get('section').element
    expect(style.left).toBe('284px')
    anchor.getBoundingClientRect = () => rect(480, 120, 44, 44)
    frames.mock.lastCall[0]()
    await wrapper.vm.$nextTick()
    expect(style.left).toBe('204px')
    expect(style.top).toBe('88px')
    await wrapper.setProps({ open: false })
    expect(cancel).toHaveBeenCalledWith(27)
  })

  it('dismisses on Escape/outside while preserving anchor clicks', async () => {
    const { wrapper, anchor } = await openSurface(rect(20, 20, 600, 600), rect(200, 400, 44, 44))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('close')).toHaveLength(1)
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(wrapper.emitted('close')).toHaveLength(2)
    document.body.appendChild(anchor)
    anchor.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(wrapper.emitted('close')).toHaveLength(2)
    anchor.remove()
    await wrapper.setProps({ portrait: true })
    expect(wrapper.get('section').classes()).toContain('pb-display-portrait')
    expect(wrapper.get('section').attributes('style') || '').not.toContain('left:')
  })

  it('moves focus into the surface on open and does not hand focus to an invisible Gear', async () => {
    const { wrapper, anchor } = await openSurface(rect(20, 20, 600, 600), rect(200, 400, 44, 44))
    const panel = wrapper.get('section').element
    expect(panel.getAttribute('tabindex')).toBe('-1')
    expect(document.activeElement).toBe(panel)

    await wrapper.setProps({ open: false })
    expect(document.activeElement).not.toBe(panel)
    expect(anchor.getAttribute('tabindex')).toBeNull()
  })

  it('is a labelled dialog with a programmatic focus target', async () => {
    const { wrapper } = await openSurface(rect(20, 20, 600, 600), rect(200, 400, 44, 44))
    const panel = wrapper.get('section')
    expect(panel.attributes('role')).toBe('dialog')
    expect(panel.attributes('tabindex')).toBe('-1')
    expect(panel.attributes('aria-label')).toBe('recon.map.playback.panel_display')
  })

  it('clamps Display within .app-main scrollport under desktop-shell and prevents bottom overflow', async () => {
    const app = document.createElement('div')
    app.id = 'app'
    const main = document.createElement('main')
    main.className = 'app-main'
    Object.defineProperty(main, 'clientHeight', { value: 500, configurable: true })
    main.getBoundingClientRect = () => rect(0, 0, 1280, 500)
    app.appendChild(main)
    document.body.appendChild(app)
    containers.push(app)
    document.documentElement.classList.add('desktop-shell')
    try {
      const { wrapper } = await openSurface(rect(0, 50, 800, 600), rect(700, 90, 44, 44))
      const panel = wrapper.get('section').element
      const top = parseFloat(panel.style.top)
      const maxH = parseFloat(panel.style.maxHeight)
      // host.top = 50, .app-main bottom = 500 -> bottom relative to host <= 450 - edge(8) = 442
      expect(top + maxH).toBeLessThanOrEqual(442)
    } finally {
      document.documentElement.classList.remove('desktop-shell')
    }
  })

  it('shrinks maxHeight when top clamping pushes a tall panel down in compact landscape', async () => {
    const { wrapper } = await openSurface(rect(0, 0, 844, 360), rect(700, 315, 36, 36), {
      transportRect: rect(0, 310, 844, 44),
      compact: true,
    })
    const panel = wrapper.get('section').element
    Object.defineProperty(panel, 'scrollHeight', { configurable: true, value: 520 })
    Object.defineProperty(panel, 'offsetHeight', { configurable: true, value: 300 })
    Object.defineProperty(panel, 'clientHeight', { configurable: true, value: 298 })
    window.dispatchEvent(new Event('resize'))
    await wrapper.vm.$nextTick()
    const top = parseFloat(panel.style.top)
    const maxH = parseFloat(panel.style.maxHeight)
    expect(top).toBeGreaterThanOrEqual(8)
    expect(top + maxH).toBeLessThanOrEqual(306)
  })

  it('stacks above the 3D .controls bar in compact landscape without covering tools or timeline', async () => {
    const { wrapper } = await openSurface(rect(0, 0, 844, 390), rect(700, 344, 36, 36), {
      transportRect: rect(0, 296, 844, 88),
      transportClass: 'controls panel',
      compact: true,
    })
    const panel = wrapper.get('section').element
    expect(parseFloat(panel.style.top)).toBe(12)
    expect(parseFloat(panel.style.maxHeight)).toBe(284)
    expect(parseFloat(panel.style.maxWidth)).toBe(828)

    Object.defineProperty(panel, 'scrollHeight', { configurable: true, value: 520 })
    Object.defineProperty(panel, 'offsetHeight', { configurable: true, value: 300 })
    Object.defineProperty(panel, 'clientHeight', { configurable: true, value: 298 })
    window.dispatchEvent(new Event('resize'))
    await wrapper.vm.$nextTick()
    const top = parseFloat(panel.style.top)
    const maxH = parseFloat(panel.style.maxHeight)
    expect(top).toBeGreaterThanOrEqual(8)
    expect(top + maxH).toBeLessThanOrEqual(292)
  })

  it('clamps Display against visualViewport, --header-h, and narrow host maxWidth', async () => {
    document.documentElement.style.setProperty('--header-h', '56px')
    const savedVV = window.visualViewport
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: { offsetLeft: 0, offsetTop: 10, width: 320, height: 480, addEventListener() {}, removeEventListener() {} },
    })
    try {
      const { wrapper } = await openSurface(rect(0, 0, 280, 500), rect(220, 440, 44, 44))
      const panel = wrapper.get('section').element
      Object.defineProperty(panel, 'scrollHeight', { configurable: true, value: 420 })
      window.dispatchEvent(new Event('resize'))
      await wrapper.vm.$nextTick()
      const top = parseFloat(panel.style.top)
      const maxH = parseFloat(panel.style.maxHeight)
      const maxW = parseFloat(panel.style.maxWidth)
      // visibleTop = vvTop(10) + headerH(56) = 66 -> topMin = 66 + edge(8) = 74
      expect(top).toBeGreaterThanOrEqual(74)
      expect(top + maxH).toBeLessThanOrEqual(436)
      expect(maxW).toBe(264)
      expect(parseFloat(panel.style.left)).toBe(8)
    } finally {
      document.documentElement.style.removeProperty('--header-h')
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: savedVV })
    }
  })

})
