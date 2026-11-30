/**
 * 桌面端固定外壳下，整页（window）不再滚动，滚动容器是 `#app > .app-main`。
 * 依赖 window.scrollY / window.scrollTo 的代码改用这里的工具；
 * 非桌面外壳（手机、窄屏、矮窗口）时 getScrollRoot() 返回 null，调用方继续用 window。
 */
export const DESKTOP_SHELL_CLASS = 'desktop-shell'

function defaultDocument(): Document | null {
  return typeof document !== 'undefined' ? document : null
}

export function isDesktopShell(doc: Document | null = defaultDocument()): boolean {
  return Boolean(doc?.documentElement.classList.contains(DESKTOP_SHELL_CLASS))
}

export function getScrollRoot(doc: Document | null = defaultDocument()): HTMLElement | null {
  if (!doc || !isDesktopShell(doc)) return null
  return doc.querySelector<HTMLElement>('#app > .app-main')
}

/** 把当前滚动容器滚到指定位置；处于桌面外壳时返回 true，否则不做任何事并返回 false。 */
export function scrollRootTo(top: number, behavior: ScrollBehavior = 'auto', doc: Document | null = defaultDocument()): boolean {
  const root = getScrollRoot(doc)
  if (!root) return false
  root.scrollTo({ top, behavior })
  return true
}
