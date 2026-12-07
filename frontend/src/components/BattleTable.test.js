// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import BattleTable from './BattleTable.vue'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: key => key, te: () => false, locale: { value: 'zh' } })
}))

const roCallbacks = new Set()
class MockResizeObserver {
  constructor(cb) {
    this.cb = cb
    roCallbacks.add(cb)
  }
  observe() {}
  disconnect() {
    roCallbacks.delete(this.cb)
  }
  unobserve() {}
}
function triggerResizeObservers() {
  for (const cb of [...roCallbacks]) cb()
}
globalThis.ResizeObserver = MockResizeObserver

function stubMatchMedia(width) {
  const listeners = []
  vi.stubGlobal('matchMedia', (query) => ({
    get matches() {
      const min = /min-width:\s*(\d+)px/.exec(query)
      return min ? width >= Number(min[1]) : false
    },
    addEventListener: (_type, cb) => listeners.push(cb),
    removeEventListener: (_type, cb) => {
      const idx = listeners.indexOf(cb)
      if (idx >= 0) listeners.splice(idx, 1)
    },
  }))
  return {
    resize(next) {
      width = next
      for (const cb of [...listeners]) cb()
    },
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  globalThis.ResizeObserver = MockResizeObserver
})

function makeBattle(players) {
  return {
    mapName: 'Lagoon',
    durationS: 300,
    winnerTeam: 1,
    players
  }
}

function makeCols() {
  return [
    { key: 'nickname', num: false },
    { key: 'damage_dealt', num: true },
    { key: 'hit_rate', num: true },
    { key: 'pen_rate', num: true }
  ]
}

function mountTable(battle, cols) {
  return mount(BattleTable, {
    props: { battle, shownCols: cols },
    global: { mocks: { $t: key => key } }
  })
}

describe('BattleTable columns', () => {
  it('B6：已退役的 contribution/kast/impact 不再被 % 特殊化（列层已移除）', () => {
    const wrapper = mountTable(makeBattle([
      { team: 1, accountId: 1001, vehicleId: 7169, cells: { nickname: 'A', damage_dealt: 3000, contribution: 22.4, kast: 100, impact: 151.2 } }
    ]), [
      { key: 'nickname', num: false },
      { key: 'contribution', num: true },
      { key: 'kast', num: true },
      { key: 'impact', num: true }
    ])

    const text = wrapper.text()
    expect(text).not.toContain('22.4%')
    expect(text).not.toContain('151.2%')
    expect(text).toContain('22.4')
  })

  it('renders hit_rate/pen_rate raw percentages; null (no shots/no hits) shows -- not 0', () => {
    const cols = [
      { key: 'nickname', num: false },
      { key: 'hit_rate', num: true },
      { key: 'pen_rate', num: true }
    ]
    const wrapper = mountTable(makeBattle([
      { team: 1, accountId: 1, vehicleId: 1, cells: { nickname: 'A', hit_rate: 50, pen_rate: 80 } },
      { team: 1, accountId: 2, vehicleId: 2, cells: { nickname: 'B', hit_rate: null, pen_rate: null } },
      { team: 1, accountId: 3, vehicleId: 3, cells: { nickname: 'C', hit_rate: 0, pen_rate: null } }
    ]), cols)

    const text = wrapper.text()
    expect(text).toContain('50')
    expect(text).toContain('80')
    expect(text).toContain('0')
    expect((text.match(/--/g) || []).length).toBeGreaterThanOrEqual(2)
  })

  it('sorts hit_rate numerically (not lexicographically)', async () => {
    const wrapper = mountTable(makeBattle([
      { team: 1, accountId: 1, vehicleId: 1, cells: { nickname: 'A', damage_dealt: 3000, hit_rate: 100 } },
      { team: 1, accountId: 2, vehicleId: 2, cells: { nickname: 'B', damage_dealt: 2000, hit_rate: 9 } },
      { team: 1, accountId: 3, vehicleId: 3, cells: { nickname: 'C', damage_dealt: 1000, hit_rate: 21 } }
    ]), makeCols())
    const applySort = async () => {
      const emitted = wrapper.emitted()
      await wrapper.setProps({
        sortKey: emitted['update:sortKey'].at(-1)[0],
        sortReverse: emitted['update:sortReverse'].at(-1)[0],
      })
    }

    const th = wrapper.findAll('th').find(t => t.text().includes('hit_rate'))
    await th.trigger('click')
    await applySort()
    let firstCols = wrapper.findAll('tbody tr').at(0).findAll('td')
    expect(firstCols.at(2).text()).toBe('9')

    await th.trigger('click')
    await applySort()
    firstCols = wrapper.findAll('tbody tr').at(0).findAll('td')
    expect(firstCols.at(2).text()).toBe('100')
  })
})


