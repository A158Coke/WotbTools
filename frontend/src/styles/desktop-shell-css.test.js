import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('./app-shell.css', import.meta.url)), 'utf8')

function ruleBody(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\>]/g, '\\$&')
  const m = css.match(new RegExp('(?:^|\\n)\\s*' + escaped + '\\s*\\{([^}]*)\\}'))
  if (!m) throw new Error('selector rule not found: ' + selector)
  return m[1]
}

describe('桌面端固定外壳 CSS 契约', () => {
  it('锁定 #app 高度，整页不滚动', () => {
    const body = ruleBody('html.desktop-shell #app')
    expect(body).toMatch(/height:\s*100dvh/)
    expect(body).toMatch(/overflow:\s*hidden/)
  })

  it('.app-main 是唯一的页面滚动区', () => {
    const body = ruleBody('html.desktop-shell #app > .app-main')
    expect(body).toMatch(/overflow:\s*auto/)
    expect(body).toMatch(/min-height:\s*0/)
  })

  it('带 .page-fill 的页面：主区域不滚，改由内部表格区域滚动', () => {
    const body = ruleBody('html.desktop-shell #app:has(.page-fill) > .app-main')
    expect(body).toMatch(/overflow:\s*hidden/)
    expect(body).toMatch(/flex-direction:\s*column/)
    expect(css).toMatch(/\.page-fill > :is\(\.admin-list-table-wrap, \.tablewrap\)\s*\{[^}]*overflow:\s*auto/)
  })

  it('.page-fill 规则不依赖媒体查询，由 useDesktopFill 控制是否加类', () => {
    const idx = css.indexOf('.page-fill { flex: 1 1 0')
    expect(idx).toBeGreaterThan(-1)
    const before = css.slice(0, idx)
    const opens = (before.match(/\{/g) || []).length
    const closes = (before.match(/\}/g) || []).length
    expect(opens).toBe(closes)
  })
})
