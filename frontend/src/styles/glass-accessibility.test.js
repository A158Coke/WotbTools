// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'

// Chromium 只测标准属性。用 CSSOM 单独核对旧 WebKit 的前缀声明。
it('三档玻璃的 WebKit 滤镜默认完整，减少透明度时全部关闭', () => {
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(readFileSync(resolve(__dirname, 'app-shell.css'), 'utf8'))
  const reduced = Array.from(sheet.cssRules).find(rule =>
    rule.conditionText === '(prefers-reduced-transparency: reduce)')
  expect(reduced).toBeDefined()
  for (const [rules, expected] of [[sheet.cssRules, 'blur(16px) saturate(1.2)'], [reduced.cssRules, 'none']]) {
    for (const tier of [1, 2, 3]) {
      const element = document.createElement('div')
      element.className = 'surface-glass-' + tier
      const filters = Array.from(rules)
        .filter(rule => rule.selectorText && element.matches(rule.selectorText))
        .map(rule => rule.style.getPropertyValue('-webkit-backdrop-filter'))
        .filter(Boolean)
      expect(filters).toEqual([expected])
    }
  }
})
