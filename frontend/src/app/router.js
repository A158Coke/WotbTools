import { createRouter, createWebHistory } from 'vue-router'
import { isAndroidRuntime } from '../platform/runtime.js'
import AppShell from './AppShell.vue'
import ViewHost from './ViewHost.vue'
import { canonicalView, LEGACY_VIEW_ALIASES, primarySection } from './navigation.js'
import { getScrollRoot } from '../shared/scrollRoot.js'
import { restoreScroll } from './scrollRestore.js'

export function createAppRouter(history = createWebHistory(), restoreDeps = {}) {
  // 桌面外壳下 window 不滚动，Vue Router 的 savedPosition 只会是 window 的 0。
  // 这里按 history entry（history.state.position）记录 .app-main 的 scrollTop，
  // 前进/后退时优先恢复该条目自己的位置。
  const scrollMemory = new Map()
  let activeEntryKey = null
  let restoreHandle = null
  const statePosition = () => history.state?.value?.position ?? history.state?.position
  const entryKey = route => {
    const position = statePosition()
    if (position != null) return `position:${position}`
    return route?.fullPath ?? history.location
  }
  function rememberScroll() {
    const root = getScrollRoot()
    if (!root) return
    const key = activeEntryKey ?? entryKey()
    scrollMemory.set(key, root.scrollTop)
    if (scrollMemory.size > 50) scrollMemory.delete(scrollMemory.keys().next().value)
  }

  function scrollRootTo(root, top) {
    restoreHandle?.cancel()
    restoreHandle = restoreScroll(root, top, restoreDeps)
  }

  const router = createRouter({
    history,
    scrollBehavior(to, from, savedPosition) {
      const samePage = to.path === from.path
        && (to.query.view === from.query.view
          || (primarySection(to.query.view) === 'replay' && primarySection(from.query.view) === 'replay'))
      // 桌面端固定外壳：window 不滚动，滚动容器是 .app-main
      const scrollRoot = getScrollRoot()
      if (scrollRoot) {
        const remembered = scrollMemory.get(entryKey(to))
        if (savedPosition) scrollRootTo(scrollRoot, remembered ?? savedPosition.top ?? 0)
        else if (!samePage) scrollRootTo(scrollRoot, 0)
        return false
      }
      if (savedPosition) return savedPosition
      return samePage ? false : { top: 0 }
    },
    routes: [
      {
        path: '/',
        alias: '/index.html',
        component: AppShell,
        children: [{ path: '', name: 'view-host', component: ViewHost }],
      },
      {
        path: '/download/android/:pathMatch(.*)*',
        component: AppShell,
        children: [{ path: '', name: 'android-download', component: ViewHost }],
      },
      {
        path: '/sponsor',
        component: AppShell,
        children: [{ path: '', name: 'sponsor', component: ViewHost }],
      },
    ],
  })

  router.beforeEach((to) => {
    restoreHandle?.cancel()
    restoreHandle = null
    rememberScroll()
    const view = to.query.view
    if (isAndroidRuntime() && view === 'home') {
      const query = { ...to.query }
      delete query.view
      return { path: to.path, query, hash: to.hash, replace: true }
    }

    const canonical = canonicalView(view)
    if (canonical !== view && LEGACY_VIEW_ALIASES[view]) {
      return { path: to.path, query: { ...to.query, view: canonical }, hash: to.hash, replace: true }
    }
  })

  router.afterEach(() => {
    activeEntryKey = entryKey()
  })

  return router
}

export default createAppRouter()
