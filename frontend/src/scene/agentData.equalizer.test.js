// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { shotViewerQuery, storeShotsForViewer } from './agentData.js'

vi.mock('./assetProvider.js', () => ({
  assetProvider: { configured: () => false, json: vi.fn(async () => ({ configs: [] })) },
}))

describe('并驾齐驱射击交接（模式 → 装甲查看器 equalize）', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
  })

  it('快照携带 equalizer token 的战斗模式时，URL 自动开启 equalize', async () => {
    storeShotsForViewer([{ index: 1 }], { gameMode: 'pure_equalizer' })
    const query = await shotViewerQuery({ index: 1, shooter_tank_id: 101, target_tank_id: 202 })
    expect(query).toMatchObject({ view: 'agent-armor', equalize: '1' })
  })

  it('普通模式、空模式或无快照时不写 equalize（fail-closed）', async () => {
    storeShotsForViewer([{ index: 1 }], { gameMode: 'regular' })
    expect(await shotViewerQuery({ index: 1, shooter_tank_id: 101, target_tank_id: 202 }))
      .not.toHaveProperty('equalize')
    storeShotsForViewer([{ index: 1 }], {})
    expect(await shotViewerQuery({ index: 1, shooter_tank_id: 101, target_tank_id: 202 }))
      .not.toHaveProperty('equalize')
    localStorage.clear()
    sessionStorage.clear()
    expect(await shotViewerQuery({ index: 1, shooter_tank_id: 101, target_tank_id: 202 }))
      .not.toHaveProperty('equalize')
  })
})