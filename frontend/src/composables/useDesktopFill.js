import { useMediaQuery } from '@vueuse/core'

/**
 * 桌面端“固定外壳”布局开关：整页不滚动，只有表格/列表区域在固定区块内滚动。
 * 手机 / 窄屏 / 矮窗口返回 false，保持原来的整页滚动。
 * 返回 true 时，页面根节点加 `page-fill`，规则见 styles/app-shell.css。
 */
export const DESKTOP_FILL_QUERY = '(min-width: 768px) and (min-height: 700px)'

export function useDesktopFill() {
  return useMediaQuery(DESKTOP_FILL_QUERY)
}
