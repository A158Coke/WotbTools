import { describe, expect, it, vi } from 'vitest'
import { loadTankIconCrops, shotViewerQuery, fetchShotTankData } from './agentData.js'
import { assetProvider } from './assetProvider.js'

vi.mock('./assetProvider.js', () => ({
  assetProvider: { json: vi.fn(async (path) => {
    if (path === '/tank/101.json') {
      return { configs: [{ pitch_limits: { max: 15, min: -7 }, shell_global_ids: [13, 42] }, { shell_global_ids: [42, 91] }] }
    }
    throw new Error(`asset ${path}: HTTP 404`)
  }) },
}))

it('shares pending crops, retries on the next mount after failure and caches success', async () => {
  const icons = { 1: { w: 90 } }
  assetProvider.json.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ icons })
  const first = loadTankIconCrops()
  expect(loadTankIconCrops()).toBe(first)
  expect(await first).toBeNull()
  expect(await loadTankIconCrops()).toEqual(icons)
  expect(await loadTankIconCrops()).toEqual(icons)
  expect(assetProvider.json).toHaveBeenCalledTimes(2)
})

describe('fetchShotTankData（包内 tank/{id}.json 的紧凑投影）', () => {
  it('只保留射击链所需字段（config 顺序 + pitch_limits + shell_global_ids）', async () => {
    expect(await fetchShotTankData(101)).toEqual({
      configs: [{ pitch_limits: { max: 15, min: -7 }, shell_global_ids: [13, 42] }, { shell_global_ids: [42, 91] }],
    })
  })
  it('缺车按 assetProvider 的 404 如实拒绝（不静默造数据）', async () => {
    await expect(fetchShotTankData('not-a-tank')).rejects.toThrow('HTTP 404')
  })
})

describe('shot viewer mounted-config handoff', () => {
  it('keeps the mounted gun and shell index together', async () => {
    expect(await shotViewerQuery({ index: 6, shooter_tank_id: 101, target_tank_id: 202, shell_id: 42, shooter_config_idx: 0, target_config_idx: 3 }))
      .toEqual({ view: 'agent-armor', shot: '6', shooter: '101', tank: '202', scfg: '0', config: '3', shell: '1', world: '1', heatmap: '1' })
  })
  it('opens the terrain trajectory when explosion feedback has a vehicle and no armor segment', async () => {
    const blast = { index: 10, shooter_tank_id: 101, target_tank_id: 202, target_eid: 52, shell_id: 42,
      shooter_config_idx: 0, target_config_idx: 3, terrain_impact: { impact_point: [0, 0, 0] }, hit_flags: 0xc000 }
    expect(await shotViewerQuery(blast)).toMatchObject({ tank: '101', config: '0', shell: '1' })
    expect(await shotViewerQuery({ ...blast, hit_token: '56ff185be70c' }))
      .toMatchObject({ tank: '202', config: '3', shell: '1' })
  })
  it('leaves the replay configuration unresolved when multiple guns share the shell', async () => {
    const query = await shotViewerQuery({ index: 8, shooter_tank_id: 101, target_tank_id: 202, shell_id: 42 })
    expect(query).not.toHaveProperty('scfg')
    expect(query).not.toHaveProperty('shell')
  })
  it('uses the shooter configuration for both panes of a targetless replay without a shell ID', async () => {
    expect(await shotViewerQuery({ index: 7, shooter_tank_id: 101, shooter_config_idx: 0 }))
      .toMatchObject({ tank: '101', shooter: '101', config: '0', scfg: '0' })
  })
  it('keeps the reported shooter configuration when another gun carries the reported shell', async () => {
    const query = await shotViewerQuery({ index: 7, shooter_tank_id: 101, shooter_config_idx: 0, shell_id: 91 })
    expect(query).toMatchObject({ config: '0', scfg: '0' })
    expect(query).not.toHaveProperty('shell')
  })
  it('only uses recorder slot fallback and does not invent unknown data', async () => {
    const base = { index: 9, shooter_tank_id: 999, shell_id: 123, shell_slot: 2 }
    const author = await shotViewerQuery({ ...base, is_author: true })
    expect(author.shell).toBe('2'); expect(author.tank).toBe('999'); expect(author).not.toHaveProperty('scfg')
    expect(await shotViewerQuery(base)).not.toHaveProperty('shell'); expect(await shotViewerQuery({ index: 10 })).toBeNull()
  })
})

describe('shotBallisticLength（射击复现交战距离 = 服务器解码弹道长度）', () => {
  it('直线弹：ball_a → ball_b 直线距离', async () => {
    const { shotBallisticLength } = await import('./agentData.js')
    expect(shotBallisticLength({ ball_a: [0, 0, 0], ball_b: [0, 0, 300] })).toBeCloseTo(300, 6)
  })
  it('跳弹链：via 各段逐段计入（折线总长 > 直线）', async () => {
    const { shotBallisticLength } = await import('./agentData.js')
    const len = shotBallisticLength({ ball_a: [0, 0, 0], via: [[0, 0, 100], [0, 0, 150]], ball_b: [100, 0, 150] })
    expect(len).toBeCloseTo(100 + 50 + 100, 6)
  })
  it('字段缺失/非法：返回 0（调用方回退相机距离）', async () => {
    const { shotBallisticLength } = await import('./agentData.js')
    expect(shotBallisticLength(null)).toBe(0)
    expect(shotBallisticLength({})).toBe(0)
    expect(shotBallisticLength({ ball_a: [0, 0, 0] })).toBe(0)
    expect(shotBallisticLength({ ball_a: [0, 0, 0], ball_b: [0, NaN, 1] })).toBe(0)
    expect(shotBallisticLength({ ball_a: [0, 0, 0], via: [[1, 2]], ball_b: [0, 0, 1] })).toBe(0)
  })
})
