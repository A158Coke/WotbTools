// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { defineComponent, KeepAlive, nextTick, ref } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import { createScrollCoordinator } from '../app/scrollCoordinator.js'
import { PAGE_SCROLL_KEY } from '../shared/pageScroll.js'
import { usePageScrollScope } from './usePageScrollScope.js'

afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); document.documentElement.classList.remove('desktop-shell') })

it.each(['v-show', 'KeepAlive'])('restores each active tab after %s hides or detaches its DOM', async strategy => {
  document.documentElement.classList.add('desktop-shell')
  document.body.innerHTML = '<div id="app"><main class="app-main"></main></div>'
  const c = createScrollCoordinator()
  c.arrive(0, '/boards', 'replace', false)
  const selected = ref('first')
  const Board = defineComponent({
    props: { id: { type: String, required: true }, active: Boolean },
    setup(props) {
      usePageScrollScope(props.id, { active: () => props.active }).request({ page: 2 }).commit()
    },
    template: '<div :data-scroll-id="id"></div>',
  })
  const App = defineComponent({
    components: { Board, KeepAlive },
    setup: () => ({ selected }),
    template: strategy === 'v-show'
      ? '<div data-scroll-mode="pane"><Board id="first" :active="selected === \'first\'" v-show="selected === \'first\'"/><Board id="second" :active="selected === \'second\'" v-show="selected === \'second\'"/></div>'
      : '<div data-scroll-mode="pane"><KeepAlive><Board :key="selected" :id="selected" active/></KeepAlive></div>',
  })
  const wrapper = mount(App, { attachTo: document.querySelector('main')!, global: { provide: { [PAGE_SCROLL_KEY]: c.api } } })
  const stop = c.mount()
  const port = (id: string) => document.querySelector<HTMLElement>('[data-scroll-id="' + id + '"]')!
  async function scroll(id: string, top: number) {
    const node = port(id)
    Object.defineProperty(node, 'clientHeight', { value: 360, configurable: true })
    node.scrollTo({ top, left: 45 })
    node.dispatchEvent(new Event('scroll'))
    await new Promise(requestAnimationFrame)
  }
  try {
    const first = port('first')
    await scroll('first', 371)
    selected.value = 'second'
    await nextTick()
    await scroll('second', 124)
    first.scrollTop = 0 // 隐藏/移出视口的旧元素不能覆盖记忆。
    selected.value = 'first'
    await nextTick()
    await nextTick()
    expect([port('first').scrollTop, port('first').scrollLeft]).toEqual([371, 45])
    selected.value = 'second'
    await nextTick()
    await nextTick()
    expect(port('second').scrollTop).toBe(124)
  } finally {
    stop()
    wrapper.unmount()
  }
})
