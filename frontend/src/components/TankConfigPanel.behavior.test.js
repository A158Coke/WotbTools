// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import TankConfigPanel from './TankConfigPanel.vue'
import { baseSelection } from '../replay-local/compute/tankSetup'
import tanks from '../replay-local/compute/__fixtures__/upgrades/tanks.json'
import t11r3 from '../replay-local/compute/__fixtures__/upgrades/t11r3.json'
import mechanics from '../replay-local/compute/__fixtures__/upgrades/mechanics.json'
import crew from '../replay-local/compute/__fixtures__/research/skills.json'
import { messages } from '../locales/messages'

const source = tanks.find(t => t.modules.tankId === 30241)
const black = { ...source, modules: { ...source.modules, vehicleAbilities: ['burstMode'] } }
const catalog = { devices: [], devicePresets: {}, ...mechanics, consumablesGameVersion: mechanics.gameVersion,
  provisionsGameVersion: mechanics.gameVersion, crewSkillClasses: {}, skills: {} }
function panel(locale = 'zh', tank = black, props = {}) {
  return mount(TankConfigPanel, {
    props: { ...tank, catalog, selection: { ...baseSelection(tank), upgrade: 'top' }, ...props },
    attachTo: document.body,
    global: { plugins: [createI18n({ legacy: false, locale, messages })] },
  })
}

describe('配置器紧凑呈现保持交互', () => {
  it.each(['zh', 'en', 'ru'])('%s 嵌入已有面板时复用升级控件、机制参数、重置与必要警告', async locale => {
    const wrapper = panel(locale, black, {
      embedded: true, showCrew: false, showEquipment: false, showConsumables: false, showProvisions: false,
    })
    expect(wrapper.get('[data-testid="tank-configurator"]').attributes('aria-label')).toBeTruthy()
    expect(wrapper.find('h2').exists()).toBe(false)
    expect(wrapper.find('[data-testid="tank-mechanic-effects"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="tank-upgrade-top"]')).toHaveLength(1)
    await wrapper.get('[data-testid="tank-upgrade-stock"]').trigger('click')
    expect(wrapper.emitted('update').at(-1)[0]).toEqual({ upgrade: 'stock' })
    await wrapper.setProps({ selection: { ...wrapper.props('selection'), upgrade: 'stock' } })
    await wrapper.get('[data-testid="tank-upgrade-top"]').trigger('click')
    expect(wrapper.emitted('update').at(-1)[0]).toEqual({ upgrade: 'top' })
    await wrapper.get('[data-testid="tank-config-reset"]').trigger('click')
    expect(wrapper.emitted('reset')).toHaveLength(1)
    await wrapper.setProps({ upgradeSupported: false })
    expect(wrapper.get('[data-testid="tank-upgrade-top"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[role="status"]').text()).not.toContain('agentTanks.')
    wrapper.unmount()
  })

  it('四类技能保持20个训练入口、Shift操作和条件触发状态', async () => {
    const wrapper = panel('zh', black, {
      catalog: { ...catalog, skills: crew.items, crewSkillClasses: crew.classes },
      selection: { ...baseSelection(black), upgrade: 'top', skills: { battle_rage: 4 }, conditionalSkills: false },
    })
    const groups = wrapper.findAll('.tp-skill-group[role="group"]')
    expect(groups).toHaveLength(4)
    for (const group of groups) {
      expect(group.attributes('aria-label')).toBeTruthy()
      expect(group.findAll('button')).toHaveLength(5)
    }
    const rage = wrapper.get('[data-testid="tank-skill-battle_rage"]')
    expect(rage.attributes('aria-pressed')).toBe('true')
    expect(rage.get('.tp-skill-level').text()).toBe('4')
    expect(rage.classes()).toContain('is-pending')
    await rage.trigger('click', { shiftKey: true })
    expect(wrapper.emitted('cycle-skill').at(-1)).toEqual(['battle_rage', true])
    await wrapper.get('[data-testid="tank-skill-repair"]').trigger('click')
    expect(wrapper.emitted('cycle-skill').at(-1)).toEqual(['repair', false])
    await wrapper.get('[data-testid="tank-skill-triggers"]').setValue(true)
    expect(wrapper.emitted('update').at(-1)[0]).toEqual({ conditionalSkills: true })
    expect(wrapper.props('selection').conditionalSkills).toBe(false)
    await wrapper.setProps({ selection: { ...wrapper.props('selection'), conditionalSkills: true } })
    expect(rage.classes()).not.toContain('is-pending')
    expect(rage.get('.tp-skill-level').text()).toBe('4')
    await wrapper.get('[data-testid="tank-skills-max"]').trigger('click')
    await wrapper.get('[data-testid="tank-skills-clear"]').trigger('click')
    expect(wrapper.emitted('max-skills')).toHaveLength(1)
    expect(wrapper.emitted('clear-skills')).toHaveLength(1)
    wrapper.unmount()
  })
})