function makeLeagueBattle() {
  return {
    arenaId: '111',
    mapName: 'Lagoon',
    durationS: 300,
    winnerTeam: 1,
    players: [
      { team: 1, accountId: 1001, vehicleId: 7169, cells: { nickname: 'A', league_rating: 927.4, league_damage_score: 342.1, damage_dealt: 3000 } },
      { team: 2, accountId: 2001, vehicleId: 10785, cells: { nickname: 'B', league_rating: 812.6, league_damage_score: 250.2, damage_dealt: 2500 } }
    ],
    league: {
      mvpNickname: 'A', mvpAccountId: 1001,
      team1BestNickname: 'A', team1BestAccountId: 1001,
      team2BestNickname: 'B', team2BestAccountId: 2001,
      team1: { team: 1, teamKey: 'clan:AAA', teamRating: 880.5, autoName: 'AAA', nameSource: 'CLAN_MAJORITY' },
      team2: { team: 2, teamKey: 'clan:BBB', teamRating: 700.2, autoName: 'BBB', nameSource: 'CLAN_MAJORITY' }
    }
  }
}

const LEAGUE_COLUMN_DEFS = [
  { key: 'league_rating', num: true, max: 1000, fixed: true, defaultVisible: true, group: 'rating' },
  { key: 'league_damage_score', num: true, max: 400, fixed: false, defaultVisible: false, group: 'rating' }
]

function leagueCols() {
  return [
    { key: 'nickname', num: false },
    { key: 'league_rating', num: true },
    { key: 'league_damage_score', num: true },
    { key: 'damage_dealt', num: true }
  ]
}

function mountLeague(battle, cols, teamNames, extraProps = {}) {
  return mount(BattleTable, {
    props: {
      battle,
      shownCols: cols || leagueCols(),
      leagueColumns: LEAGUE_COLUMN_DEFS,
      league: battle.league,
      leagueMode: true,
      teamNames: teamNames || {},
      ...extraProps
    },
    global: { mocks: { $t: key => key } }
  })
}

