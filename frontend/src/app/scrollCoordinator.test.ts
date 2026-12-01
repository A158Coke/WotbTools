// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createScrollCoordinator } from './scrollCoordinator.js'
import type { ScrollScope } from '../shared/pageScroll.js'

afterEach(() => {
  document.body.replaceChildren()
  document.documentElement.classList.remove('desktop-shell')
  vi.restoreAllMocks()
})

function setup() {
  document.documentElement.classList.add('desktop-shell')
  document.body.innerHTML = '<div id="app"><main class="app-main"><section data-scroll-mode="pane"><div id="list"></div><div id="audit"></div></section></main></div>'
  const frames = new Map<number, () => void>()
  let seq = 0, time = 0
  const coordinator = createScrollCoordinator({
    now: () => time,
    requestFrame: cb => { frames.set(++seq, cb); return seq },
    cancelFrame: key => { frames.delete(key) },
  })
  function tick(ms = 16) {
    time += ms
    const cbs = [...frames.values()]
    frames.clear()
    cbs.forEach(cb => cb())
  }
  function list(id: string) {
    const root = document.getElementById(id)!
    Object.defineProperty(root, 'clientHeight', { value: 700 })
    let version = 0, visible = true, key: string | null = 'three'
    const scope: ScrollScope = {
      id, protected: true, element: () => root, active: () => visible,
      rendered: () => key === null ? null : { version, key, context: { page: key === 'three' ? 3 : 1 } },
    }
    const unregister = coordinator.api.register(scope)
    return { root, scope, unregister, show(value: boolean) { visible = value }, data(value: string | null) { key = value; version++ } }
  }
  coordinator.arrive(1, '/list', 'push', false)
  return { coordinator, list, tick, frames }
}

it('waits for the matching committed data, restores both axes and drops the task', () => {
  const { coordinator: c, list, tick, frames } = setup()
  const pane = list('list')
  pane.root.scrollTo({ top: 345, left: 90 })
  c.leave()
  pane.unregister()
  c.arrive(2, '/detail', 'push', false)
  c.leave()
  c.arrive(1, '/list', 'pop', false)
  expect(c.api.context('list')).toEqual({ page: 3 })
  c.restore(c.takeDestination()!)
  tick(1200)
  const back = list('list')
  back.data('one')
  back.root.scrollTo({ top: 0, left: 0 })
  tick(1800)
  expect(back.root.scrollTop).toBe(0)
  back.data('three')
  tick()
  expect([back.root.scrollTop, back.root.scrollLeft]).toEqual([345, 90])
  expect(frames.size).toBe(0)
})

it('keeps both offsets on a refresh even when the loading indicator temporarily collapses the table', () => {
  const { coordinator: c, list, tick } = setup()
  const pane = list('list')
  pane.root.scrollTo({ top: 222, left: 81 })
  c.api.begin(pane.scope, 'three')
  pane.root.scrollTo({ top: 0, left: 0 })
  tick()
  expect(pane.root.scrollTop).toBe(0)
  pane.data('three')
  tick()
  expect([pane.root.scrollTop, pane.root.scrollLeft]).toEqual([222, 81])
})

it('migrates a stable row in both directions using its offset rather than copying pixels', async () => {
  const { coordinator: c, list } = setup()
  const pane = list('list')
  const row = document.createElement('div')
  row.dataset.scrollAnchor = 'vehicle-42'
  pane.root.append(row)
  const doc = (document.scrollingElement ?? document.documentElement) as HTMLElement
  Object.defineProperty(doc, 'clientHeight', { value: 700, configurable: true })
  const desktop = () => document.documentElement.classList.contains('desktop-shell')
  vi.spyOn(document, 'elementFromPoint').mockReturnValue(row)
  vi.spyOn(pane.root, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 120, 600, 500))
  vi.spyOn(row, 'getBoundingClientRect').mockImplementation(() =>
    new DOMRect(0, desktop() ? 120 + 800 - pane.root.scrollTop : 1400 - doc.scrollTop, 600, 40))
  pane.root.scrollTop = 760
  const stop = c.mount()
  try {
    await new Promise(requestAnimationFrame)
    document.documentElement.classList.remove('desktop-shell')
    window.dispatchEvent(new Event('resize'))
    await new Promise(requestAnimationFrame)
    expect(doc.scrollTop).toBe(1360)
    doc.scrollTop = 1350
    doc.dispatchEvent(new Event('scroll'))
    await new Promise(requestAnimationFrame)
    document.documentElement.classList.add('desktop-shell')
    window.dispatchEvent(new Event('resize'))
    await new Promise(requestAnimationFrame)
    expect(pane.root.scrollTop).toBe(750)
  } finally { stop(); Reflect.deleteProperty(doc, 'clientHeight') }
})

it('restores anchorless reading progress after Back remounts an asynchronous ordinary page in document mode', () => {
  const { coordinator: c, tick, frames } = setup()
  const main = document.querySelector('main')!
  Object.defineProperties(main, { clientHeight: { value: 600 }, scrollHeight: { value: 2600 } })
  main.scrollTop = 750
  c.leave()
  main.replaceChildren()
  c.arrive(2, '/detail', 'push', false)
  c.leave()
  c.arrive(1, '/list', 'pop', false)
  document.documentElement.classList.remove('desktop-shell')
  const doc = (document.scrollingElement ?? document.documentElement) as HTMLElement
  let height = 700
  Object.defineProperties(doc, {
    clientHeight: { configurable: true, value: 700 },
    scrollHeight: { configurable: true, get: () => height },
  })
  try {
    doc.scrollTop = 0
    c.restore(c.takeDestination()!)
    tick(500)
    const profile = document.createElement('section')
    profile.setAttribute('aria-busy', 'true')
    main.append(profile)
    height = 800
    tick(800)
    expect(doc.scrollTop).toBe(0)
    expect(frames.size).toBe(1)
    height = 4700
    profile.setAttribute('aria-busy', 'false')
    tick()
    expect(doc.scrollTop).toBe(1500)
    expect(frames.size).toBe(0)
  } finally {
    Reflect.deleteProperty(doc, 'clientHeight')
    Reflect.deleteProperty(doc, 'scrollHeight')
  }
})

