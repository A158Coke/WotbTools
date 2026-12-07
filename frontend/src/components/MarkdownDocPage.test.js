// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import MarkdownDocPage from './MarkdownDocPage.vue'

const SOURCE = `# 项目历史

## 2026-06-23 — 开始

正文一

## 2026-06-24 — 继续

正文二 <script>alert(1)</script>
`

describe('MarkdownDocPage（审计 PG-14：长文档目录）', () => {
  it('二级标题生成目录，标题带锚点，链接指向锚点', () => {
    const wrapper = mount(MarkdownDocPage, { props: { source: SOURCE }, global: { mocks: { $t: key => key } } })
    expect(wrapper.get('[data-testid="doc-toc"]').classes()).toContain('ui-card')
    const links = wrapper.findAll('[data-testid="doc-toc"] a')
    expect(links.map(a => a.text())).toEqual(['2026-06-23 — 开始', '2026-06-24 — 继续'])
    expect(links.map(a => a.attributes('href'))).toEqual(['#section-1', '#section-2'])
    expect(wrapper.find('h2#section-1').exists()).toBe(true)
    expect(wrapper.find('h2#section-2').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="doc-toc-compact"] a')).toHaveLength(2)
  })

  it('sectionHero 用文档 H1 生成分区主视觉，并从正文删除重复标题；折叠目录位于主视觉下方、正文之前', () => {
    const wrapper = mount(MarkdownDocPage, { props: { source: SOURCE, sectionHero: true }, global: { mocks: { $t: key => key } } })
    expect(wrapper.get('.showcase-hero h1').text()).toBe('项目历史')
    expect(wrapper.find('.doc-body h1').exists()).toBe(false)
    const hero = wrapper.get('.doc-hero').element
    const compactToc = wrapper.get('[data-testid="doc-toc-compact"]').element
    const main = wrapper.get('.doc-main').element
    expect(Boolean(hero.compareDocumentPosition(compactToc) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
    expect(Boolean(compactToc.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
  })

  it('不渲染原始 HTML（markdown html:false + DOMPurify）', () => {
    const wrapper = mount(MarkdownDocPage, { props: { source: SOURCE }, global: { mocks: { $t: key => key } } })
    expect(wrapper.find('script').exists()).toBe(false)
  })

  it('只有一个章节时不显示目录', () => {
    const wrapper = mount(MarkdownDocPage, { props: { source: '# T\n\n## Only\n\ntext' }, global: { mocks: { $t: key => key } } })
    expect(wrapper.find('[data-testid="doc-toc"]').exists()).toBe(false)
  })

  it('代码块带复制按钮', () => {
    const source = '# T\n\n## 一\n\n```\nnpm test\n```\n\n## 二\n\n正文'
    const wrapper = mount(MarkdownDocPage, { props: { source }, global: { mocks: { $t: key => key } } })
    expect(wrapper.find('pre .doc-copy').text()).toBe('doc.copy')
  })

  it('回顶钮是 .doc-page 直接子元素（sticky，流位在 app footer 之前）', async () => {
    const originalScrollY = Object.getOwnPropertyDescriptor(window, 'scrollY')
    Object.defineProperty(window, 'scrollY', { value: 2000, configurable: true })
    try {
      const wrapper = mount(MarkdownDocPage, { props: { source: SOURCE }, global: { mocks: { $t: key => key } } })
      window.dispatchEvent(new Event('scroll'))
      await nextTick()
      expect(wrapper.find('[data-testid="doc-back-to-top"]').exists()).toBe(true)
      expect(wrapper.find('.doc-page > .doc-top').exists()).toBe(true)
    } finally {
      if (originalScrollY) Object.defineProperty(window, 'scrollY', originalScrollY)
      else Reflect.deleteProperty(window, 'scrollY')
    }
  })

  it('窄屏挂载后再切换到固定外壳：.app-main 的滚动仍然显示回顶钮', async () => {
    document.body.innerHTML = '<div id="app"><main class="app-main"></main></div>'
    const main = document.querySelector('#app > .app-main')
    Object.defineProperty(main, 'clientHeight', { configurable: true, value: 400 })
    Object.defineProperty(main, 'scrollTop', { configurable: true, writable: true, value: 0 })
    try {
      // 挂载时还是窄屏（没有 desktop-shell 类）。
      const wrapper = mount(MarkdownDocPage, { props: { source: SOURCE }, global: { mocks: { $t: key => key } } })
      // 窗口放大后 AppShell 切换外壳，滚动容器变成 .app-main。
      document.documentElement.classList.add('desktop-shell')
      main.scrollTop = 1200
      main.dispatchEvent(new Event('scroll'))
      await nextTick()
      expect(wrapper.find('[data-testid="doc-back-to-top"]').exists()).toBe(true)
      wrapper.unmount()
    } finally {
      document.documentElement.classList.remove('desktop-shell')
      document.body.innerHTML = ''
    }
  })
})
