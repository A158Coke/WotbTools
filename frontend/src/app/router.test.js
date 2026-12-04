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
  function mountShell({ contentHeight = 4000, viewportHeight = 800 } = {}) {
    document.body.innerHTML = '<div id="app"><main class="app-main"></main></div>'
    const main = document.querySelector('#app > .app-main')
    let height = contentHeight
    Object.defineProperty(main, 'scrollHeight', { configurable: true, get: () => height })
    Object.defineProperty(main, 'clientHeight', { configurable: true, get: () => viewportHeight })
    Object.defineProperty(main, 'scrollTop', { configurable: true, writable: true, value: 0 })
    main.scrollTo = vi.fn(({ top }) => {
      main.scrollTop = Math.max(0, Math.min(top, Math.max(0, height - viewportHeight)))
    })
    main.setContentHeight = value => { height = value }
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
    await router.push({ path: '/', query: { view: 'hof' } })
    await Promise.resolve()
    main.scrollTop = 320
    await router.push({ path: '/', query: { view: 'home' } })
    await Promise.resolve()
    main.scrollTo.mockClear()
    router.back()
    await vi.waitFor(() => expect(router.currentRoute.value.query.view).toBe('hof'))
    expect(main.scrollTo).toHaveBeenCalledWith({ top: 320 })
  })

  it('keeps separate positions for repeated URLs across a cancelled Back and a canonicalizing replace', async () => {
    const main = mountShell()
    document.documentElement.classList.add('desktop-shell')
    const router = createAppRouter(createMemoryHistory())
    const hof = '/?view=hof', home = '/?view=home'
    await router.push(hof)
    main.scrollTop = 120
    await router.push(home)
    main.scrollTop = 260
    await router.push(hof)
    main.scrollTop = 400
    await router.replace(hof + '&lang=zh')
    expect(main.scrollTop).toBe(400)
    let block = true
    router.beforeEach(to => !block || to.fullPath !== home)
    const finished = () => new Promise(resolve => {
      const remove = router.afterEach((_to, _from, failure) => { remove(); resolve(failure) })
    })
    let navigation = finished()
    router.back()
    expect(await navigation).toBeTruthy()
    expect(main.scrollTop).toBe(400)
    block = false
    navigation = finished()
    router.back()
    await navigation
    await vi.waitFor(() => expect(main.scrollTop).toBe(260))
    navigation = finished()
    router.back()
    await navigation
    await vi.waitFor(() => expect(main.scrollTop).toBe(120))
  })

  function manualFrames() {
    const frames = []
    return {
      frames,
      deps: {
        requestFrame: callback => { frames.push(callback); return frames.length },
        cancelFrame: () => {},
      },
      step() { frames.shift()?.() },
      flush() { while (frames.length) frames.shift()() },
    }
  }

  it('桌面外壳：目标内容后到时在有界帧内重试恢复位置', () => {
    const main = mountShell({ contentHeight: 800 })
    document.documentElement.classList.add('desktop-shell')
    const { deps, flush } = manualFrames()
    const { options } = createAppRouter(createMemoryHistory(), deps)

    // 加载态：滚动区还不够高，浏览器把 640 夹到 0。
    expect(options.scrollBehavior({ path: '/', query: { view: 'profile' } }, from, { top: 640 })).toBe(false)
    expect(main.scrollTop).toBe(0)

    // 数据到达，滚动区变高；重试帧把位置补回来。
    main.setContentHeight(3000)
    flush()
    expect(main.scrollTop).toBe(640)
  })

  it.each([60, 120, 240])('数据在三秒后到达，%i Hz 刷新率下仍恢复', hz => {
    const main = mountShell({ contentHeight: 800 })
    document.documentElement.classList.add('desktop-shell')
    const { deps, step } = manualFrames()
    let clock = 0
    const { options } = createAppRouter(createMemoryHistory(), { ...deps, now: () => clock })

    options.scrollBehavior({ path: '/', query: { view: 'profile' } }, from, { top: 640 })
    for (let i = 0; i < hz * 3; i++) { clock += 1000 / hz; step() }
    expect(main.scrollTop).toBe(0)

    main.setContentHeight(3000)
    clock += 8
    step()
    expect(main.scrollTop).toBe(640)
  })

  it('桌面外壳：超过毫秒预算后停止重试，不再追随后续内容', () => {
    const main = mountShell({ contentHeight: 800 })
    document.documentElement.classList.add('desktop-shell')
    const { frames, deps, step, flush } = manualFrames()
    let clock = 0
    const { options } = createAppRouter(createMemoryHistory(), { ...deps, now: () => clock })

    options.scrollBehavior({ path: '/', query: { view: 'profile' } }, from, { top: 640 })
    for (let i = 0; i < 10; i++) { clock += 1000; step() }
    expect(frames.length).toBe(0)
    main.setContentHeight(3000)
    flush()
    expect(main.scrollTop).toBe(0)
  })

  it('桌面外壳：新导航取消尚未完成的位置恢复', async () => {
    const main = mountShell({ contentHeight: 800 })
    document.documentElement.classList.add('desktop-shell')
    const { deps, flush } = manualFrames()
    const router = createAppRouter(createMemoryHistory(), deps)

    router.options.scrollBehavior({ path: '/', query: { view: 'profile' } }, from, { top: 640 })
    main.setContentHeight(3000)
    await router.push({ path: '/', query: { view: 'home' } })

    flush()
    expect(main.scrollTop).toBe(0)
  })

  it('桌面外壳：用户滚动取消尚未完成的位置恢复', () => {
    const main = mountShell({ contentHeight: 800 })
    document.documentElement.classList.add('desktop-shell')
    const { deps, flush } = manualFrames()
    const { options } = createAppRouter(createMemoryHistory(), deps)

    options.scrollBehavior({ path: '/', query: { view: 'profile' } }, from, { top: 640 })
    main.dispatchEvent(new Event('wheel'))
    main.setContentHeight(3000)

    flush()
    expect(main.scrollTop).toBe(0)
  })
})

it('treats the two platform links as navigations from the shared download page', async () => {
  const router = createAppRouter(createMemoryHistory())
  for (const path of ['/download', '/download/windows', '/download/android', '/download/windows']) {
    await router.push(path)
    expect(router.currentRoute.value.path).toBe(path)
  }
})
