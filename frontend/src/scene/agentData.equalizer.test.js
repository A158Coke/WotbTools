// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { shotViewerQuery, storeShotsForViewer } from './agentData.js'

const mocks = vi.hoisted(() => ({ json: vi.fn() }))
vi.mock('./assetProvider.js', () => ({
  assetProvider: { configured: () => false, json: mocks.json },
}))

describe('并驾齐驱射击交接（模式 → 装甲查看器 equalize）', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    mocks.json.mockReset()
    mocks.json.mockImplementation(async () => ({ configs: [] }))
  })

  it('调用方传入 equalizer token 的战斗模式时，URL 自动开启 equalize', async () => {
    const query = await shotViewerQuery({
      index: 1, shooter_tank_id: 101, target_tank_id: 202, gameMode: 'pure_equalizer',
    })
    expect(query).toMatchObject({ view: 'agent-armor', equalize: '1' })
  })

  it('普通模式、空模式或未传模式时不写 equalize（fail-closed）', async () => {
    for (const gameMode of ['regular', '', null, undefined]) {
      const query = await shotViewerQuery({
        index: 1, shooter_tank_id: 101, target_tank_id: 202, gameMode,
      })
      expect(query).not.toHaveProperty('equalize')
    }
  })

  it('车型数据挂起期间其他标签页覆盖共享快照，不改变本次回放的判定', async () => {
    let release = () => {}
    mocks.json.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
    const pending = shotViewerQuery({
      index: 1, shooter_tank_id: 101, target_tank_id: 202, shell_id: 42, gameMode: 'regular',
    })
    // 另一标签页此刻打开了一场并驾齐驱射击并覆盖了跨标签页共享键。
    storeShotsForViewer([{ index: 1 }], { gameMode: 'pure_equalizer' })
    release({ configs: [] })
    expect(await pending).not.toHaveProperty('equalize')
  })

  it('反向：调用方是并驾齐驱时，共享快照被普通模式覆盖仍保留 equalize', async () => {
    let release = () => {}
    mocks.json.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
    const pending = shotViewerQuery({
      index: 1, shooter_tank_id: 101, target_tank_id: 202, shell_id: 42, gameMode: 'pure_equalizer',
    })
    storeShotsForViewer([{ index: 1 }], { gameMode: 'regular' })
    release({ configs: [] })
    expect(await pending).toMatchObject({ equalize: '1' })
  })
})