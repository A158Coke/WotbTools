import type { initTankViewer } from '../tankViewer.js'
import { describe, expect, it, vi } from 'vitest'
import { createTankApi } from './tankApi.ts'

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
  const S = {
    dl,
    eqs,
    appearance: { select: vi.fn(async () => ({ paint: undefined, attachment: undefined, garage: undefined })), show: vi.fn() },
    destroy: vi.fn(),
    retry: vi.fn(),
    isContextLost: vi.fn(() => false),
    setCameraPreset: vi.fn(),
    setDistance: vi.fn(),
    setShell: vi.fn(),
    setShooterConfig: vi.fn(),
    setEquipmentOverride: vi.fn(),
    setEqualizer: vi.fn(),
    equalizerAvailable: vi.fn(() => true),
    equalizerHasBonus: vi.fn(() => true),
    tc: { markTrajInfoDirty: vi.fn(), updateTrajInfoPos: vi.fn() },
  }
  return { S, dl, eqs }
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
})

describe('装甲入口类型契约', () => {
  it('检查调用者传入的 ID、回调和生命周期参数', () => {
    function compileOnly(init: typeof initTankViewer) {
      const viewer = init({
        initialTankId: 42, initialShooterId: null, onTankList: null,
        onTankSelection: selection => selection.target?.toFixed(),
      })
      viewer.setCameraPreset('front', { preserveView: true })
      viewer.destroy()
      // @ts-expect-error 销毁不接收参数
      viewer.destroy('bad')
      // @ts-expect-error 射手/目标变化回调接收选择对象
      init({ onTankSelection: (id: number) => id })
    }
    expect(typeof compileOnly).toBe('function')
  })
})
