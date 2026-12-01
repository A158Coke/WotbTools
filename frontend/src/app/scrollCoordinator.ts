import type { PageScroll, ScrollContext, ScrollMode, ScrollScope } from '../shared/pageScroll.js'
import { getScrollRoot } from '../shared/scrollRoot.js'
import { restoreScroll, type RestoreScrollDeps } from './scrollRestore.js'

type Anchor = { id: string; offset: number; nearby?: { id: string; offset: number }[] }
interface Snapshot {
  id: string
  mode: ScrollMode
  key: string
  context: ScrollContext
  protected: boolean
  top: number
  progress: number
  left: number
  anchor?: Anchor
}
type Entry = { path: string; scopes: Map<string, Snapshot>; selected: string }
type Owner = { root: HTMLElement; mode: ScrollMode }

function defaultOwner(): Owner {
  const main = getScrollRoot()
  return main ? { root: main, mode: 'main' }
    : { root: (document.scrollingElement ?? document.documentElement) as HTMLElement, mode: 'document' }
}
function owner(scope?: ScrollScope): Owner | null {
  const fallback = defaultOwner()
  if (!scope) return fallback
  const pane = scope.element()
  if (!pane?.isConnected || !scope.active()) return null
  if (pane.closest('[data-scroll-mode]')?.getAttribute('data-scroll-mode') === 'pane' && fallback.mode === 'main') {
    return { root: pane, mode: 'pane' }
  }
  return fallback
}
function portTop({ root, mode }: Owner) { return mode === 'document' ? 0 : root.getBoundingClientRect().top }

// 文档的段落不在标题 DOM 内；按排版顺序二分找到阅读段落之前的最近标题。
const documentHeadings = new WeakMap<Element, HTMLElement[]>()
function precedingHeading(element: Element, y: number) {
  const article = element.closest('.doc-body')
  if (!article) return
  let headings = documentHeadings.get(article)
  if (!headings?.length || !article.contains(headings[0])) {
    headings = Array.from(article.querySelectorAll<HTMLElement>('h2[data-scroll-anchor]'))
    documentHeadings.set(article, headings)
  }
  let low = 0, high = headings.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (headings[mid].getBoundingClientRect().top <= y) low = mid + 1
    else high = mid
  }
  return headings[Math.max(0, low - 1)]
}

function anchorAt(port: Owner, within: HTMLElement): Anchor | undefined {
  const rect = port.root.getBoundingClientRect()
  const top = portTop(port)
  const width = port.mode === 'document' ? window.innerWidth : rect.width
  const height = port.mode === 'document' ? window.innerHeight : rect.height
  const x = (port.mode === 'document' ? 0 : rect.left) + width * 0.5
  for (const inset of [4, 32, 64, height * 0.3, height * 0.5]) {
    const hit = document.elementFromPoint?.(x, top + inset)
    if (!hit) continue
    const node = hit.closest<HTMLElement>('[data-scroll-anchor]') ?? precedingHeading(hit, top + inset)
    if (node?.dataset.scrollAnchor && within.contains(node)) {
      const nearby = []
      for (const sibling of [node.nextElementSibling, node.previousElementSibling]) {
        const id = sibling?.getAttribute('data-scroll-anchor')
        if (id) nearby.push({ id, offset: sibling!.getBoundingClientRect().top - top })
      }
      return { id: node.dataset.scrollAnchor, offset: node.getBoundingClientRect().top - top, nearby }
    }
  }
  return undefined
}

