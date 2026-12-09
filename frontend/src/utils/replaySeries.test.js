import { describe, expect, it } from 'vitest'
import { battleWinnerText, buildSeriesOverview, filterSeriesBattles, replayCollectionRows } from './replaySeries.js'

function battle(i, winnerTeam, extra = {}) {
  return { sourceId: `r${i}`, arenaId: `a${i}`, mapName: `map_${i}`, durationS: 300 + i, startTime: 1_700_000_000 + i, winnerTeam, players: [], ...extra }
}

function cwResp(battles, teamSummaries) {
  return { leagueMode: true, battles, league: { teamSummaries } }
}

describe('buildSeriesOverview', () => {
  it('两支稳定战队：按逐场胜方计系列赛比分，胜多者在前', () => {
    const resp = cwResp(
      [battle(0, 1), battle(1, 2), battle(2, 1), battle(3, 1)],
      [
        { teamKey: 'clan:TOP', autoName: 'TOP', arenaTeams: ['a0:2', 'a1:2', 'a2:2', 'a3:2'] },
        { teamKey: 'clan:CHRD', autoName: 'CHRD', arenaTeams: ['a0:1', 'a1:1', 'a2:1', 'a3:1'] },
      ],
    )
    const series = buildSeriesOverview(resp)
    expect(series.teams).toEqual([
      { key: 'clan:CHRD', name: 'CHRD', wins: 3 },
      { key: 'clan:TOP', name: 'TOP', wins: 1 },
    ])
    expect(series.unresolved).toBe(0)
    expect(series.battles.map(b => b.winnerName)).toEqual(['CHRD', 'TOP', 'CHRD', 'CHRD'])
  })

  it('批次覆盖名优先于自动名', () => {
    const resp = cwResp([battle(0, 1)], [
      { teamKey: 'clan:A', autoName: 'A', arenaTeams: ['a0:1'] },
      { teamKey: 'clan:B', autoName: 'B', arenaTeams: ['a0:2'] },
    ])
    const series = buildSeriesOverview(resp, { 'clan:A': '甲队' })
    expect(series.teams[0].name).toBe('甲队')
    expect(series.battles[0].winnerName).toBe('甲队')
  })

  it('不可评分场次（不在 arenaTeams 中）不计入比分，单独计为 unresolved', () => {
    const resp = cwResp([battle(0, 1), battle(1, 1)], [
      { teamKey: 'clan:A', autoName: 'A', arenaTeams: ['a0:1'] },
      { teamKey: 'clan:B', autoName: 'B', arenaTeams: ['a0:2'] },
    ])
    const series = buildSeriesOverview(resp)
    expect(series.teams.map(t => t.wins)).toEqual([1, 0])
    expect(series.unresolved).toBe(1)
    expect(series.battles[1]).toMatchObject({ winnerTeam: 1, winnerKey: null, winnerName: null })
  })

  it('存在 arenaId:team 兜底键或不是两支队伍时不推算系列赛', () => {
    const fallback = cwResp([battle(0, 1)], [
      { teamKey: 'clan:A', autoName: 'A', arenaTeams: ['a0:1'] },
      { teamKey: 'a0:2', autoName: null, arenaTeams: ['a0:2'] },
    ])
    expect(buildSeriesOverview(fallback).teams).toBeNull()

    const three = cwResp([battle(0, 1)], [
      { teamKey: 'clan:A', arenaTeams: [] }, { teamKey: 'clan:B', arenaTeams: [] }, { teamKey: 'clan:C', arenaTeams: [] },
    ])
    expect(buildSeriesOverview(three).teams).toBeNull()
  })

  it('普通批次：只有逐场结果，没有系列赛；未知胜方为 null', () => {
    const series = buildSeriesOverview({ leagueMode: false, battles: [battle(0, 2), battle(1, null), battle(2, 0)] })
    expect(series.teams).toBeNull()
    expect(series.unresolved).toBe(0)
    expect(series.battles.map(b => b.winnerTeam)).toEqual([2, null, null])
    expect(series.battles[0]).toMatchObject({ sourceId: 'r0', index: 0, mapName: 'map_0', durationS: 300 })
  })

  it('空结果', () => {
    expect(buildSeriesOverview(null)).toEqual({ teams: null, unresolved: 0, battles: [] })
  })
})

describe('battlePickerOptions', () => {
  it('每项：第 N 场 · 地图；meta = 胜方 · 时间；可按文件名检索', async () => {
    const { battlePickerOptions } = await import('./replaySeries.js')
    const series = buildSeriesOverview({ leagueMode: false, battles: [battle(0, 1, { sourceName: 'a.wotbreplay' }), battle(1, null, { startTime: null })] })
    const t = (key, params) => `${key}${params ? JSON.stringify(params) : ''}`
    const options = battlePickerOptions(series, { t, locale: 'zh', mapLabel: m => `M(${m})`, formatTime: () => '10-01 20:31' })
    expect(options[0]).toEqual({
      value: 'r0',
      label: 'workspace.battle_n{"n":1} · M(map_0)',
      meta: 'workspace.series_team_winner{"team":1} · 10-01 20:31',
      search: 'a.wotbreplay map_0',
    })
    expect(options[1].meta).toBe('workspace.series_unknown_winner')
  })
})

