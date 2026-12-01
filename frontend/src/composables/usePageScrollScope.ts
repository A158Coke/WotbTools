import { inject, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, watch } from 'vue'
import { datasetKey, PAGE_SCROLL_KEY, type ScrollContext, type ScrollScope } from '../shared/pageScroll.js'

/** 每个请求携带启动时的查询。仅业务 owner 接受其结果时一并提交滚动上下文。 */
export function usePageScrollScope<T extends ScrollContext>(
  id: string, options: { active?: () => boolean; protected?: boolean; accept?: (value: T) => boolean } = {},
) {
  const coordinator = inject(PAGE_SCROLL_KEY, null)
  let live = false
  let version = 0
  let committed: { key: string; context: T; epoch: number; version: number } | null = null
  const epoch = () => options.protected ? coordinator?.epoch() ?? 0 : 0
  const scope: ScrollScope = {
    id, protected: !!options.protected,
    active: () => live && (options.active?.() ?? true),
    element: () => document.querySelector<HTMLElement>('[data-scroll-id="' + id + '"]'),
    rendered: () => committed?.epoch === epoch() ? committed : null,
  }
  const unregister = coordinator?.register(scope)
  const activate = () => {
    if (live) return
    live = true
    coordinator?.activate(scope)
  }
  const deactivate = () => {
    if (live) coordinator?.deactivate(scope)
    live = false
  }
  onMounted(activate)
  onActivated(activate)
  onDeactivated(deactivate)
  onBeforeUnmount(() => { deactivate(); unregister?.() })
  if (options.active) watch(options.active, active => {
    if (active) void nextTick(() => coordinator?.activate(scope))
    else coordinator?.deactivate(scope)
  }, { flush: 'sync' })

  const saved = coordinator?.context(id) as T | undefined
  return {
    // 仅含本组件上次成功提交的内存对象，按 scope + 路由条目 + 身份隔离。
    initial: saved && (!options.accept || options.accept(saved)) ? saved : undefined,
    request(context: T) {
      const generation = epoch()
      const key = datasetKey(context)
      const restoring = coordinator?.begin(scope, key)
      return {
        current: () => generation === epoch(),
        commit: () => {
          if (generation !== epoch()) return
          const changed = !!committed && committed.key !== key
          committed = { key, context: { ...context }, epoch: generation, version: ++version }
          if (changed && !restoring) void nextTick(() => { if (committed?.key === key) coordinator?.commit(scope, true) })
        },
      }
    },
  }
}
