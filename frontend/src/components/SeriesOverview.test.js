// @vitest-environment happy-dom

import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import SeriesOverview from './SeriesOverview.vue'
import { buildSeriesOverview } from '../utils/replaySeries.js'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key, values) => (values ? `${key}:${Object.values(values).join(',')}` : key), locale: { value: 'en' } }),
}))

function cwResp() {
  const battles = [1, 2, 1].map((winnerTeam, i) => ({ sourceId: `r${i}`, arenaId: `a${i}`, mapName: null, durationS: 300, winnerTeam, players: [] }))
  return {
    leagueMode: true,
    battles,
    league: {
      teamSummaries: [
        { teamKey: 'clan:CHRD', autoName: 'CHRD', arenaTeams: ['a0:1', 'a1:1', 'a2:1'] },
        { teamKey: 'clan:TOP', autoName: 'TOP', arenaTeams: ['a0:2', 'a1:2', 'a2:2'] },
      ],
    },
  }
}

describe('SeriesOverview', () => {
  it('两支战队时显示比分（领先方在前），逐场条标明胜方', () => {
    const wrapper = mount(SeriesOverview, { props: { series: buildSeriesOverview(cwResp()) } })
    expect(wrapper.get('[data-testid="series-score"]').text().replace(/\s+/g, '')).toBe('CHRD2:1TOP')
    const battles = wrapper.findAll('[data-testid="series-battle"]')
    expect(battles).toHaveLength(3)
    expect(battles[1].text()).toContain('workspace.series_winner:TOP')
    expect(battles[0].classes()).toContain('is-lead')
    expect(battles[1].classes()).toContain('is-trail')
  })

  it('普通批次没有比分；点击逐场条发出 sourceId', async () => {
    const series = buildSeriesOverview({ leagueMode: false, battles: [{ sourceId: 'r0', winnerTeam: 2 }, { sourceId: 'r1', winnerTeam: null }] })
    const wrapper = mount(SeriesOverview, { props: { series } })
    expect(wrapper.find('[data-testid="series-score"]').exists()).toBe(false)
    const battles = wrapper.findAll('[data-testid="series-battle"]')
    expect(battles[0].text()).toContain('workspace.series_team_winner:2')
    expect(battles[1].text()).toContain('workspace.series_unknown_winner')
    await battles[1].trigger('click')
    expect(wrapper.emitted('select-battle')).toEqual([['r1']])
    expect(wrapper.find('[data-testid="series-key-moment"]').exists()).toBe(false)
  })

  it('筛选和排序以 sourceId 标识行，独立动作返回焦点；整批替换重置条件', async () => {
    const matches = '[data-testid="series-key-moment"]'
    const sameName = 'same.wotbreplay'
    const recorder = { accountId: 18, tankId: 12, tankName: 'Tank', damage: 0, survived: false, survivalSeconds: 60, singleLife: true }
    const series = buildSeriesOverview({ battles: [
      { sourceId: 'r0', sourceName: sameName, recorder },
      { sourceId: 'r2', sourceName: sameName, recorder: { ...recorder, accountId: 21, damage: 400 } },
    ] })
    const wrapper = mount(SeriesOverview, { attachTo: document.body, props: {
      series, keyMomentBatchId: 0, selectedSourceId: 'r0',
    } })
    const minDamage = wrapper.get('[data-testid="series-min-damage"]')
    const sort = wrapper.get('[data-testid="series-sort"]')
    const ids = () => wrapper.findAll(matches).map(node => node.attributes('data-source-id'))
    expect(ids()).toEqual(['r0', 'r2'])
    expect(wrapper.find('[data-testid="series-battle"][data-source-id="r0"]').attributes('aria-current')).toBe('true')
    await sort.setValue('damage-desc')
    expect(ids()).toEqual(['r2', 'r0'])
    await minDamage.setValue('200')
    expect(ids()).toEqual(['r2'])
    await wrapper.get(matches).trigger('click')
    expect(wrapper.emitted('open-key-moment')).toEqual([[{ sourceId: 'r2', accountId: 21 }]])
    expect(wrapper.emitted('select-battle')).toBeUndefined()
    expect(wrapper.vm.focusKeyMoment('r2')).toBe(true)
    expect(document.activeElement).toBe(wrapper.get(matches).element)
    wrapper.vm.focusKeyMoment(null)
    expect(document.activeElement).toBe(wrapper.get('h3').element)
    await minDamage.setValue('-1')
    expect(minDamage.attributes('aria-invalid')).toBe('true')
    expect(ids()).toEqual([])
    expect(wrapper.find('[data-testid="series-no-results"]').exists()).toBe(false)
    await minDamage.setValue('401')
    expect(wrapper.find('[data-testid="series-no-results"]').exists()).toBe(true)
    await wrapper.get('[data-testid="series-clear-filters"]').trigger('click')
    expect(ids()).toEqual(['r2', 'r0'])
    await wrapper.setProps({ keyMomentBatchId: 1 })
    expect(ids()).toEqual(['r0', 'r2'])
    wrapper.unmount()
  })
})
