// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { createAppRouter } from './router.js'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('Android route canonicalization', () => {
  it.each(['/', '/index.html'])('replaces stale Home on %s with the route default and preserves unrelated query/hash', async path => {
    vi.stubEnv('MODE', 'android')
    const router = createAppRouter(createMemoryHistory())

    await router.push(`${path}?view=home&lang=zh#guide`)
    await router.isReady()

    expect(router.currentRoute.value.path).toBe(path)
    expect(router.currentRoute.value.query).toEqual({ lang: 'zh' })
    expect(router.currentRoute.value.hash).toBe('#guide')
  })

  it.each(['/download/android', '/sponsor'])('strips unsupported Home from Android path route %s instead of overriding path ownership', async path => {
    vi.stubEnv('MODE', 'android')
    const router = createAppRouter(createMemoryHistory())

    await router.push(`${path}?view=home&lang=zh#guide`)
    await router.isReady()

    expect(router.currentRoute.value.path).toBe(path)
    expect(router.currentRoute.value.query).toEqual({ lang: 'zh' })
    expect(router.currentRoute.value.hash).toBe('#guide')
  })

  it('does not rewrite the Web Home deep link', async () => {
    vi.stubEnv('MODE', 'test')
    const router = createAppRouter(createMemoryHistory())

    await router.push('/?view=home&lang=zh#guide')
    await router.isReady()

    expect(router.currentRoute.value.query).toEqual({ view: 'home', lang: 'zh' })
    expect(router.currentRoute.value.hash).toBe('#guide')
  })
})

describe('scrollBehavior', () => {
  function mountShell() {
    document.body.innerHTML = '<div id="app"><main class="app-main"></main></div>'
    const main = document.querySelector('#app > .app-main')
    Object.defineProperty(main, 'scrollTop', { configurable: true, writable: true, value: 0 })
    main.scrollTo = vi.fn()
    return main
  }

  afterEach(() => {
    document.documentElement.classList.remove('desktop-shell')
    document.body.innerHTML = ''
  })

  const from = { path: '/', query: { view: 'home' } }

  it('普通模式沿用 window 滚动：换页回到顶部，同页保持位置，历史前进后退恢复位置', () => {
    const { options } = createAppRouter(createMemoryHistory())
    expect(options.scrollBehavior({ path: '/', query: { view: 'hof' } }, from, null)).toEqual({ top: 0 })
    expect(options.scrollBehavior({ path: '/', query: { view: 'home' } }, from, null)).toBe(false)
    expect(options.scrollBehavior({ path: '/', query: { view: 'hof' } }, from, { top: 240 })).toEqual({ top: 240 })
  })

  it('桌面外壳：换页重置 .app-main 的滚动，不再让 window 滚动', () => {
    const main = mountShell()
    document.documentElement.classList.add('desktop-shell')
    const { options } = createAppRouter(createMemoryHistory())
    expect(options.scrollBehavior({ path: '/', query: { view: 'hof' } }, from, null)).toBe(false)
    expect(main.scrollTo).toHaveBeenCalledWith({ top: 0 })
  })

  it('桌面外壳：同页切换保持滚动位置', () => {
    const main = mountShell()
    document.documentElement.classList.add('desktop-shell')
    const { options } = createAppRouter(createMemoryHistory())
    expect(options.scrollBehavior({ path: '/', query: { view: 'home' } }, from, null)).toBe(false)
    expect(main.scrollTo).not.toHaveBeenCalled()
  })

  it('桌面外壳：历史前进后退恢复到保存的位置', () => {
    const main = mountShell()
    document.documentElement.classList.add('desktop-shell')
    const { options } = createAppRouter(createMemoryHistory())
    expect(options.scrollBehavior({ path: '/', query: { view: 'hof' } }, from, { top: 240 })).toBe(false)
    expect(main.scrollTo).toHaveBeenCalledWith({ top: 240 })
  })

  it('桌面外壳：按 history entry 记录 .app-main 的位置，前进后退优先用它覆盖 window 的 savedPosition', async () => {
    const main = mountShell()
    document.documentElement.classList.add('desktop-shell')
    const router = createAppRouter(createMemoryHistory())
    const { options } = router

    await router.push({ path: '/', query: { view: 'hof' } })
    main.scrollTop = 320
    await router.push({ path: '/', query: { view: 'home' } })
    main.scrollTo.mockClear()

    expect(options.scrollBehavior({ path: '/', query: { view: 'hof' }, fullPath: '/?view=hof' }, { path: '/', query: { view: 'home' }, fullPath: '/?view=home' }, { top: 0 })).toBe(false)
    expect(main.scrollTo).toHaveBeenCalledWith({ top: 320 })
  })
})