describe('BattleTable League Rating', () => {
  it('renders league overview with auto team names and ratings', () => {
    const wrapper = mountLeague(makeLeagueBattle())
    const inputs = wrapper.findAll('input.team-name-input')
    expect(inputs[0].element.value).toBe('AAA')
    expect(inputs[1].element.value).toBe('BBB')
    const text = wrapper.text()
    expect(text).toContain('880.5')
    expect(text).not.toContain('88.1%')
  })

  it('renders MVP and team best badges', () => {
    const wrapper = mountLeague(makeLeagueBattle())
    const text = wrapper.text()
    expect(text).toContain('MVP')
    expect(text).toContain('★')
  })

  it('总 Rating 在前端展示层保留 1 位小数，不显示 /1000 冗余完成度', () => {
    const wrapper = mountLeague(makeLeagueBattle())
    const text = wrapper.text()
    expect(text).toContain('927.4')
    expect(text).not.toContain('92.7%')
    expect(text).not.toContain('927 ·')
    expect(text).toContain('812.6')
    expect(text).not.toContain('81.3%')
  })

  it('raw league_rating=927.4/927.8 → 展示保留 1 位小数，排序用 raw 值（回归）', async () => {
    const battle = makeLeagueBattle()
    battle.players = [
      { team: 1, accountId: 1001, vehicleId: 7169, cells: { nickname: 'A', league_rating: 927.4, league_damage_score: 342.1, damage_dealt: 3000 } },
      { team: 1, accountId: 1002, vehicleId: 10785, cells: { nickname: 'B', league_rating: 927.8, league_damage_score: 350.2, damage_dealt: 3100 } },
    ]
    const wrapper = mountLeague(battle, leagueCols())
    expect(wrapper.text()).toContain('927.4')
    expect(wrapper.text()).toContain('927.8')
    expect(wrapper.text()).not.toMatch(/92\.7%/)
    const th = wrapper.findAll('th').find(t => t.text().includes('league_rating'))
    await th.trigger('click')
    const firstRow = wrapper.findAll('tbody tr').at(0)
    expect(firstRow.text()).toContain('A')
  })

  it('formats dimension cell as score / max · percentage', () => {
    const wrapper = mountLeague(makeLeagueBattle())
    const text = wrapper.text()
    expect(text).toContain('342 / 400 · 85.5%')
    expect(text).toContain('250 / 400 · 62.6%')
  })

  it('sticks nickname and league_rating columns', () => {
    const wrapper = mountLeague(makeLeagueBattle())
    const ths = wrapper.findAll('th')
    const nicknameTh = ths.find(t => t.text().includes('nickname'))
    const ratingTh = ths.find(t => t.text().includes('league_rating'))
    const damageTh = ths.find(t => t.text().includes('damage_dealt'))
    expect(nicknameTh.classes()).toContain('sticky-col')
    expect(ratingTh.classes()).toContain('sticky-col')
    expect(damageTh.classes()).not.toContain('sticky-col')
  })


  function stubNickWidth(wrapper, width) {
    const nickTh = wrapper.findAll('th').find(t => t.text().includes('nickname'))
    nickTh.element.getBoundingClientRect = () => ({ width, height: 24, top: 0, left: 0, right: width, bottom: 24 })
    return nickTh
  }

  async function flushSticky() {
    await nextTick()
    await new Promise(resolve => setTimeout(resolve, 20))
    await nextTick()
  }

  it('hidden mount（active=false，nickname width=0）不得把 Rating sticky left 写成有效的 0', async () => {
    const wrapper = mountLeague(makeLeagueBattle())
    await wrapper.setProps({ active: false })
    await flushSticky()
    const ratingTh = wrapper.findAll('th').find(t => t.text().includes('league_rating'))
    expect(ratingTh.attributes('style') || '').not.toContain('left')
  })

  it('hidden → visible：真实 width=132 时 nickname left=0、rating left=132px', async () => {
    const wrapper = mountLeague(makeLeagueBattle())
    await wrapper.setProps({ active: false })
    stubNickWidth(wrapper, 132)
    await wrapper.setProps({ active: true })
    await flushSticky()
    const nickTh = wrapper.findAll('th').find(t => t.text().includes('nickname'))
    const ratingTh = wrapper.findAll('th').find(t => t.text().includes('league_rating'))
    expect(nickTh.attributes('style')).toContain('left: 0px')
    expect(ratingTh.attributes('style')).toContain('left: 132px')
    const stickyT1 = wrapper.findAll('tbody td').filter(td => td.classes().includes('sticky-t1'))
    const stickyT2 = wrapper.findAll('tbody td').filter(td => td.classes().includes('sticky-t2'))
    expect(stickyT1.length).toBeGreaterThan(0)
    expect(stickyT2.length).toBeGreaterThan(0)
  })

  it('重新激活：inactive 时列宽变化、active 后重测到新宽度 148', async () => {
    const wrapper = mountLeague(makeLeagueBattle())
    stubNickWidth(wrapper, 132)
    await flushSticky()
    let ratingTh = wrapper.findAll('th').find(t => t.text().includes('league_rating'))
    expect(ratingTh.attributes('style')).toContain('left: 132px')
    await wrapper.setProps({ active: false })
    stubNickWidth(wrapper, 148)
    await wrapper.setProps({ active: true })
    await flushSticky()
    ratingTh = wrapper.findAll('th').find(t => t.text().includes('league_rating'))
    expect(ratingTh.attributes('style')).toContain('left: 148px')
  })

  it('ResizeObserver：132 → 150 时 sticky offset 更新', async () => {
    const wrapper = mountLeague(makeLeagueBattle())
    stubNickWidth(wrapper, 132)
    await flushSticky()
    let ratingTh = wrapper.findAll('th').find(t => t.text().includes('league_rating'))
    expect(ratingTh.attributes('style')).toContain('left: 132px')
    stubNickWidth(wrapper, 150)
    triggerResizeObservers()
    await flushSticky()
    ratingTh = wrapper.findAll('th').find(t => t.text().includes('league_rating'))
    expect(ratingTh.attributes('style')).toContain('left: 150px')
  })

  it('ResizeObserver width=0：已有有效 150 不得被覆盖成 0', async () => {
    const wrapper = mountLeague(makeLeagueBattle())
    stubNickWidth(wrapper, 150)
    await flushSticky()
    const ratingTh = wrapper.findAll('th').find(t => t.text().includes('league_rating'))
    expect(ratingTh.attributes('style')).toContain('left: 150px')
    stubNickWidth(wrapper, 0)
    triggerResizeObservers()
    await flushSticky()
    expect(ratingTh.attributes('style')).toContain('left: 150px')
  })

  it('emits update-team-name on team name input', async () => {
    const battle = makeLeagueBattle()
    const wrapper = mountLeague(battle)
    const inputs = wrapper.findAll('input.team-name-input')
    expect(inputs.length).toBe(2)
    await inputs[0].setValue('MyTeam')
    const emitted = wrapper.emitted('update-team-name')
    expect(emitted).toBeTruthy()
    expect(emitted[0][0]).toEqual({ arenaId: '111', team: 1, name: 'MyTeam' })
  })

  it('displays override team names from props', () => {
    const battle = makeLeagueBattle()
    const wrapper = mountLeague(battle, leagueCols(), { '111:1': '我的战队' })
    const inputs = wrapper.findAll('input.team-name-input')
    expect(inputs[0].element.value).toBe('我的战队')
  })

  it('emits select-player with accountId on league row click', async () => {
    const wrapper = mountLeague(makeLeagueBattle())
    const rowA = wrapper.findAll('tbody tr').find(r => r.text().includes('A'))
    await rowA.trigger('click')
    const emitted = wrapper.emitted('select-player')
    expect(emitted).toBeTruthy()
    expect(emitted[0][0]).toMatchObject({ scope: 'battle', accountId: 1001, arenaId: '111' })
    expect(emitted[0][0].order).toEqual([1001, 2001])
  })

  it('does not emit select-player in standard (non-league) mode', async () => {
    const wrapper = mountTable(makeBattle([
      { team: 1, accountId: 1001, vehicleId: 7169, cells: { nickname: 'A', damage_dealt: 3000, hit_rate: 50 } }
    ]), makeCols())
    await wrapper.find('tbody tr').trigger('click')
    expect(wrapper.emitted('select-player')).toBeUndefined()
  })

  it('header click sorts but does not open drawer', async () => {
    const wrapper = mountLeague(makeLeagueBattle())
    const th = wrapper.findAll('th').find(t => t.text().includes('league_rating'))
    await th.trigger('click')
    expect(wrapper.emitted('select-player')).toBeUndefined()
  })


  it('leagueMode=true + league=null（Rating-ineligible CW 场）：仍是 CW——点击打开 Drawer、Rating 显示 --、sticky 契约保持', async () => {
    const battle = makeLeagueBattle()
    battle.league = null
    const wrapper = mountLeague(battle, leagueCols())
    const text = wrapper.text()
    expect(text).toContain('league.title')
    expect(text).not.toContain('88.1%')
    expect(text).not.toContain('MVP')
    expect(text).toContain('--')
    const ths = wrapper.findAll('th')
    expect(ths.find(t => t.text().includes('nickname')).classes()).toContain('sticky-col')
    expect(ths.find(t => t.text().includes('league_rating')).classes()).toContain('sticky-col')
    const rowA = wrapper.findAll('tbody tr').find(r => r.text().includes('A'))
    await rowA.trigger('click')
    const emitted = wrapper.emitted('select-player')
    expect(emitted).toBeTruthy()
    expect(emitted[0][0]).toMatchObject({ scope: 'battle', accountId: 1001, arenaId: '111' })
    expect(emitted[0][0].order).toEqual([1001, 2001])
  })

  it('Rating-ineligible 场 Rating 单元格显示 -- 而不是 0（不冒充 0）', async () => {
    const battle = makeLeagueBattle()
    battle.league = null
    battle.players = battle.players.map(p => ({
      ...p, cells: { ...p.cells, league_rating: undefined, league_damage_score: undefined }
    }))
    const wrapper = mountLeague(battle, leagueCols())
    expect(wrapper.text()).not.toMatch(/0 · 0%/)
  })

  it('column reorder（shownCols 变化）→ sticky 重测到新昵称列宽', async () => {
    const wrapper = mountLeague(makeLeagueBattle())
    stubNickWidth(wrapper, 132)
    await flushSticky()
    let ratingTh = wrapper.findAll('th').find(t => t.text().includes('league_rating'))
    expect(ratingTh.attributes('style')).toContain('left: 132px')
    stubNickWidth(wrapper, 148)
    await wrapper.setProps({ shownCols: [...leagueCols()].reverse() })
    await flushSticky()
    ratingTh = wrapper.findAll('th').find(t => t.text().includes('league_rating'))
    expect(ratingTh.attributes('style')).toContain('left: 148px')
  })

  it('窄屏（<768px）联赛表仅冻结首列 nickname，展开到 >=768px 恢复双列冻结', async () => {
    const media = stubMatchMedia(360)
    const wrapper = mountLeague(makeLeagueBattle())
    await flushSticky()
    const ths = wrapper.findAll('th')
    const nickTh = ths.find(t => t.text().includes('nickname'))
    const ratingTh = ths.find(t => t.text().includes('league_rating'))
    expect(nickTh.classes()).toContain('sticky-col')
    expect(nickTh.attributes('style')).toContain('left: 0px')
    expect(ratingTh.classes()).not.toContain('sticky-col')
    expect(ratingTh.attributes('style') || '').not.toContain('left')

    stubNickWidth(wrapper, 128)
    media.resize(1024)
    await flushSticky()
    expect(ratingTh.classes()).toContain('sticky-col')
    expect(ratingTh.attributes('style')).toContain('left: 128px')
    wrapper.unmount()
  })

  it('tablewrap 支持键盘横滚（tabindex=0），scroll-hint 仅在实际横向溢出时显示', async () => {
    const wrapper = mountLeague(makeLeagueBattle())
    const wrap = wrapper.get('.tablewrap')
    expect(wrap.attributes('tabindex')).toBe('0')
    expect(wrap.attributes('role')).toBe('region')
    expect(wrapper.find('.scroll-hint').exists()).toBe(false)
    expect(wrap.attributes('aria-describedby')).toBeUndefined()

    Object.defineProperty(wrap.element, 'clientWidth', { value: 360, configurable: true })
    Object.defineProperty(wrap.element, 'scrollWidth', { value: 780, configurable: true })
    triggerResizeObservers()
    await nextTick()
    const hint = wrapper.get('.scroll-hint')
    expect(wrap.attributes('aria-describedby')).toBe(hint.attributes('id'))
    wrapper.unmount()
  })
})

