import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const source = ['./TankConfigPanel.vue', './TankModuleSelection.vue', './TankEquipmentGrid.vue']
  .map(path => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')).join('\n')

describe('TankConfigPanel mobile module layout', () => {
  it('手机按类型分组，不再按选项序号拼 2 列矩阵', () => {
    expect(source).toMatch(/class="tp-module-groups"/)
    expect(source).toMatch(/v-for="row in moduleGroups"/)
    expect(source).toMatch(/class="tp-module-group-head"/)
    expect(source).not.toMatch(/tp-module-cell-head/)
  })

  it('模块和装备分别按可用宽度布局', () => {
    expect(source).toContain('@container modules')
    expect(source).toContain('grid-template-rows: subgrid')
    expect(source).toContain('@container equipment')
    expect(source).toContain('repeat(auto-fit, minmax(var(--hit-min-comfortable), 1fr))')
  })

  it('手机模块卡片紧凑但仍保留 44px 触控高度，装备与补给不小于 44px', () => {
    const mobile = source.slice(source.indexOf('@media (width < 768px)'))
    expect(mobile).toMatch(/\.tp-module-tile \{[\s\S]*?min-block-size: var\(--hit-min-comfortable\);/)
    expect(mobile).toMatch(/\.tp-dev-btn \{[^}]*min-inline-size: var\(--hit-min-comfortable\); min-block-size: var\(--hit-min-comfortable\);/)
    expect(mobile).toMatch(/\.tp-dev-btn img \{ inline-size: 32px; block-size: 32px;/)
    expect(mobile).toMatch(/\.tp-icon-tile \{ inline-size: var\(--hit-min-comfortable\); block-size: var\(--hit-min-comfortable\);/)
    expect(mobile).toMatch(/\.tp-icon-tile img \{ inline-size: 32px; block-size: 32px;/)
  })
})
