// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { mount } from '@vue/test-utils'
import PlaybackVehicleLabel from './PlaybackVehicleLabel.vue'
import labelSource from './PlaybackVehicleLabel.vue?raw'
const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
const scaleTokens = read('../styles/tokens/scale.css')
vi.mock('../scene/assetProvider.js', () => ({ assetProvider: { imageUrl: (path) => path } }))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key) => key, te: () => true }) }))

const mountLabel = (props = {}) => mount(PlaybackVehicleLabel, {
  props: {
    playerName: 'You',
    tankName: 'Maus',
    friendly: true,
    showPlayerName: true,
    showTankName: true,
    showHp: true,
    showReload: true,
    hp: { current: 1250, pct: 76, state: 'CURRENT' },
    reload: [{ state: 'full', progress: 1 }],
    ...props,
  },
})

const ruleBody = (selector) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(labelSource)
  return match ? match[1] : null
}
const tokenValue = (name) => {
  const match = new RegExp(`${name}:\\s*([^;]+);`).exec(scaleTokens)
  return match ? match[1].trim() : null
}
const SPACE_PX = { '--space-0': 0, '--space-1': 4, '--space-2': 8, '--space-3': 12, '--space-4': 16 }
function resolvePx(expression) {
  if (!expression) return null
  const body = expression.trim()
  const calc = /^calc\(var\((--space-\d)\)\s*\*\s*([\d.]+)\)$/.exec(body)
  if (calc) return SPACE_PX[calc[1]] * Number(calc[2])
  const single = /^var\((--space-\d)\)$/.exec(body)
  if (single) return SPACE_PX[single[1]]
  return null
}

describe('PlaybackVehicleLabel lost HP ghost', () => {
  const ghost = (overrides = {}) => ({ prevPct: 50, nextPct: 30, durationMs: 1200, ...overrides })
  const ghostEl = (wrapper) => wrapper.find('[data-test="pb-hp-ghost"]')

  it('覆盖刚损失的区间：left = 新 HP，width = 损失量，寿命由调用方给', () => {
    const { style } = ghostEl(mountLabel({ hp: { current: 600, pct: 30, state: 'CURRENT' }, hpGhost: ghost() })).element
    expect(style.left).toBe('30%')
    expect(style.width).toBe('20%')
    expect(style.animationDuration).toBe('1200ms')
  })

  it('未给寿命时不写 inline 时长，沿用 CSS 默认（2D）', () => {
    const wrapper = mountLabel({ hpGhost: ghost({ durationMs: undefined }) })
    expect(ghostEl(wrapper).element.style.animationDuration).toBe('')
  })

  it.each([[NaN, 30], [50, NaN], [30, 30]])('非法或空区间不渲染：prev=%s next=%s', (prevPct, nextPct) => {
    expect(ghostEl(mountLabel({ hpGhost: ghost({ prevPct, nextPct }) })).exists()).toBe(false)
  })

  it('同一次受击的 rerender 复用节点，新一次受击换节点重启动画', async () => {
    const wrapper = mountLabel({ hpGhost: { prevPct: 50, nextPct: 30 } })
    const original = ghostEl(wrapper).element
    await wrapper.setProps({ hpGhost: { prevPct: 50, nextPct: 30 } })
    expect(ghostEl(wrapper).element).toBe(original)
    await wrapper.setProps({ hpGhost: { prevPct: 50, nextPct: 20 } })
    expect(ghostEl(wrapper).element).not.toBe(original)
  })
})

