// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'
import { DESKTOP_FILL_QUERY, useDesktopFill, useTableFill } from './useDesktopFill.js'

afterEach(() => {
  vi.unstubAllGlobals()
})

function stubMatchMedia(matches: boolean) {
  const queries: string[] = []
  vi.stubGlobal('matchMedia', (query: string) => {
    queries.push(query)
    return { matches, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }
  })
  return queries
}

describe('useDesktopFill', () => {
  it('只在宽 ≥768px 且高 ≥700px 时启用固定外壳', () => {
    expect(DESKTOP_FILL_QUERY).toBe('(min-width: 768px) and (min-height: 700px)')
  })

  it('桌面视口返回 true', () => {
    const queries = stubMatchMedia(true)
    expect(useDesktopFill().value).toBe(true)
    expect(queries).toContain(DESKTOP_FILL_QUERY)
  })

  it('手机 / 矮窗口返回 false', () => {
    stubMatchMedia(false)
    expect(useDesktopFill().value).toBe(false)
  })
})

it('根据固定区与真实表头预算降级；反馈长行和数据增长不切换模式，恢复留有滞回', () => {
  stubMatchMedia(true)
  const main = document.createElement('main')
  main.className = 'app-main'
  main.innerHTML = '<section><div data-scroll-id="list"><table><thead></thead><tbody><tr><td>Feedback</td></tr></tbody></table></div></section>'
  const root = main.firstElementChild as HTMLElement
  const body = root.firstElementChild as HTMLElement
  body.style.setProperty('--row-h', '40px')
  body.style.setProperty('--space-4', '16px')
  document.body.append(main)
  let dataHeight = 800
  let fixedHeight = 220
  Object.defineProperty(main, 'clientHeight', { value: 416 })
  Object.defineProperty(body, 'clientHeight', { get: () => dataHeight - 16 })
  vi.spyOn(root, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 600, 416))
  vi.spyOn(body, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, fixedHeight, 600, dataHeight))
  vi.spyOn(body.querySelector('thead')!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 52))
  let resize!: () => void
  let frame!: () => void
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback }
    observe() {}
    disconnect() {}
  })
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { frame = callback; return 1 })
  const scope = effectScope()
  try {
    const mode = scope.run(() => useTableFill(ref(root), 'list').mode)!
    expect(mode.value).toBe('pane')
    // 备注、状态控件等可变行换行，占用的是已有的数据滚动区。
    vi.spyOn(body.querySelector('tbody tr')!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 240))
    resize()
    frame()
    expect(mode.value).toBe('pane')
    fixedHeight += 10
    resize()
    frame()
    expect(mode.value).toBe('main')
    dataHeight *= 2
    fixedHeight -= 10
    resize()
    frame()
    expect(mode.value).toBe('main')
    fixedHeight -= 16
    resize()
    frame()
    expect(mode.value).toBe('pane')
  } finally {
    scope.stop()
    main.remove()
  }
})