it.each([true, false])('restores an independently scrollable table after Back with surviving anchor = %s', survives => {
  const { coordinator: c, list } = setup()
  const old = list('list')
  const makeRow = () => {
    const row = document.createElement('div')
    row.dataset.scrollAnchor = 'captain-42'
    return row
  }
  const first = makeRow()
  old.root.append(first)
  vi.spyOn(document, 'elementFromPoint').mockReturnValue(first)
  vi.spyOn(first, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 30, 400, 40))
  Object.defineProperty(old.root, 'scrollHeight', { value: 1700 })
  old.root.scrollTo({ top: 350, left: 91 })
  c.leave()
  old.unregister()
  old.root.replaceWith(Object.assign(document.createElement('div'), { id: 'list' }))
  c.arrive(2, '/detail', 'push', false)
  c.leave()
  c.arrive(1, '/list', 'pop', false)

  const next = list('list')
  next.root.parentElement!.dataset.scrollMode = 'main'
  const main = document.querySelector('main')!
  Object.defineProperties(main, { clientHeight: { value: 700 }, scrollHeight: { value: 2700 } })
  if (survives) {
    const row = makeRow()
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 900, 400, 40))
    next.root.append(row)
  }
  // 模拟浏览器在窄表横向范围已缩小时的原生夹取。
  let left = 0
  Object.defineProperty(next.root, 'scrollLeft', { get: () => left, set: value => { left = Math.min(survives ? 91 : 45, value) } })
  c.restore(c.takeDestination()!)
  expect(main.scrollTop).toBe(survives ? 870 : 700)
  expect(next.root.scrollLeft).toBe(survives ? 91 : 45)
  expect(main.scrollLeft).toBe(0)
})

it('keeps input after a page commit when the layout returns from the short loading state to pane in the same frame', async () => {
  const { coordinator: c, list } = setup()
  const pane = list('list'), page = pane.root.parentElement!
  Object.defineProperty(document.querySelector('main')!, 'clientHeight', { value: 700 })
  page.dataset.scrollMode = 'main'
  const stop = c.mount()
  try {
    await new Promise(requestAnimationFrame)
    page.dataset.scrollMode = 'pane'
    pane.data('one')
    c.api.commit(pane.scope, true)
    pane.root.scrollTo({ top: 273, left: 91 })
    pane.root.dispatchEvent(new Event('scroll'))
    await new Promise(requestAnimationFrame)
    expect([pane.root.scrollTop, pane.root.scrollLeft]).toEqual([273, 91])
  } finally { stop() }
})

it.each(['identity', 'wheel', 'pointerdown', 'unmount', 'navigate'])('stops delayed restoration on %s', action => {
  const { coordinator: c, list, tick, frames } = setup()
  const pane = list('list')
  pane.root.scrollTop = 400
  c.leave()
  c.arrive(2, '/detail', 'push', false)
  c.arrive(1, '/list', 'pop', false)
  pane.root.scrollTop = 0
  pane.data(null)
  c.restore(c.takeDestination()!)
  if (action === 'identity') {
    c.api.identityChanged()
    expect(c.api.context('list')).toBeUndefined()
  } else if (action === 'unmount') pane.unregister()
  else if (action === 'navigate') c.leave()
  else pane.root.dispatchEvent(new Event(action, { bubbles: true }))
  pane.data('three')
  tick(1000)
  expect(frames.size).toBe(0)
  expect(pane.root.scrollTop).toBe(0)
})

it('separates duplicate URLs, retains entries on failed navigation and discards an abandoned forward branch', () => {
  const { coordinator: c, list } = setup()
  const pane = list('list')
  pane.root.scrollTop = 150
  c.leave()
  c.arrive(2, '/detail', 'push', false)
  c.leave()
  c.arrive(3, '/list', 'push', false)
  pane.root.scrollTop = 350
  c.leave()
  c.failed()
  c.leave()
  c.arrive(1, '/list', 'pop', false)
  expect(c.takeDestination()?.top).toBe(150)
  c.arrive(3, '/list', 'pop', false)
  expect(c.takeDestination()?.top).toBe(350)
  c.arrive(1, '/list', 'pop', false)
  c.arrive(2, '/elsewhere', 'push', false)
  c.arrive(3, '/list', 'pop', false)
  expect(c.takeDestination()).toBeUndefined()
})

it('keeps a hidden board from overwriting the active board and clamps a shorter dataset', () => {
  const { coordinator: c, list, frames } = setup()
  const single = list('list'), audit = list('audit')
  single.show(false)
  audit.root.scrollTop = 600
  c.leave()
  c.arrive(2, '/detail', 'push', false)
  c.arrive(1, '/list', 'pop', false)
  const saved = c.takeDestination()!
  expect(saved.id).toBe('audit')
  expect(saved.top).toBe(600)
  expect(c.api.context('list')).toBeUndefined()
  vi.spyOn(audit.root, 'scrollTo').mockImplementation(((options: ScrollToOptions) => {
    audit.root.scrollTop = Math.min(options.top ?? 0, 28)
  }) as typeof audit.root.scrollTo)
  c.restore(saved)
  expect(audit.root.scrollTop).toBe(28)
  expect(frames.size).toBe(0)
})
