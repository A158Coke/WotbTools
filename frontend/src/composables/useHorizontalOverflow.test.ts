// @vitest-environment happy-dom
import { defineComponent, h, nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useHorizontalOverflow } from './useHorizontalOverflow'

function setBoxMetrics(el: HTMLElement, clientWidth: number, scrollWidth: number) {
  Object.defineProperty(el, 'clientWidth', { value: clientWidth, configurable: true })
  Object.defineProperty(el, 'scrollWidth', { value: scrollWidth, configurable: true })
}

describe('useHorizontalOverflow', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('tracks overflow on mount, resize observer updates, window resize, and reactive deps', async () => {
    const callbacks = new Set<() => void>()
    class MockResizeObserver {
      cb: () => void
      constructor(cb: () => void) {
        this.cb = cb
        callbacks.add(cb)
      }
      observe() {}
      unobserve() {}
      disconnect() {
        callbacks.delete(this.cb)
      }
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver)

    const colCount = ref(2)
    let api!: ReturnType<typeof useHorizontalOverflow>

    const Host = defineComponent({
      setup() {
        const wrap = ref<HTMLElement | null>(null)
        const content = ref<HTMLElement | null>(null)
        api = useHorizontalOverflow(wrap, content, [colCount])
        return () => h('div', { ref: wrap, class: 'wrap' }, [
          h('table', { ref: content, 'data-cols': colCount.value }),
          api.hasHorizontalOverflow.value ? h('p', { class: 'hint' }, 'scroll') : null,
        ])
      },
    })

    const wrapper = mount(Host)
    const wrapEl = wrapper.get('.wrap').element as HTMLElement

    // Hidden / zero-width element must report false
    setBoxMetrics(wrapEl, 0, 400)
    api.measure()
    await nextTick()
    expect(api.hasHorizontalOverflow.value).toBe(false)
    expect(wrapper.find('.hint').exists()).toBe(false)

    // Exact fit (no horizontal overflow)
    setBoxMetrics(wrapEl, 360, 360)
    for (const cb of callbacks) cb()
    await nextTick()
    expect(api.hasHorizontalOverflow.value).toBe(false)
    expect(wrapper.find('.hint').exists()).toBe(false)

    // Overflow detected via ResizeObserver
    setBoxMetrics(wrapEl, 360, 620)
    for (const cb of callbacks) cb()
    await nextTick()
    expect(api.hasHorizontalOverflow.value).toBe(true)
    expect(wrapper.find('.hint').exists()).toBe(true)

    // Window resize removes overflow
    setBoxMetrics(wrapEl, 800, 620)
    window.dispatchEvent(new Event('resize'))
    await nextTick()
    expect(api.hasHorizontalOverflow.value).toBe(false)
    expect(wrapper.find('.hint').exists()).toBe(false)

    // Reactive dependency update defers measurement to rAF (no synchronous mid-patch reflow)
    setBoxMetrics(wrapEl, 360, 520)
    colCount.value = 8
    await nextTick()
    expect(api.hasHorizontalOverflow.value).toBe(false)
    await new Promise(resolve => requestAnimationFrame(resolve))
    await nextTick()
    expect(api.hasHorizontalOverflow.value).toBe(true)
    expect(wrapper.find('.hint').exists()).toBe(true)

    wrapper.unmount()
  })
})
