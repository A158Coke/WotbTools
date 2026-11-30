import { useMediaQuery } from '@vueuse/core'

/**
 * 桌面端“固定外壳”布局开关：整页不滚动，只有侧栏和主区域（.app-main）滚动。
 * 手机 / 窄屏 / 矮窗口返回 false，保持原来的整页滚动。
 * 返回 true 时 AppShell 给 <html> 加 `desktop-shell`，规则见 styles/app-shell.css；
 * 需要在主区域内部滚动表格的页面，根节点再加 `page-fill`。
 */
export const DESKTOP_FILL_QUERY = '(min-width: 768px) and (min-height: 700px)'

export function useDesktopFill() {
  return useMediaQuery(DESKTOP_FILL_QUERY)
}
