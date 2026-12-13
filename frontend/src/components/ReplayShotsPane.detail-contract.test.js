import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// 射击分析详情卡吸附契约（happy-dom 不跑真实布局，锁源码）：
// expanded / medium 双栏下详情卡 sticky 在应用顶栏之下并封顶内部滚动，
// 列表滚到很深时详情卡保持在屏幕内；compact 模态详情不受影响。

const css = readFileSync(fileURLToPath(new URL('./replay-shots.css', import.meta.url)), 'utf8')

describe('ReplayShotsPane detail sticky contract', () => {
  const stickyBlock = css.match(/\/\* 双列布局[^*]*\*\/\s*\.shots-split\.is-expanded \.shot-detail[^}]+}/)

  it('双栏布局详情卡使用 sticky 吸附', () => {
    expect(stickyBlock).toBeTruthy()
    expect(stickyBlock[0]).toContain('position: sticky')
    // 同时覆盖 expanded 与 medium（有界双栏）
    expect(css).toContain('.shots-split.is-expanded .shot-detail')
    expect(css).toContain('.shots-split.is-medium.has-detail .shot-detail')
  })

  it('吸附位置跟随应用顶栏并封顶视口高度', () => {
    expect(stickyBlock[0]).toContain('top: calc(var(--header-h)')
    expect(stickyBlock[0]).toContain('max-block-size: calc(var(--scrollport-height, 100dvh)')
    expect(stickyBlock[0]).toContain('overflow-y: auto')
  })

  it('compact 模态详情是带安全区的 fixed 覆盖层，不被 sticky 规则波及', () => {
    const compactBlock = css.match(/\.shot-detail\.is-overlay\s*{[^}]+}/)
    expect(compactBlock).toBeTruthy()
    expect(compactBlock[0]).toContain('position: fixed')
    expect(compactBlock[0]).toContain('inset-block-start: calc(var(--header-h) + env(safe-area-inset-top))')
    expect(compactBlock[0]).toContain('padding-block-end: max(var(--space-4), env(safe-area-inset-bottom))')
    expect(compactBlock[0]).not.toContain('sticky')
  })

  it('compact 手机端统计条采用 2×2 网格避免窄屏挤压，不再依赖重复分段控件', () => {
    expect(css).toContain('.shots-pane.is-compact :deep(.stat-strip) { grid-template-columns: repeat(2, minmax(0, 1fr)); }')
    expect(css).not.toContain('.shots-scope-switch')
  })

  it('行尾 3D 入口在粗指针设备上保留触控热区下限', () => {
    const coarseBlock = css.match(/@media \(pointer: coarse\) \{[\s\S]*?\n\}/)
    expect(coarseBlock).toBeTruthy()
    expect(coarseBlock[0]).toContain('.shot-row-viewer { min-width: var(--hit-min); min-height: var(--hit-min); }')
  })
})
