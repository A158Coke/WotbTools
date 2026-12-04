import { createRouter, createWebHistory } from 'vue-router'
import { isAndroidRuntime } from '../platform/runtime.js'
import AppShell from './AppShell.vue'
import ViewHost from './ViewHost.vue'
import { canonicalView, LEGACY_VIEW_ALIASES, primarySection } from './navigation.js'
import { getScrollRoot } from '../shared/scrollRoot.js'
import { createScrollCoordinator } from './scrollCoordinator.js'

function samePage(to, from) {
  return to.path === from.path && (to.query.view === from.query.view
    || (primarySection(to.query.view) === 'replay' && primarySection(from.query.view) === 'replay'))
}

export function createAppRouter(history = createWebHistory(), restoreDeps = {}) {
  const coordinator = createScrollCoordinator(restoreDeps)
  // RouterHistory 是导航写入的权威入口；只有已确认的 push/replace 会走到这里。
  let position = history.state?.position ?? 0
  let targetPosition = position
  let write = null
  const trackedHistory = Object.create(history)
  trackedHistory.push = (...args) => {
    history.push(...args)
    targetPosition = history.state?.position ?? position + 1
    write = 'push'
  }
  trackedHistory.replace = (...args) => {
    history.replace(...args)
    targetPosition = history.state?.position ?? targetPosition
    write = 'replace'
  }
  trackedHistory.listen = callback => history.listen((to, from, info) => {
    targetPosition = history.state?.position ?? position + info.delta
    callback(to, from, info)
  })
  const router = createRouter({
    history: trackedHistory,
    scrollBehavior(to, from, savedPosition) {
      if (to.matched && router.currentRoute.value !== to) return false
      const saved = coordinator.takeDestination()
      if (saved) { coordinator.restore(saved); return false }
      if (to.hash && (!samePage(to, from) || to.hash !== from.hash)) { coordinator.move(0, to.hash); return false }
      if (!getScrollRoot()) return savedPosition || (samePage(to, from) ? false : { top: 0 })
      if (savedPosition || !samePage(to, from)) coordinator.move(savedPosition?.top ?? 0)
      return false
    },
    routes: [
      {
        path: '/',
        alias: '/index.html',
        component: AppShell,
        children: [{ path: '', name: 'view-host', component: ViewHost }],
      },
      {
        path: '/download',
        component: AppShell,
        children: [{ path: '', name: 'downloads', component: ViewHost }],
      },
      {
        path: '/download/windows',
        component: AppShell,
        children: [{ path: '', name: 'windows-download', component: ViewHost }],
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
    coordinator.leave()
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

  router.afterEach((to, from, failure) => {
    if (failure) {
      targetPosition = position
      coordinator.failed()
      return
    }
    position = history.state?.position ?? targetPosition
    coordinator.arrive(position, to.fullPath, write ?? 'pop', samePage(to, from))
    write = null
  })
  router.scrollCoordinator = coordinator

  return router
}

export default createAppRouter()
