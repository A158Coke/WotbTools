import { createRouter, createWebHistory } from 'vue-router'
import { isAndroidRuntime } from '../platform/runtime.js'
import AppShell from './AppShell.vue'
import ViewHost from './ViewHost.vue'
import { canonicalView, LEGACY_VIEW_ALIASES, primarySection } from './navigation.js'
import { getScrollRoot } from '../shared/scrollRoot.js'

export function createAppRouter(history = createWebHistory()) {
  const router = createRouter({
    history,
    scrollBehavior(to, from, savedPosition) {
      const samePage = to.path === from.path
        && (to.query.view === from.query.view
          || (primarySection(to.query.view) === 'replay' && primarySection(from.query.view) === 'replay'))
      // 桌面端固定外壳：window 不滚动，滚动容器是 .app-main
      const scrollRoot = getScrollRoot()
      if (scrollRoot) {
        if (savedPosition) scrollRoot.scrollTo({ top: savedPosition.top })
        else if (!samePage) scrollRoot.scrollTo({ top: 0 })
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

  return router
}

export default createAppRouter()
