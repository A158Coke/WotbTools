/** 桌面壳的默认页面滚动区。固定列表由自身的数据区负责滚动；
 * 手机、窄屏或矮窗口下返回 null，由浏览器文档承载页面滚动。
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