describe('PlaybackVehicleLabel 垂直层级', () => {
  it('把已知模块和乘员状态放在血条上方，隐藏最后已知标记的状态', async () => {
    const wrapper = mountLabel({ moduleDamage: [
      { component: 'LEFT_TRACK', state: 'CRITICAL_DISABLED' },
      { component: 'AMMO_RACK', state: 'DAMAGED_DEGRADED' },
      { component: 'COMMANDER', state: 'CREW_SHELL_SHOCKED' },
      { component: 'DRIVER', state: 'CREW_CRITICAL' },
    ] })
    const badges = wrapper.get('[data-test="vehicle-damage-badges"]')
    expect(badges.element.nextElementSibling?.querySelector('.pb-hp-bar')).toBeTruthy()
    const track = badges.get('[data-component="LEFT_TRACK"]')
    expect(track.get('img').attributes('src')).toBe('/ui/battle-damage/tracks-destroyed.webp')
    expect(track.text()).toBe('')
    expect(badges.get('[data-component="AMMO_RACK"] img').attributes('src')).toBe('/ui/battle-damage/ammo-rack-damaged.webp')
    expect(badges.get('[data-component="DRIVER"] img').attributes('src')).toBe('/ui/battle-damage/driver-destroyed.webp')
    expect(badges.get('[data-component="COMMANDER"] img').attributes('src')).toBe('/ui/battle-damage/commander-damaged.webp')
    expect(badges.get('[data-component="COMMANDER"]').attributes('data-state')).toBe('CREW_SHELL_SHOCKED')
    await track.get('img').trigger('error')
    expect(track.text()).toBe('recon.map.playback.module_component.LEFT_TRACK')
    await wrapper.setProps({ lastKnown: true })
    expect(wrapper.find('[data-test="vehicle-damage-badges"]').exists()).toBe(false)
    await wrapper.setProps({ lastKnown: false, showHp: false })
    expect(wrapper.find('[data-test="vehicle-damage-badges"]').exists()).toBe(false)
    wrapper.unmount()
  })
  it('RADIOMAN / RADIO 等可显示组件在三种语言里都有名称', () => {
    const components = [
      'ENGINE', 'AMMO_RACK', 'FUEL_TANK', 'RIGHT_TRACK', 'LEFT_TRACK', 'GUN', 'TURRET_ROTATOR',
      'OBSERVATION_DEVICE', 'COMMANDER', 'DRIVER', 'GUNNER', 'LOADER', 'RADIOMAN', 'RADIO',
    ]
    for (const locale of ['en', 'ru', 'zh']) {
      const messages = JSON.parse(read(`../locales/${locale}.json`))
      const names = messages.recon.map.playback.module_component
      for (const component of components) expect(names[component]).toBeTruthy()
    }
  })
  it('DOM 顺序严格是 PlayerName → TankName → HP → Reload', () => {
    const wrapper = mountLabel()
    const order = [...wrapper.element.querySelectorAll('[data-test]')]
      .map(el => el.getAttribute('data-test'))
      .filter(id => ['pb-label-player', 'pb-label-tank', 'pb-hp-hud', 'pb-reload'].includes(id))
    expect(order).toEqual(['pb-label-player', 'pb-label-tank', 'pb-hp-hud', 'pb-reload'])
  })

  it('HP 与 Reload 同属 combat-state 块，且 reload 在 HP 之后', () => {
    const wrapper = mountLabel()
    const block = wrapper.get('.pb-combat-state')
    const ids = [...block.element.children].map(el => el.getAttribute('data-test'))
    expect(ids).toEqual(['pb-hp-hud', 'pb-reload'])
    expect(block.find('[data-test="pb-label-player"]').exists()).toBe(false)
    expect(block.find('[data-test="pb-label-tank"]').exists()).toBe(false)
  })

  it('combat block 内部间距比「身份块 → combat block」更紧', () => {
    const identityGap = resolvePx(ruleBody('.vehicle-label')?.match(/gap:\s*([^;]+);/)?.[1])
    const combatGap = resolvePx(ruleBody('.pb-combat-state')?.match(/gap:\s*([^;]+);/)?.[1])
    expect(identityGap).toBe(8)
    expect(combatGap).toBe(4)
    expect(combatGap).toBeLessThan(identityGap)
  })

  it('条件渲染没有被重排破坏：关掉的项整块不渲染', () => {
    expect(mountLabel({ showHp: false }).find('[data-test="pb-hp-hud"]').exists()).toBe(false)
    expect(mountLabel({ showReload: false }).find('[data-test="pb-reload"]').exists()).toBe(false)
    expect(mountLabel({ showPlayerName: false }).find('[data-test="pb-label-player"]').exists()).toBe(false)
    expect(mountLabel({ showTankName: false }).find('[data-test="pb-label-tank"]').exists()).toBe(false)
    const bare = mountLabel({ showPlayerName: false, showTankName: false })
    expect(bare.find('.pb-labels').exists()).toBe(false)
    expect(bare.find('[data-test="pb-hp-hud"]').exists()).toBe(true)
    expect(bare.find('[data-test="pb-reload"]').exists()).toBe(true)
  })

  it('destroyed：不渲染 reload；existing 删除线语义保留', () => {
    const destroyed = mountLabel({ destroyed: true })
    expect(destroyed.find('[data-test="pb-reload"]').exists()).toBe(false)
    expect(destroyed.find('[data-test="pb-hp-hud"]').exists()).toBe(false)
    expect(destroyed.get('.pb-labels').exists()).toBe(true)
    expect(destroyed.classes()).toContain('label-destroyed')
  })

  it('last-known：只弱化文字与 HP 块，不做整块 opacity', () => {
    const lastKnown = mountLabel({ lastKnown: true })
    expect(lastKnown.classes()).toContain('label-last-known')
    expect(labelSource).not.toMatch(/\.label-last-known \.vehicle-label \{[^}]*opacity/)
    expect(labelSource).toMatch(/\.label-last-known \.pb-label-tank,\s*\.label-last-known \.pb-label-player \{ opacity: \.65; \}/)
    expect(labelSource).toMatch(/\.label-last-known \.pb-hp-hud \{ opacity: \.55; \}/)
  })

  it('reload 只在 friendly 且有 shell 数据时出现', () => {
    expect(mountLabel({ friendly: false }).find('[data-test="pb-reload"]').exists()).toBe(false)
    expect(mountLabel({ friendly: null }).find('[data-test="pb-reload"]').exists()).toBe(false)
    expect(mountLabel({ reload: [] }).find('[data-test="pb-reload"]').exists()).toBe(false)
    expect(mountLabel({ reload: null }).find('[data-test="pb-reload"]').exists()).toBe(false)
  })
})

