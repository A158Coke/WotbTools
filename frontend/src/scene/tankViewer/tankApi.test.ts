import { describe, expect, it, vi } from 'vitest'
import { createTankApi } from './tankApi.ts'
import type { Host } from '../tankViewer.js'

function createHost() {
  const dl = {
    canPick: vi.fn(() => true),
    selectTank: vi.fn(() => true),
    applyConfig: vi.fn(),
    setConfigUiVisible: vi.fn(),
    setShellUiVisible: vi.fn(),
  }
  const eqs = {
    setPitchDeviceBonus: vi.fn(),
    setPitchDeviceAvailable: vi.fn(),
  }
  const S: Record<string, any> = {
    dl,
    eqs,
    appearance: { select: vi.fn(async () => ({})), show: vi.fn() },
    penetrationMode: false,
    destroy: vi.fn(),
    retry: vi.fn(),
    isContextLost: vi.fn(() => false),
    setCameraPreset: vi.fn(),
    setDistance: vi.fn(),
    setShell: vi.fn(),
    setShooterConfig: vi.fn(),
    setEquipmentOverride: vi.fn(),
    tc: { markTrajInfoDirty: vi.fn(), updateTrajInfoPos: vi.fn() },
  }
  S.setPenetrationMode = vi.fn((on: boolean) => { S.penetrationMode = on })
  return { S: S as unknown as Host, dl, eqs }
}

describe('createTankApi', () => {
  it('闭包 API 只转发调用方实参，不注入宿主对象', () => {
    const { S, dl, eqs } = createHost()
    const api = createTankApi(S)

    expect(api.selectTank('target', 9002)).toBe(true)
    expect(dl.selectTank).toHaveBeenCalledWith('target', 9002)
    api.setConfig(1)
    expect(dl.applyConfig).toHaveBeenCalledWith(1)
    api.setConfigUiVisible(false)
    expect(dl.setConfigUiVisible).toHaveBeenCalledWith(false)
    api.setShellUiVisible(false)
    expect(dl.setShellUiVisible).toHaveBeenCalledWith(false)
    api.setPitchDeviceBonus(null)
    expect(eqs.setPitchDeviceBonus).toHaveBeenCalledWith(null)
    api.setPitchDeviceAvailable(true)
    expect(eqs.setPitchDeviceAvailable).toHaveBeenCalledWith(true)
  })

  it('应用外观后重新显示图层，不改变击穿分析模式', async () => {
    const { S } = createHost()
    const api = createTankApi(S)
    const selection = { tankId: 1, paint: null, attachment: null, garage: null }
    await api.setAppearance(selection)
    expect(S.appearance.select).toHaveBeenCalledWith(selection)
    expect(S.appearance.show).toHaveBeenCalled()
    expect(S.setPenetrationMode).not.toHaveBeenCalled()

    S.penetrationMode = true
    await api.setAppearance(selection)
    expect(S.setPenetrationMode).not.toHaveBeenCalled()
    expect(S.penetrationMode).toBe(true)
  })
})
