// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DESKTOP_SHELL_CLASS, getScrollRoot, isDesktopShell, scrollRootTo } from './scrollRoot.js'

function mountShell() {
  document.body.innerHTML = '<div id="app"><main class="app-main"></main></div>'
  const main = document.querySelector('#app > .app-main') as HTMLElement
  main.scrollTo = vi.fn() as unknown as typeof main.scrollTo
  return main
}

afterEach(() => {
  document.documentElement.classList.remove(DESKTOP_SHELL_CLASS)
  document.body.innerHTML = ''
})

describe('desktop shell scroll root', () => {
  it('window 是滚动容器：没有 desktop-shell 类时返回 null 且不滚动', () => {
    const main = mountShell()
    expect(isDesktopShell()).toBe(false)
    expect(getScrollRoot()).toBeNull()
    expect(scrollRootTo(0)).toBe(false)
    expect(main.scrollTo).not.toHaveBeenCalled()
  })

  it('桌面外壳：滚动容器是 #app > .app-main', () => {
    const main = mountShell()
    document.documentElement.classList.add(DESKTOP_SHELL_CLASS)
    expect(isDesktopShell()).toBe(true)
    expect(getScrollRoot()).toBe(main)
    expect(scrollRootTo(120, 'smooth')).toBe(true)
    expect(main.scrollTo).toHaveBeenCalledWith({ top: 120, behavior: 'smooth' })
  })

  it('桌面外壳但主区域还没渲染时返回 null', () => {
    document.documentElement.classList.add(DESKTOP_SHELL_CLASS)
    expect(getScrollRoot()).toBeNull()
    expect(scrollRootTo(0)).toBe(false)
  })
})
