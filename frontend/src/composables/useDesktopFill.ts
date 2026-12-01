import { computed, ref, toValue, watch, type MaybeRefOrGetter, type Ref } from 'vue'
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

const pixels = (value: string) => Number.parseFloat(value) || 0

// 表格起点包含前置标题和工具栏。沿祖先链只扣后置分页、间距和内边距；
// 即使数据区被自身的最小尺寸撑到 main 外，也不会把溢出部分误算为可用高度。
function availableDataHeight(main: HTMLElement, body: HTMLElement) {
  const mainTop = main.getBoundingClientRect().top + main.clientTop
  const bodyBox = body.getBoundingClientRect()
  let available = main.clientHeight - (bodyBox.top - mainTop + main.scrollTop)
  available -= bodyBox.height - body.clientHeight
  for (let child: HTMLElement = body; child !== main && child.parentElement; child = child.parentElement) {
    const parent = child.parentElement
    const style = getComputedStyle(parent)
    available -= pixels(getComputedStyle(child).marginBottom) + pixels(style.paddingBottom)
    if (parent !== main) available -= pixels(style.borderBottomWidth)
    for (let next = child.nextElementSibling; next; next = next.nextElementSibling) {
      const siblingStyle = getComputedStyle(next)
      if (!next.getClientRects().length || ['fixed', 'absolute'].includes(siblingStyle.position)) continue
      available -= next.getBoundingClientRect().height + pixels(siblingStyle.marginTop)
        + pixels(siblingStyle.marginBottom) + pixels(style.rowGap)
    }
  }
  return available
}

export function useTableFill(root: Ref<HTMLElement | null>, id: MaybeRefOrGetter<string | null>) {
  const desktop = useDesktopFill()
  const enoughSpace = ref(true)
  const mode = computed(() => {
    if (!desktop.value) return 'document'
    return toValue(id) && enoughSpace.value ? 'pane' : 'main'
  })

  watch([root, desktop, () => toValue(id)], ([page, enabled, scopeId], _, onCleanup) => {
    enoughSpace.value = true
    const main = page?.parentElement
    if (!page || !main?.matches('.app-main') || !enabled || !scopeId) return
    let frame = 0
    let observed = new Set<Element>()
    const resize = new ResizeObserver(schedule)
    function schedule() {
      if (!frame) frame = requestAnimationFrame(measure)
    }
    function measure() {
      frame = 0
      if (!page || !main) return
      const body = page.querySelector<HTMLElement>(`[data-scroll-id="${scopeId}"]`)
      if (!body) return
      const nodes = new Set<Element>([main, page, body])
      // 只跟踪 body 祖先链及其固定区域，不逐行订阅。
      for (let child: Element = body; child !== main && child.parentElement; child = child.parentElement) {
        for (const sibling of child.parentElement.children) nodes.add(sibling)
      }
      const header = body.querySelector('thead')
      const firstRow = body.querySelector('tbody tr')
      if (header) nodes.add(header)
      if (firstRow) nodes.add(firstRow)
      for (const element of observed) if (!nodes.has(element)) resize.unobserve(element)
      for (const element of nodes) if (!observed.has(element)) resize.observe(element)
      observed = nodes

      const available = availableDataHeight(main, body)
      const style = getComputedStyle(body)
      const standardRow = pixels(style.getPropertyValue('--row-h'))
      if (standardRow > 0 && main.clientHeight > 0) {
        const rowHeight = Math.max(firstRow?.getBoundingClientRect().height || 0, standardRow)
        const minimum = (header?.getBoundingClientRect().height || standardRow) + 3 * rowHeight
        const reserve = enoughSpace.value ? 0 : pixels(style.getPropertyValue('--space-4'))
        enoughSpace.value = available >= minimum + reserve
      }
    }
    const changes = new MutationObserver(schedule)
    changes.observe(page, { childList: true, subtree: true })
    measure()
    onCleanup(() => {
      changes.disconnect()
      resize.disconnect()
      if (frame) cancelAnimationFrame(frame)
    })
  }, { flush: 'post', immediate: true })

  return { desktop, mode }
}