describe('PlaybackVehicleLabel indicator 尺寸 ownership', () => {
  it('HP 与 reload 消费同一宽度 token', () => {
    const hpBar = ruleBody('.pb-hp-bar')
    const reloadBar = ruleBody('.reload-bar')
    expect(hpBar).toContain('width: var(--pb-label-hp-bar-width)')
    expect(reloadBar).toContain('width: var(--pb-label-hp-bar-width)')
    expect(labelSource).not.toContain('--pb-label-bar-width')
    expect(scaleTokens).not.toContain('--pb-label-bar-width')
  })

  it('血量数值位于轨道内且不重复显示百分比', () => {
    const wrapper = mountLabel()
    expect(wrapper.get('.pb-hp-bar').get('[data-test="pb-hp-num"]').text()).toBe('1250')
    expect(wrapper.find('[data-test="pb-hp-pct"]').exists()).toBe(false)
    expect(wrapper.get('.pb-hp-fill').element.contains(wrapper.get('[data-test="pb-hp-num"]').element)).toBe(false)
  })

  it('reload 比 HP 细', () => {
    const hpHeight = resolvePx(ruleBody('.pb-hp-bar')?.match(/height:\s*([^;]+);/)?.[1])
    const reloadHeight = parseFloat(tokenValue('--pb-label-reload-bar-height'))
    expect(hpHeight).toBe(16)
    expect(Number.isFinite(reloadHeight)).toBe(true)
    expect(reloadHeight).toBeLessThanOrEqual(hpHeight / 2)
  })

  it('两个 token 都是语义 token，组件里没有散落的硬编码尺寸', () => {
    expect(tokenValue('--pb-label-hp-bar-width')).toMatch(/px$/)
    expect(tokenValue('--pb-label-reload-bar-height')).toMatch(/px$/)
    expect(labelSource).not.toMatch(/\.reload-bar \{[^}]*height:\s*\d+px/)
    expect(labelSource).not.toMatch(/\.pb-hp-bar \{[^}]*width:\s*\d+px/)
  })

  it('没有靠 opacity 掩盖 reload 的视觉权重', () => {
    const reloadBar = ruleBody('.reload-bar')
    const shell = ruleBody('.reload-shell')
    expect(reloadBar).not.toMatch(/opacity/)
    expect(shell).not.toMatch(/opacity/)
  })
})

