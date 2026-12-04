// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { ref } from 'vue'
import { bottomSafeAreaHeight, usePaneFillHeight } from './usePaneFillHeight.js'

describe('bottomSafeAreaHeight', () => {
  it('没有安全区（桌面 / 无刘海设备）：预算为 0，且不留下探针节点', () => {
    const before = document.body.childElementCount
    expect(bottomSafeAreaHeight()).toBe(0)
    expect(document.body.childElementCount).toBe(before)
  })

  it('没有 document：预算为 0', () => {
    expect(bottomSafeAreaHeight(null)).toBe(0)
  })
})

it('伪全屏根按可视视口高度测量，退出后回到布局测量', () => {
  document.body.innerHTML = '<div id="app"><main class="app-main"></main></div>'
  document.documentElement.classList.add('desktop-shell')
  const main = document.querySelector('.app-main')
  const innerHeightDesc = Object.getOwnPropertyDescriptor(window, 'innerHeight')
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 812 })
  vi.spyOn(main, 'getBoundingClientRect').mockImplementation(() => ({ bottom: 700 }))
  const wrapper = mount({
    setup() {
      const target = ref(null)
      return { target, ...usePaneFillHeight(target) }
    },
    template: '<div ref="target"></div>',
  }, { attachTo: main })
  try {
    vi.spyOn(wrapper.element, 'getBoundingClientRect').mockImplementation(() => ({ top: 100 }))
    wrapper.element.classList.add('pb-pseudo-fullscreen')
    wrapper.vm.measure()
    expect(wrapper.vm.height).toBe('812px')

    wrapper.element.classList.remove('pb-pseudo-fullscreen')
    wrapper.vm.measure()
    expect(wrapper.vm.height).toBe('600px')
  } finally {
    wrapper.unmount()
    document.documentElement.classList.remove('desktop-shell')
    document.body.innerHTML = ''
    if (innerHeightDesc) Object.defineProperty(window, 'innerHeight', innerHeightDesc)
    else delete window.innerHeight
    vi.unstubAllGlobals()
  }
})

it('主区变矮后按布局位置重新填高，页面已有滚动量不会加到地图高度', async () => {
  document.body.innerHTML = '<div id="app"><main class="app-main"></main></div>'
  document.documentElement.classList.add('desktop-shell')
  const main = document.querySelector('.app-main')
  const callbacks = []
  const observed = []
  let bottom = 700
  vi.spyOn(main, 'getBoundingClientRect').mockImplementation(() => ({ bottom }))
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback) { callbacks.push(callback) }
    observe(target) { observed.push(target) }
    disconnect() {}
  })
  const wrapper = mount({
    setup() {
      const target = ref(null)
      return { target, ...usePaneFillHeight(target) }
    },
    template: '<div ref="target"></div>',
  }, { attachTo: main })
  try {
    vi.spyOn(wrapper.element, 'getBoundingClientRect').mockImplementation(() => ({ top: 100 - main.scrollTop }))
    wrapper.vm.measure()
    expect(wrapper.vm.height).toBe('600px')
    expect(observed).toContain(main)
    main.scrollTop = 80
    bottom = 650
    callbacks.forEach(callback => callback())
    await new Promise(resolve => requestAnimationFrame(resolve))
    expect(wrapper.vm.height).toBe('550px')
  } finally {
    wrapper.unmount()
    document.documentElement.classList.remove('desktop-shell')
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  }
})