describe('BattleTable selected row highlight', () => {
  function selectedRows(wrapper) {
    return wrapper.findAll('tbody tr').filter(r => r.classes().includes('selected'))
  }

  it('Battle scope 双匹配（arenaId + accountId）才 highlight；按 accountId 而非 row index', () => {
    const wrapper = mountLeague(makeLeagueBattle(), leagueCols(), {}, {
      selectedAccountId: 2001,
      selectedArenaId: '111',
    })
    const rows = wrapper.findAll('tbody tr')
    expect(rows[0].classes()).not.toContain('selected')
    expect(rows[1].classes()).toContain('selected')
  })

  it('arenaId 不匹配（另一场）→ 无 highlight（禁止跨场误亮）', () => {
    const wrapper = mountLeague(makeLeagueBattle(), leagueCols(), {}, {
      selectedAccountId: 1001,
      selectedArenaId: '999',
    })
    expect(selectedRows(wrapper).length).toBe(0)
  })

  it('selected props 为 null（Drawer 关闭）→ 清除 highlight', () => {
    const wrapper = mountLeague(makeLeagueBattle())
    expect(selectedRows(wrapper).length).toBe(0)
  })

  it('Standard（非 leagueMode）→ 即使传 props 也不 highlight', () => {
    const battle = makeBattle([
      { team: 1, accountId: 1001, vehicleId: 7169, cells: { nickname: 'A', damage_dealt: 3000 } },
    ])
    battle.arenaId = '111'
    const wrapper = mount(BattleTable, {
      props: {
        battle,
        shownCols: makeCols(),
        leagueMode: false,
        selectedAccountId: 1001,
        selectedArenaId: '111',
      },
      global: { mocks: { $t: key => key } },
    })
    expect(selectedRows(wrapper).length).toBe(0)
  })
})