describe('PlaybackVehicleLabel magazine segmentation', () => {
  const threeShells = [
    { state: 'full', progress: 1 },
    { state: 'loading', progress: 0.5 },
    { state: 'empty', progress: 0 },
  ]

  it('shell 数量与输入 reload.length 一致，并保留每段 state', () => {
    const wrapper = mountLabel({ reload: threeShells })
    const shells = wrapper.findAll('.reload-shell')
    expect(shells).toHaveLength(3)
    expect(shells.map(s => s.attributes('data-state'))).toEqual(['full', 'loading', 'empty'])
  })

  it('loading 段按 progress 显示部分填充，full / empty 是 0 与 100', () => {
    const wrapper = mountLabel({ reload: threeShells })
    const widths = wrapper.findAll('.reload-fill').map(f => f.attributes('style'))
    expect(widths[0]).toContain('width: 100%')
    expect(widths[1]).toContain('width: 50%')
    expect(widths[2]).toContain('width: 0%')
  })

  it('locked 段仍由 data-state 区分，不需要额外 class', () => {
    const wrapper = mountLabel({ reload: [{ state: 'locked', progress: 1 }] })
    expect(wrapper.get('.reload-shell').attributes('data-state')).toBe('locked')
    expect(labelSource).toMatch(/\.reload-shell\[data-state="locked"\]/)
  })
})

describe('PlaybackVehicleLabel consumable badges', () => {
  it('正在生效的定时消耗品渲染在血条左侧，一个槽位一个徽标', () => {
    const wrapper = mountLabel({
      consumables: [
        { slot: 0, logicalItemId: 'ADRENALINE', remainingSec: 15, durationSec: 20 },
        { slot: 2, logicalItemId: 'RETICLE_CALIBRATION', remainingSec: 30, durationSec: 55 },
      ],
    })
    const badges = wrapper.findAll('[data-test="pb-consumable-badge"]')
    expect(badges).toHaveLength(2)
    expect(wrapper.get('[data-test="pb-consumables"]').element.parentElement)
      .toBe(wrapper.get('.pb-hp-row').element)
  })

  it('未闭合身份（logicalItemId 为空）不占位，fail-closed', () => {
    const wrapper = mountLabel({
      consumables: [{ slot: 0, logicalItemId: null, wireCode: 0x3F, remainingSec: 15, durationSec: 20 }],
    })
    expect(wrapper.find('[data-test="pb-consumables"]').exists()).toBe(false)
  })

  it('只展示 duration>0 且 remaining>0 的条目；空/瞬发不渲染', () => {
    const empty = mountLabel({ consumables: [] })
    expect(empty.find('[data-test="pb-consumables"]').exists()).toBe(false)
    const instant = mountLabel({
      consumables: [{ slot: 0, logicalItemId: 'REPAIR_KIT', state: 'ACTIVE', remainingSec: 0, durationSec: 0 }],
    })
    expect(instant.find('[data-test="pb-consumables"]').exists()).toBe(false)
  })

  it('徽标绝对定位在血条左侧，不改变血条居中与伤害数字右缘', () => {
    const row = ruleBody('.pb-hp-row')
    const badges = ruleBody('.pb-consumables')
    expect(row).toMatch(/position:\s*relative/)
    expect(badges).toMatch(/position:\s*absolute/)
    expect(badges).toMatch(/right:\s*100%/)
    expect(badges).toMatch(/translateY\(-50%\)/)
  })
})