export function createScrollCoordinator(deps: RestoreScrollDeps = {}) {
  const entries = new Map<number, Entry>()
  const scopes = new Set<ScrollScope>()
  const beforeLoad = new WeakMap<ScrollScope, { snapshot: Snapshot; version: number }>()
  let position = 0
  let entry: Entry = { path: '', scopes: new Map(), selected: 'main' }
  let restoredEntry = false
  let destination: Snapshot | undefined
  let initialScope: string | undefined
  let navigating = false
  let restoring: Snapshot | undefined
  let task: ReturnType<typeof restoreScroll> | undefined
  let recent: Snapshot | undefined
  let mounted = false
  let captureFrame = 0
  let scrollTarget: EventTarget | null = null
  let securityGeneration = 0

  const cancel = () => { task?.cancel(); task = undefined; restoring = undefined }
  const active = () => [...scopes].find(scope => scope.active() && scope.element()?.isConnected)
  function sample(scope?: ScrollScope): Snapshot | undefined {
    const port = owner(scope)
    const data = scope?.rendered()
    if (!port || (scope && (!data || !port.root.clientHeight))) return
    const id = scope?.id ?? 'main'
    const anchor = anchorAt(port, scope?.element() ?? port.root)
    const range = port.root.scrollHeight - port.root.clientHeight
    return {
      id, mode: port.mode, top: port.root.scrollTop, left: (scope?.element() ?? port.root).scrollLeft,
      progress: range > 0 ? Math.max(0, Math.min(1, port.root.scrollTop / range)) : 0,
      key: data?.key ?? '', context: data?.context ?? {}, protected: scope?.protected ?? false,
      anchor: anchor ?? (recent?.id === id && recent.mode === port.mode && recent.key === (data?.key ?? '') ? recent.anchor : undefined),
    }
  }
  function save(snapshot?: Snapshot) {
    if (!snapshot) return
    entry.selected = snapshot.id
    entry.scopes.set(snapshot.id, snapshot)
  }
  function restore(snapshot: Snapshot, afterVersion?: number) {
    cancel()
    restoring = snapshot
    task = restoreScroll(() => {
      const scope = active()
      if (snapshot.id !== (scope?.id ?? 'main')) return null
      const port = owner(scope)
      if (!port || (scope && !port.root.clientHeight)) return null
      const data = scope?.rendered()
      if (scope && (!data || data.key !== snapshot.key || (afterVersion !== undefined && data.version <= afterVersion))) return null
      const body = scope?.element() ?? port.root
      // document/main 可以承担纵滚，而表格继续独立横滚；由当前横向容器负责原生夹取。
      if (body !== port.root) body.scrollLeft = snapshot.left
      const target = { root: port.root, left: body === port.root ? snapshot.left : 0 }
      if (port.mode === snapshot.mode) return { ...target, top: snapshot.top, complete: !!scope }
      if (snapshot.anchor) {
        for (const anchor of [snapshot.anchor, ...(snapshot.anchor.nearby ?? [])]) {
          const node = body.querySelector<HTMLElement>('[data-scroll-anchor="' + CSS.escape(anchor.id) + '"]')
          if (node) return { ...target, top: port.root.scrollTop + node.getBoundingClientRect().top - portTop(port) - anchor.offset, complete: true }
        }
      }
      // 不同容器的像素不可直接搬运。无锚点或记录已删除时，用新滚动范围还原阅读进度。
      const range = Math.max(0, port.root.scrollHeight - port.root.clientHeight)
      if (!scope && snapshot.top > 0) {
        const page = document.querySelector('#app > .app-main > :first-child')
        if (!range || !page || page.getAttribute('aria-busy') === 'true') return null
      }
      return { ...target, top: snapshot.progress * range, complete: true }
    }, deps, applied => {
      restoring = undefined
      // 在用户刚 Back 就调整窗口时，下一次 scroll 事件可能已在新断点内。
      if (applied) {
        const sampleAfterRestore = sample(active())
        if (sampleAfterRestore) recent = sampleAfterRestore
      }
    })
  }
  function observePosition() {
    const target = scrollTarget
    scrollTarget = null
    if (navigating || task?.pending) return
    const scope = active()
    const port = owner(scope)
    if (!port) return
    // 断点变更与输入可处于同一帧。新的滚动区已移动时，优先采用其实际位置。
    const moved = (port.root.scrollTop || port.root.scrollLeft)
      && (target === port.root || (target === document && port.mode === 'document'))
    if (recent && !moved && recent.mode !== port.mode && recent.id === (scope?.id ?? 'main')
        && recent.key === (scope?.rendered()?.key ?? '')) restore(recent)
    const snapshot = sample(scope)
    if (snapshot) recent = snapshot
  }
  function onScroll(event: Event) { scrollTarget = event.target; schedule() }
  function schedule() {
    if (!captureFrame) captureFrame = requestAnimationFrame(() => { captureFrame = 0; observePosition() })
  }

  const api: PageScroll = {
    epoch: () => securityGeneration,
    selected: () => initialScope,
    register(scope) {
      scopes.add(scope)
      return () => { scopes.delete(scope); if (restoring?.id === scope.id) cancel() }
    },
    context(id) { return restoredEntry ? entry.scopes.get(id)?.context : undefined },
    activate(scope) {
      if (navigating || !scope.active()) return
      const saved = entry.scopes.get(scope.id)
      if (saved && entry.selected !== scope.id && !destination) restore(saved)
      entry.selected = scope.id
    },
    deactivate(scope) {
      // v-show 和 KeepAlive 可能已把旧 DOM 隐藏/移出；只使用最近可见的采样。
      if (recent?.id === scope.id && !navigating && entry.selected === scope.id) save(recent)
      if (restoring?.id === scope.id) cancel()
    },
    commit(scope, changed) {
      if (!changed || navigating || !scope.active() || (restoring?.id === scope.id && restoring.key === scope.rendered()?.key)) return
      const port = owner(scope)
      if (!port) return
      cancel()
      const body = scope.element()
      if (port.mode === 'pane' || !body) port.root.scrollTo({ top: 0, left: 0 })
      else {
        // 标题仍在视野内时保留它；阅读后续行时只退回数据区的起点。
        const offset = parseFloat(getComputedStyle(body).scrollMarginTop) || 0
        const delta = Math.min(0, body.getBoundingClientRect().top - portTop(port) - offset)
        if (delta < 0) port.root.scrollTo({ top: Math.max(0, port.root.scrollTop + delta) })
        body.scrollLeft = 0
      }
      recent = sample(scope)
    },
    begin(scope, key) {
      const data = scope.rendered()
      if (restoring?.id === scope.id) {
        if (restoring.key === key) return true
        cancel()
      }
      if (destination?.id === scope.id && destination.key === key) return true
      if (destination || !data || !scope.active()) return false
      const snapshot = sample(scope)
      if (!snapshot) return false
      beforeLoad.set(scope, { snapshot, version: data.version })
      // 加载提示可能暂时替换长表。相同查询刷新时等新结果提交后再恢复，避免被浏览器永久夹到零。
      if (data.key === key && (snapshot.top || snapshot.left)) restore(snapshot, data.version)
      return false
    },
    identityChanged() {
      securityGeneration++
      for (const item of entries.values()) {
        for (const [id, snapshot] of item.scopes) if (snapshot.protected) item.scopes.delete(id)
      }
      if (destination?.protected) destination = undefined
      if (initialScope && !entry.scopes.has(initialScope)) initialScope = undefined
      if (recent?.protected) recent = undefined
      if (active()?.protected || restoring?.protected) cancel()
    },
  }

  return {
    api,
    takeDestination() { const snapshot = destination; destination = undefined; return snapshot },
    mount() {
      if (mounted) return () => {}
      mounted = true
      const observer = new MutationObserver(schedule)
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
      const app = document.getElementById('app')
      if (app) observer.observe(app, { subtree: true, attributes: true, attributeFilter: ['data-scroll-mode'] })
      document.addEventListener('scroll', onScroll, { capture: true, passive: true })
      window.addEventListener('resize', schedule, { passive: true })
      schedule()
      return () => {
        mounted = false
        cancel()
        observer.disconnect()
        document.removeEventListener('scroll', onScroll, true)
        window.removeEventListener('resize', schedule)
        if (captureFrame) cancelAnimationFrame(captureFrame)
      }
    },
    leave() {
      cancel()
      if (!navigating) {
        const scope = active()
        const current = sample(scope)
        const previous = scope && beforeLoad.get(scope)
        const lostContent = previous && previous.version === scope?.rendered()?.version
          && (!current || (!current.top && !current.left && !current.anchor && (previous.snapshot.top || previous.snapshot.left)))
        save(lostContent ? previous.snapshot : current ?? (recent?.id === scope?.id ? recent : undefined))
      }
      navigating = true
    },
    failed() { navigating = false },
    arrive(next: number, path: string, kind: 'pop' | 'replace' | 'push', samePage: boolean) {
      if (kind === 'push') for (const key of entries.keys()) if (key >= next) entries.delete(key)
      const cached = entries.get(next)
      restoredEntry = kind === 'pop' && cached?.path === path
      const sameEntry = kind === 'replace' && next === position && samePage
      entry = (restoredEntry || sameEntry) && cached ? cached : { path, scopes: new Map(), selected: 'main' }
      destination = restoredEntry ? entry.scopes.get(entry.selected) : undefined
      initialScope = destination?.id
      entry.path = path
      position = next
      entries.delete(next)
      entries.set(next, entry)
      if (entries.size > 50) entries.delete(entries.keys().next().value!)
      if (!sameEntry) recent = undefined
      navigating = false
    },
    restore,
    move(top: number, hash?: string) {
      cancel()
      task = restoreScroll(() => {
        const port = owner(active()) ?? defaultOwner()
        if (!hash) return { root: port.root, top }
        const target = document.getElementById(hash.slice(1))
        if (!target || !port.root.contains(target)) return null
        const inset = parseFloat(getComputedStyle(target).scrollMarginTop) || 0
        return { root: port.root, top: port.root.scrollTop + target.getBoundingClientRect().top - portTop(port) - inset, complete: true }
      }, deps)
    },
  }
}