describe('XI 技能选择卡与效果反馈', () => {
  it('AS-XX uses the effective trigger in stock, top and partial configurations', async () => {
    const tank = t11r3.tanks.find(({ modules }) => modules.tankId === 23361)
    const sameVersion = { ...catalog, ...t11r3, provisionsGameVersion: t11r3.gameVersion }
    const wrapper = panel('zh', tank, { catalog: sameVersion })
    const selection = wrapper.props('selection')
    const condition = () => wrapper.get('[data-testid="tank-current-trigger"]').text()
    const effect = () => wrapper.get('[data-testid="tank-mechanic-EXTERNAL_AMMO_MODULE_ALLOW_NON_DAMAGING_HITS"] strong').text()
    const status = () => wrapper.get('[data-testid="tank-upgrade-skills"] header').text()
    for (const upgrade of ['stock', 'top', 'custom']) {
      for (const id of [22, 23, 24]) {
        await wrapper.setProps({ selection: { ...selection, upgrade, abilities: [id] } })
        const relaxed = upgrade !== 'stock' && id === 24
        expect(condition()).toContain(relaxed ? '每发命中即可' : '每发均造成伤害')
        expect(effect()).toBe(relaxed ? '命中' : '造成伤害')
        expect(status()).toContain(upgrade === 'stock' ? '仅预览' : '已生效')
        expect(wrapper.get(`[data-testid="tank-ability-${id}"]`).attributes('aria-checked')).toBe('true')
      }
    }
    await wrapper.setProps({ selection: { ...selection, upgrade: 'custom', abilities: [9999] } })
    expect(status()).toContain('未强化')
    expect(condition()).toContain('每发均造成伤害')
    await wrapper.setProps({ catalog: { ...sameVersion, provisionsGameVersion: 'other' } })
    expect(condition()).toContain('当前数据不足')
    expect(wrapper.find('.tp-base-mechanic .origin').exists()).toBe(false)
    expect(wrapper.get('[data-testid="tank-mechanic-effects"]').text()).toContain('表中以 — 标记')
    await wrapper.setProps({ catalog: sameVersion, upgradeSupported: false })
    expect(condition()).toContain('当前数据不足')
    expect(status()).toContain('强化状态未知')
    await wrapper.setProps({ ...t11r3.tanks.find(({ modules }) => modules.tankId === 30993) })
    expect(wrapper.find('[data-testid="tank-current-trigger"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it.each([10593, 30737])('keeps the base weapon facts stable across branches for %i', async id => {
    const tank = t11r3.tanks.find(({ modules }) => modules.tankId === id)
    const wrapper = panel('zh', tank, { catalog: { ...catalog, consumables: t11r3.consumables, consumablesGameVersion: t11r3.gameVersion } })
    const facts = wrapper.get('.tp-base-mechanic dl')
    const initial = facts.text()
    expect(initial).toContain(id === 10593 ? '342 毫米' : '276 毫米')
    for (const choice of tank.modules.upgradeProgression.alternativeGroups[0].choices) {
      await wrapper.setProps({ selection: { ...wrapper.props('selection'), abilities: [choice] } })
      expect(facts.text()).toBe(initial)
    }
    wrapper.unmount()
  })

  it('refreshes the XP label when an embedded panel changes vehicle or dataset', async () => {
    const tank = t11r3.tanks.find(t => t.modules.tankId === 23361)
    const wrapper = panel('ru', tank, { embedded: true })
    const xp = () => wrapper.get('[data-testid="tank-full-xp"]').text()
    expect(xp()).toContain((414000).toLocaleString('ru'))
    await wrapper.setProps({ modules: { ...tank.modules, gameVersion: 'other' } })
    expect(xp()).toContain('неполные данные')
    await wrapper.setProps(t11r3.tanks.find(t => t.modules.tankId === 10593))
    expect(xp()).toContain((320000).toLocaleString('ru'))
    wrapper.unmount()
  })

  it.each(t11r3.tanks)('t11r3 $modules.tankId reads each initial value and applies one upgrade option at a time', async tank => {
    const wrapper = panel('zh', tank, { catalog: { ...catalog, consumables: t11r3.consumables,
      provisions: t11r3.provisions, consumablesGameVersion: t11r3.gameVersion, provisionsGameVersion: t11r3.gameVersion } })
    const xp = wrapper.get('[data-testid="tank-full-xp"]')
    expect(xp.text()).toContain([23361, 30993].includes(tank.modules.tankId) ? '414,000 XP' : '320,000 XP')
    const rows = wrapper.get('[data-testid="tank-mechanic-effects"]').findAll('tbody tr')
    const fields = new Set(tank.modules.upgradeProgression.nodes.flatMap(node => node.attributes)
      .map(attr => attr.name).filter(name => !name.startsWith('ATTRIBUTE_NAME_')))
    for (const field of fields) expect(wrapper.find(`[data-testid="tank-mechanic-${field}"]`).exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="tank-base-mechanic"]')).toHaveLength(1)
    for (const row of rows) {
      expect(row.get('th').text()).not.toContain('agentTanks.')
      expect(row.get('td').text()).not.toBe('—')
    }
    const group = tank.modules.upgradeProgression.alternativeGroups[0]
    for (const id of [...group.choices.slice(1), group.choices[0]]) {
      const button = wrapper.get(`[data-testid="tank-ability-${id}"]`)
      await button.trigger('click')
      await wrapper.setProps({ selection: { ...wrapper.props('selection'), ...wrapper.emitted('update').at(-1)[0] } })
      expect(button.attributes('aria-checked')).toBe('true')
      expect(wrapper.get('.tp-ability-options').findAll('[aria-checked="true"]')).toHaveLength(1)
      for (const row of rows) expect(row.get('strong').text()).not.toBe('—')
    }
    const baseTitle = wrapper.get('[data-testid="tank-base-mechanic"] h3').text()
    const [effect, applied, unenhanced] = {
      23361: ['EXTERNAL_AMMO_MODULE_GUN_IN_CLIP_RELOAD_TIME', 2, 3],
      30737: ['AUXILLIARY_WEAPONS_GUN_BURST_INTERVAL', 0.48, 1],
      30993: ['SHELL_OVERHEAT_MIN_ALPHA_BOOST', 35, 25],
      10593: ['UNGUIDED_ROCKET_DAMAGE', 360, 320],
    }[tank.modules.tankId]
    const currentEffect = () => parseFloat(wrapper.get(`[data-testid="tank-mechanic-${effect}"] strong`).text())
    expect(currentEffect()).toBe(applied)
    const first = wrapper.get(`[data-testid="tank-ability-${group.choices[0]}"]`)
    await first.trigger('click')
    const cleared = wrapper.emitted('update').at(-1)[0]
    const ordinary = tank.modules.upgradeProgression.nodes.filter(node => node.type !== 'NODETYPE_ALTERNATIVE_MECHANIC')
    expect(cleared.upgrade).toBe('custom')
    expect(new Set(cleared.abilities)).toEqual(new Set(ordinary.map(node => node.id)))
    await wrapper.setProps({ selection: { ...wrapper.props('selection'), ...cleared } })
    expect(wrapper.get('.tp-ability-options').findAll('[aria-checked="true"]')).toHaveLength(0)
    expect(wrapper.get('[data-testid="tank-upgrade-skills"] header').text()).toContain('保留基础机制')
    expect(wrapper.get('[data-testid="tank-base-mechanic"] h3').text()).toBe(baseTitle)
    expect(currentEffect()).toBe(unenhanced)
    expect(xp.text()).toContain([23361, 30993].includes(tank.modules.tankId) ? '414,000 XP' : '320,000 XP')
    for (const row of rows) expect(row.get('strong').text()).not.toBe('—')
    wrapper.unmount()
  })

  it.each([
    ['zh', ' 个百分点', '累计变化', '击毁目标后保留层数', '是', '否'],
    ['en', ' pp', 'Total change', 'Keep stacks after destroying a target', 'Yes', 'No'],
    ['ru', ' п. п.', 'Общее изменение', 'Сохранение уровней после уничтожения цели', 'Да', 'Нет'],
  ])('%s：百分数/百分点区分累计与选项变化，保留层数语义完整', async (locale, points, totalLabel, keepLabel, yes, no) => {
    const source = tanks.find(tank => tank.modules.tankId === 27905)
    const wrapper = panel(locale, { ...source, modules: { ...source.modules, vehicleAbilities: ['combatFrenzy'] } })
    const choose = async id => {
      await wrapper.get(`[data-testid="tank-ability-${id}"]`).trigger('click')
      await wrapper.setProps({ selection: { ...wrapper.props('selection'), ...wrapper.emitted('update').at(-1)[0] } })
    }
    const keep = () => wrapper.get('[data-testid="tank-mechanic-COMBAT_FRENZY_ALLOW_SWITCH_AFTER_KILL"]')
    expect(keep().get('th').text()).toBe(keepLabel)
    expect(keep().findAll('td')[0].text()).toBe(no)
    expect(keep().get('strong').text()).toBe(yes)
    expect(wrapper.get('[data-testid="tank-ability-22"]').text()).toContain(keepLabel)
    expect(wrapper.get('[data-testid="tank-ability-22"] .tp-ability-value').text()).toBe(yes)
    await choose(23)
    const reload = wrapper.get('[data-testid="tank-mechanic-COMBAT_FRENZY_RELOAD_SPEED_BONUS_PER_STACK"]')
    expect(reload.findAll('td')[0].text()).toBe('4%')
    expect(reload.get('strong').text()).toBe('10%')
    expect(reload.get('.tp-effect-delta').text()).toBe(`${totalLabel} +6${points}`)
    expect(wrapper.get('[data-testid="tank-ability-23"] .tp-ability-value').text()).toBe(`+2${points}`)
    expect(keep().get('strong').text()).toBe(no)
    await choose(22)
    expect(keep().get('strong').text()).toBe(yes)
    await choose(24)
    expect(keep().get('strong').text()).toBe(no)
    wrapper.unmount()
    const hacker = tanks.find(tank => tank.modules.tankId === 30497)
    const h = panel(locale, { ...hacker, modules: { ...hacker.modules, vehicleAbilities: ['steadyAimSystem'] } })
    const aim = h.get('[data-testid="tank-mechanic-SAS_AIMING_SPEED"]')
    expect(aim.findAll('td')[0].text()).toBe('25%')
    expect(aim.get('strong').text()).toBe('70%')
    expect(aim.get('.tp-effect-delta').text()).toBe(`${totalLabel} +45${points}`)
    expect(h.get('[data-testid="tank-ability-22"] .tp-ability-value').text()).toBe(`+35${points}`)
    await h.get('[data-testid="tank-ability-24"]').trigger('click')
    await h.setProps({ selection: { ...h.props('selection'), ...h.emitted('update').at(-1)[0] } })
    const dispersion = h.get('[data-testid="tank-mechanic-SAS_GUN_DISPERSION"]')
    expect(dispersion.findAll('td')[0].text()).toBe('25%')
    expect(dispersion.get('strong').text()).toBe('50%')
    expect(dispersion.get('.tp-effect-delta').text()).toBe(`${totalLabel} +25${points}`)
    expect(h.get('[data-testid="tank-ability-24"] .tp-ability-value').text()).toBe(`+25${points}`)
    expect(aim.get('strong').text()).toBe('35%')
    h.unmount()
  })
  it.each([
    [28161, 'rammingConfiguration'], [15153, 'rechargeableNitro'],
  ])('%s 的技术系数保持原值展示，不统一乘100', (id, ability) => {
    const source = tanks.find(tank => tank.modules.tankId === id)
    const wrapper = panel('en', { ...source, modules: { ...source.modules, vehicleAbilities: [ability] } })
    expect(wrapper.get('[data-testid="tank-mechanic-effects"]').text()).not.toContain('%')
    expect(wrapper.get('.tp-ability-options').text()).not.toContain(' pp')
    expect(wrapper.props('modules')).toEqual({ ...source.modules, vehicleAbilities: [ability] })
    wrapper.unmount()
  })

  it.each([
    ['zh', '造成伤害', '命中'], ['en', 'On damage', 'On hit'], ['ru', 'При нанесении урона', 'При попадании'],
  ])('%s Hacker 条件显示真实前后语义而非开关或未知值', async (locale, damage, hit) => {
    const source = tanks.find(tank => tank.modules.tankId === 30497)
    const wrapper = panel(locale, { ...source, modules: { ...source.modules, vehicleAbilities: ['steadyAimSystem'] } })
    const row = () => wrapper.get('[data-testid="tank-mechanic-SAS_ALLOW_ACTIVATE_ON_HIT"]')
    expect(row().findAll('td').map(cell => cell.text())).toEqual([damage, damage])
    await wrapper.get('[data-testid="tank-ability-23"]').trigger('click')
    await wrapper.setProps({ selection: { ...wrapper.props('selection'), ...wrapper.emitted('update').at(-1)[0] } })
    expect(row().findAll('td')[0].text()).toBe(damage)
    expect(row().get('strong').text()).toBe(hit)
    await wrapper.get('[data-testid="tank-ability-24"]').trigger('click')
    await wrapper.setProps({ selection: { ...wrapper.props('selection'), ...wrapper.emitted('update').at(-1)[0] } })
    expect(row().get('strong').text()).toBe(damage)
    await wrapper.setProps({ catalog: { ...catalog, provisionsGameVersion: 'mismatch' } })
    expect(row().findAll('td').map(cell => cell.text())).toEqual(['—', '—'])
    wrapper.unmount()
  })
  it('BZ-79 加热时长展示8→13，切换选项恢复8', async () => {
    const source = tanks.find(tank => tank.modules.tankId === 15153)
    const wrapper = panel('zh', { ...source, modules: { ...source.modules, vehicleAbilities: ['rechargeableNitro'] } })
    const row = () => wrapper.get('[data-testid="tank-mechanic-RECHARGEABLE_NITRO_HEATING_DURATION"]')
    expect(row().findAll('td').map(cell => cell.text())).toEqual(['8', '13累计变化 +5'])
    await wrapper.get('[data-testid="tank-ability-23"]').trigger('click')
    await wrapper.setProps({ selection: { ...wrapper.props('selection'), ...wrapper.emitted('update').at(-1)[0] } })
    expect(row().findAll('td').map(cell => cell.text())).toEqual(['8', '8'])
    wrapper.unmount()
  })

  it('聚焦不改强化，方向键只换选一次，Enter 可取消并再次选中', async () => {
    const wrapper = panel('zh', black, {
      onUpdate: patch => wrapper.setProps({ selection: { ...wrapper.props('selection'), ...patch } }),
    })
    const group = wrapper.get('.tp-ability-options')
    const [first, second] = group.findAll('[role="radio"]')
    first.element.focus()
    await flushPromises()
    expect(wrapper.emitted('update')).toBeUndefined()

    await first.trigger('keydown', { key: 'ArrowRight' })
    // Reka normally clicks the focused radio on a timer while the arrow key is held.
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(wrapper.emitted('update')).toHaveLength(1)
    expect(second.attributes('aria-checked')).toBe('true')
    await second.trigger('keyup', { key: 'ArrowRight' })

    await second.trigger('keydown', { key: 'Enter' })
    expect(group.findAll('[aria-checked="true"]')).toHaveLength(0)
    await second.trigger('keydown', { key: 'Enter', repeat: true })
    expect(wrapper.emitted('update')).toHaveLength(2)
    await second.trigger('keydown', { key: 'Enter' })
    expect(second.attributes('aria-checked')).toBe('true')
    expect(wrapper.emitted('update')).toHaveLength(3)
    wrapper.unmount()
  })

  it('卡片保留单选语义、单个 Tab 入口及方向键/Home/End，禁用时不可选择', async () => {
    const wrapper = panel()
    await flushPromises()
    const group = wrapper.get('.tp-ability-options[role="radiogroup"]')
    const options = group.findAll('[role="radio"]')
    expect(options).toHaveLength(3)
    group.element.focus()
    await flushPromises()
    expect(document.activeElement).toBe(options[0].element)
    expect(options.slice(1).every(option => option.attributes('tabindex') === '-1')).toBe(true)
    for (const [key, index] of [['ArrowRight', 1], ['End', 2], ['Home', 0]]) {
      const focused = group.findAll('[role="radio"]').find(option => option.element === document.activeElement)
      await focused.trigger('keydown', { key })
      await flushPromises()
      const patch = wrapper.emitted('update').at(-1)[0]
      expect(patch.abilities).toEqual([Number(options[index].attributes('data-value'))])
      await wrapper.setProps({ selection: { ...wrapper.props('selection'), ...patch } })
      expect(group.findAll('[aria-checked="true"]')).toHaveLength(1)
    }
    await wrapper.setProps({ upgradeSupported: false })
    expect(group.findAll('[role="radio"]').every(option => option.attributes('disabled') !== undefined)).toBe(true)
    const count = wrapper.emitted('update').length
    await options[0].trigger('click')
    await options[1].trigger('click')
    expect(wrapper.emitted('update')).toHaveLength(count)
    wrapper.unmount()
  })
  it('选择另一技能即输出互斥节点，当前累计值随父级选择变化，stock状态不显示生效值', async () => {
    const wrapper = panel()
    const interval = black.modules.upgradeProgression.nodes.find(node => node.type === 'NODETYPE_ALTERNATIVE_MECHANIC'
      && node.attributes.some(a => a.name === 'BURST_MODE_INTERVAL'))
    const row = () => wrapper.get('[data-testid="tank-mechanic-BURST_MODE_INTERVAL"]')
    expect(row().text()).toContain('-0.9')
    await wrapper.get(`[data-testid="tank-ability-${interval.id}"]`).trigger('click')
    const patch = wrapper.emitted('update').at(-1)[0]
    expect(patch).toEqual({ abilities: [interval.id] })
    await wrapper.setProps({ selection: { ...wrapper.props('selection'), ...patch } })
    expect(row().findAll('td').map(cell => cell.text())).toEqual(['2.5', '0.7累计变化 -1.8'])
    expect(wrapper.findAll('.tp-ability-options [role="radio"][aria-checked="true"]')).toHaveLength(1)
    await wrapper.setProps({ selection: { ...wrapper.props('selection'), upgrade: 'stock' } })
    expect(row().findAll('td').map(cell => cell.text())).toEqual(['2.5', '2.5'])
    expect(wrapper.get('[data-testid="tank-mechanic-effects"]').text()).toContain('未生效')
    wrapper.unmount()
  })
  it.each(['zh', 'en', 'ru'])('%s 的变化说明与技能标签均有本地化', locale => {
    const wrapper = panel(locale)
    expect(wrapper.get('[data-testid="tank-mechanic-effects"]').text()).not.toContain('agentTanks.')
    expect(wrapper.get('[data-testid="tank-upgrade-skills"]').text()).not.toContain('agentTanks.')
    wrapper.unmount()
  })

  it.each(['top', 'stock'])('%s 取消一组只移除该组节点，另一组保留所选强化', async upgrade => {
    const progression = black.modules.upgradeProgression
    const group = progression.alternativeGroups[0]
    const [a, b, c] = group.choices
    const modules = { ...black.modules, upgradeProgression: { ...progression, alternativeGroups: [
      { ...group, choices: [a, b] }, { ...group, id: 'second', choices: [c] },
    ] } }
    const wrapper = panel('zh', { ...black, modules }, {
      selection: { ...baseSelection(black), upgrade, abilities: [b, c] },
    })
    const checked = () => wrapper.findAll('.tp-ability-options [aria-checked="true"]')
      .map(option => Number(option.attributes('data-value')))
    expect(checked()).toEqual([b, c])
    await wrapper.get(`[data-testid="tank-ability-${b}"]`).trigger('click')
    const patch = wrapper.emitted('update').at(-1)[0]
    expect(patch.upgrade).toBe(upgrade === 'stock' ? 'stock' : 'custom')
    await wrapper.setProps({ selection: { ...wrapper.props('selection'), ...patch } })
    expect(checked()).toEqual([c])
    wrapper.unmount()
  })

  it('custom 下配置卡换选备选会补齐组前置（与研发树同口径），并显示部分研发状态', async () => {
    const source = tanks.find(tank => tank.modules.tankId === 15153)
    const modules = source.modules
    const group = modules.upgradeProgression.alternativeGroups[0]
    const root = modules.upgradeProgression.nodes.find(node => node.gridPosition && !(node.requiredNodes ?? []).length)
    const wrapper = panel('zh', source, {
      selection: { ...baseSelection(source), upgrade: 'custom', abilities: [root.id] },
    })
    await wrapper.get(`[data-testid="tank-ability-${group.choices[0]}"]`).trigger('click')
    const patch = wrapper.emitted('update').at(-1)[0]
    const abilities = new Set(patch.abilities)
    expect(abilities.has(group.choices[0])).toBe(true)
    const byTech = new Map(modules.upgradeProgression.nodes.map(node => [node.techName, node.id]))
    for (const req of group.requiredNodes) expect(abilities.has(byTech.get(req))).toBe(true)
    await wrapper.setProps({ selection: { ...wrapper.props('selection'), ...patch } })
    expect(wrapper.get('[data-testid="tank-mechanic-effects"]').text()).toContain('部分研发')
    await wrapper.get(`[data-testid="tank-ability-${group.choices[0]}"]`).trigger('click')
    expect(new Set(wrapper.emitted('update').at(-1)[0].abilities))
      .toEqual(new Set([...abilities].filter(id => !group.choices.includes(id))))
    wrapper.unmount()
  })
})