describe('filterSeriesBattles', () => {
  const recorder = { accountId: 45, tankId: 42, tankName: 'LT', damage: 0, survived: false, survivalSeconds: 60, singleLife: true }
  const rows = buildSeriesOverview({ battles: [
    battle(0, 1, { mapName: 'rift', recorder }),
    battle(1, 1, { mapName: 'rift', recorder: { ...recorder, damage: null } }),
    battle(2, 1, { mapName: 'rift', recorder: { ...recorder, survived: true, damage: 200 } }),
    battle(3, 1, { mapName: 'rift', recorder: { ...recorder, singleLife: false, damage: 300 } }),
    battle(4, 1, { mapName: 'rift', recorder: { ...recorder, survivalSeconds: null } }),
    battle(5, 1, { mapName: 'lagoon', recorder }),
    battle(6, 1, { mapName: 'rift', recorder: { ...recorder, tankId: 43 } }),
    battle(7, 1, { mapName: 'rift' }),
  ] }).battles
  const defaults = { tank: '', map: '', minDamage: null, earlyDeath: null, sort: 'import' }
  const ids = (overrides) => filterSeriesBattles(rows, { ...defaults, ...overrides }).map(row => row.sourceId)

  it('按稳定 ID 取交集，边界秒与真实零伤害匹配，缺值、存活及非单命不匹配', () => {
    const criteria = { tank: '42', map: 'rift', minDamage: 0, earlyDeath: 60 }
    expect(ids(criteria)).toEqual(['r0'])
    expect(ids({ ...criteria, earlyDeath: 59 })).toEqual([])
    expect(ids({ ...criteria, minDamage: null })).toEqual(['r0', 'r1'])
    expect(ids({ map: 'rift' })).toContain('r7')
  })

  it('双向排序都把未知放在最后，同值使用导入顺序，原列表不变', () => {
    expect(ids({ sort: 'damage-desc' })).toEqual(['r3', 'r2', 'r0', 'r4', 'r5', 'r6', 'r1', 'r7'])
    expect(ids({ sort: 'damage-asc' })).toEqual(['r0', 'r4', 'r5', 'r6', 'r2', 'r3', 'r1', 'r7'])
    expect(ids({ sort: 'survival-asc' })).toEqual(['r0', 'r1', 'r2', 'r3', 'r5', 'r6', 'r4', 'r7'])
    expect(rows.map(row => row.sourceId)).toEqual(['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7'])
  })
})

describe('buildSeriesOverview：平局与单场改名', () => {
  const teams = [
    { teamKey: 'clan:A', autoName: 'A', arenaTeams: ['a0:1', 'a1:1'] },
    { teamKey: 'clan:B', autoName: 'B', arenaTeams: ['a0:2', 'a1:2'] },
  ]
  it('平局（winnerTeam=null）不计入「未能归属」', () => {
    const series = buildSeriesOverview(cwResp([battle(0, 1), battle(1, null)], teams))
    expect(series.unresolved).toBe(0)
    expect(series.battles[1].winnerName).toBeNull()
  })
  it('单场改过的队名优先', () => {
    const series = buildSeriesOverview(cwResp([battle(0, 1)], teams), { 'clan:A': '甲' }, { 'a0:1': '本场甲' })
    expect(series.battles[0].winnerName).toBe('本场甲')
  })
})

describe('平局与胜负未知', () => {
  const t = key => key
  const text = battle => battleWinnerText(buildSeriesOverview({ battles: [{ sourceId: 'r0', winnerTeam: null, ...battle }] }).battles[0], t)

  it('有结算但无胜方是平局', () => {
    expect(text({ draw: true })).toBe('workspace.series_draw')
  })

  it('没有结算才是胜负未知', () => {
    expect(text({ draw: false })).toBe('workspace.series_unknown_winner')
  })

  it('有胜方时不显示平局', () => {
    expect(text({ winnerTeam: 2, draw: true })).toBe('workspace.series_team_winner')
  })
})

describe('replayCollectionRows', () => {
  const file = name => new File(['x'], name, { lastModified: 1 })
  const options = [
    { value: 'r0', label: '第 1 场 · 绝望堡垒', meta: 'RFOUR 胜 · 10/02 15:47', search: 'a.wotbreplay' },
    { value: 'r2', label: '第 2 场 · 马利诺夫卡', meta: '队伍 1 胜', search: 'c.wotbreplay' },
  ]

  it('leads with the battle, keeps the file name for tooltip and search, marks only the current row', () => {
    const rows = replayCollectionRows([file('a.wotbreplay'), file('b.wotbreplay'), file('c.wotbreplay')], options,
      { failures: [['b.wotbreplay', 'broken']], duplicates: [] }, { currentSourceId: 'r2' })
    expect(rows[0]).toMatchObject({ status: 'ready', title: '第 1 场 · 绝望堡垒', meta: 'RFOUR 胜 · 10/02 15:47', fileName: 'a.wotbreplay', current: false })
    expect(rows[0].search).toContain('a.wotbreplay')
    expect(rows[1]).toMatchObject({ status: 'failed', title: 'b.wotbreplay' })
    expect(rows[2]).toMatchObject({ status: 'ready', current: true })
  })

  it('tells duplicates, league conflicts and files still loading apart', () => {
    const files = ['dup', 'conflict', 'new', 'lost'].map(name => file(`${name}.wotbreplay`))
    const resp = { failures: [], duplicates: [['dup.wotbreplay', 'arena']], league: { failures: [{ fileName: 'conflict.wotbreplay' }] } }
    expect(replayCollectionRows(files, [], resp, { parsing: true }).map(row => row.status)).toEqual(['duplicate', 'excluded', 'loading', 'loading'])
    expect(replayCollectionRows(files, [], resp).map(row => row.status)).toEqual(['duplicate', 'excluded', 'failed', 'failed'])
  })
})
