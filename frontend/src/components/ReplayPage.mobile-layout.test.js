// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { computed, ref } from 'vue'
import { NAVIGATE_VIEW_KEY } from '../shared/navigation.js'
import { DIALOG_INLINE_KEY } from '../shared/dialog.js'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ locale: ref('zh'), t: (k) => k, te: () => false }),
}))

import ReplayPage from './ReplayPage.vue'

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

function makeBattleResp() {
  return {
    leagueMode: true,
    duplicates: [],
    failures: [],
    playerColumns: [
      { key: 'nickname', num: false },
      { key: 'league_rating', num: true },
      { key: 'clan', num: false },
      { key: 'tank_name', num: false },
      { key: 'damage_dealt', num: true },
      { key: 'kills', num: true },
    ],
    aggregateColumns: [
      { key: 'nickname', num: false },
      { key: 'clan', num: false },
      { key: 'battles', num: true },
      { key: 'damage_avg', num: true },
    ],
    aggregate: [
      { team: 1, accountId: 1001, cells: { nickname: 'Alpha', clan: 'AAA', battles: 2, damage_avg: 3100 } },
    ],
    battles: [
      {
        arenaId: '111',
        sourceId: 'b0',
        mapName: 'Lagoon',
        durationS: 300,
        winnerTeam: 1,
        players: [
          {
            team: 1,
            accountId: 1001,
            vehicleId: 7169,
            cells: {
              nickname: 'Alpha',
              league_rating: 927.4,
              clan: 'AAA',
              tank_name: 'IS-7',
              damage_dealt: 3450,
              kills: 3,
            },
          },
        ],
        league: {
          mvpNickname: 'Alpha',
          mvpAccountId: 1001,
          team1BestNickname: 'Alpha',
          team1BestAccountId: 1001,
          team2BestNickname: '',
          team2BestAccountId: null,
          team1: { team: 1, teamKey: 'clan:AAA', teamRating: 927.4, autoName: 'AAA' },
          team2: { team: 2, teamKey: 'clan:BBB', teamRating: 700.0, autoName: 'BBB' },
        },
      },
    ],
    league: {
      mode: 'LEAGUE_RATING',
      columns: [{ key: 'league_rating', max: 1000, fixed: true }],
      playerSummaries: [
        { accountId: 1001, nickname: 'Alpha', clan: 'AAA', ratedBattles: 2, rating: 927.4, observedMean: 927.4, dimensionMeans: [300, 50, 50, 100, 30, 50, 50], wins: 2 },
      ],
      playerSummaryColumns: [
        { key: 'nickname', num: false },
        { key: 'league_rating', num: true },
        { key: 'clan', num: false },
        { key: 'battles', num: true },
        { key: 'damage_avg', num: true },
      ],
      teamSummaries: [],
      teamSummaryColumns: [],
      failures: [],
    },
  }
}

const media = stubMatchMedia(360)

async function mountReplayAtWidth(width, activeTabValue = 'b0') {
  media.resize(width)
  const resp = ref(makeBattleResp())
  const activeTab = ref(activeTabValue)
  const replayContext = {
    files: ref([]),
    loading: ref(false),
    error: ref(''),
    resp,
    activeTab,
    aggStats: computed(() => null),
    selectionRevision: ref(0),
    playerCols: computed(() => resp.value.playerColumns),
    aggCols: computed(() => resp.value.aggregateColumns),
    exportExcel: vi.fn(async () => {}),
  }
  const wrapper = mount(ReplayPage, {
    props: { replayContext },
    global: {
      mocks: { $t: (k) => k },
      provide: {
        [NAVIGATE_VIEW_KEY]: vi.fn(),
        [DIALOG_INLINE_KEY]: true,
      },
      stubs: {
        ColumnPicker: true,
        PlayerDetailDrawer: true,
      },
    },
  })
  await flushPromises()
  return wrapper
}

describe('ReplayPage 手机端紧凑表格优先 + 可选卡片视图', () => {
  it('360px 手机端默认表格优先（表格按钮在前且选中），切到卡片视图完整保留全部字段', async () => {
    const wrapper = await mountReplayAtWidth(360, 'b0')
    const layoutGroup = wrapper.get('[data-testid="data-layout"]')
    const radios = layoutGroup.findAll('[role="radio"]')
    expect(radios.map((el) => el.attributes('data-testid'))).toEqual([
      'data-layout-table',
      'data-layout-cards',
    ])
    expect(radios[0].attributes('aria-checked')).toBe('true')
    expect(radios[1].attributes('aria-checked')).toBe('false')

    // 默认直接展示紧凑表格，不渲染卡片列表
    expect(wrapper.find('[data-testid="player-card"]').exists()).toBe(false)
    const battleTable = wrapper.get('table.league-table')
    const battleWrap = battleTable.element.closest('.tablewrap')
    expect(battleWrap.style.display).not.toBe('none')
    expect(battleWrap.getAttribute('tabindex')).toBe('0')

    // 切换到卡片视图，单场与汇总两处卡片均完整保留全部字段
    await wrapper.get('[data-testid="data-layout-cards"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="data-layout-cards"]').attributes('aria-checked')).toBe('true')
    const cards = wrapper.findAll('[data-testid="player-card"]')
    expect(cards.length).toBe(2)
    expect(cards[0].text()).toContain('Alpha')
    expect(cards[0].text()).toContain('927.4')
    expect(cards[0].text()).toContain('3100')
    expect(cards[1].text()).toContain('Alpha')
    expect(cards[1].text()).toContain('AAA')
    expect(cards[1].text()).toContain('IS-7')
    expect(cards[1].text()).toContain('927.4')
    expect(cards[1].text()).toContain('3450')
    expect(cards[1].text()).toContain('3')
    expect(battleWrap.style.display).toBe('none')

    // 切回表格视图恢复显示
    await wrapper.get('[data-testid="data-layout-table"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="player-card"]').exists()).toBe(false)
    expect(battleWrap.style.display).not.toBe('none')
    wrapper.unmount()
  })

  it('桌面端（>=768px）隐藏布局切换器并保持表格视图', async () => {
    const wrapper = await mountReplayAtWidth(1280, 'b0')
    expect(wrapper.find('[data-testid="data-layout"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="player-card"]').exists()).toBe(false)
    const battleWrap = wrapper.get('table.league-table').element.closest('.tablewrap')
    expect(battleWrap.style.display).not.toBe('none')
    wrapper.unmount()
  })
})