describe('BattleTable 卡片模式（手机）', () => {
  it('卡片：昵称为标题、总 Rating 在头部、其余可见列进指标区；表格保留在 DOM 里但隐藏', () => {
    const wrapper = mountLeague(makeLeagueBattle(), undefined, undefined, { layout: 'cards' })
    const cards = wrapper.findAll('[data-testid="player-card"]')
    expect(cards).toHaveLength(2)
    expect(cards[0].find('.card-title').text()).toBe('A')
    expect(cards[0].find('.card-primary').text()).toContain('player_labels.league_rating')
    expect(cards[0].find('.card-primary').text()).toContain('league.mvp')
    const metricKeys = cards[0].findAll('.card-metric dt').map(dt => dt.text())
    expect(metricKeys).toEqual(['player_labels.league_damage_score', 'player_labels.damage_dealt'])
    expect(wrapper.find('.tablewrap').element.style.display).toBe('none')
  })

  it('排序控件与表格共用排序状态；点击卡片打开玩家详情（同表格行）', async () => {
    const wrapper = mountLeague(makeLeagueBattle(), undefined, undefined, { layout: 'cards' })
    const select = wrapper.get('[data-testid="player-cards-sort"]')
    await select.setValue('damage_dealt')
    await wrapper.get('[data-testid="player-cards-sort-dir"]').trigger('click')
    const titles = wrapper.findAll('.card-title').map(n => n.text())
    const tableOrder = wrapper.findAll('tbody tr').map(r => r.findAll('td')[0].text())
    expect(titles).toEqual(tableOrder)

    await wrapper.findAll('[data-testid="player-card"]').find(c => c.text().includes('B')).trigger('click')
    expect(wrapper.emitted('select-player')[0][0]).toMatchObject({ scope: 'battle', accountId: 2001 })
  })

  it('普通（非 League）批次卡片不可点击', () => {
    const wrapper = mount(BattleTable, {
      props: { battle: makeBattle([{ team: 1, accountId: 1, cells: { nickname: 'A', damage_dealt: 1 } }]), shownCols: makeCols(), layout: 'cards' },
      global: { mocks: { $t: key => key } },
    })
    expect(wrapper.get('[data-testid="player-card"]').element.tagName).toBe('DIV')
  })
})

it('shows the dedicated mark beside tank identity in desktop rows and mobile cards', async () => {
  const wrapper = mountTable(makeBattle([{ team: 1, accountId: 7, cells: { nickname: 'You', tank_name: 'Maus', gun_marks: 2 } }]), [{ key: 'tank_name', num: false }])
  expect(wrapper.get('td [data-gun-marks]').attributes('data-gun-marks')).toBe('2')
  await wrapper.setProps({ layout: 'cards' })
  expect(wrapper.get('.card-subtitle [data-gun-marks]').attributes('data-gun-marks')).toBe('2')
  await wrapper.setProps({ battle: makeBattle([{ team: 1, accountId: 8, cells: { nickname: 'Other', tank_name: 'Tiger' } }]) })
  expect(wrapper.find('.card-subtitle [data-gun-marks]').exists()).toBe(false)
  wrapper.unmount()
})
