import type { TankHost } from './sceneHost.js'

type TankApiHost = Pick<TankHost, 'destroy' | 'retry' | 'isContextLost' | 'setCameraPreset' | 'setDistance'
  | 'setShell' | 'setShooterConfig' | 'setEquipmentOverride'> & {
  dl: Pick<TankHost['dl'], 'canPick' | 'selectTank' | 'applyConfig' | 'setConfigUiVisible' | 'setShellUiVisible'>
  eqs: Pick<TankHost['eqs'], 'setPitchDeviceBonus' | 'setPitchDeviceAvailable'>
  tc: Pick<TankHost['tc'], 'markTrajInfoDirty' | 'updateTrajInfoPos'>
}

export function createTankApi(S: TankApiHost) {
  return {
    destroy: S.destroy,
    retry: S.retry,
    canPick: () => S.dl.canPick(),
    isContextLost: S.isContextLost,
    selectTank: (...args: Parameters<typeof S.dl.selectTank>) => S.dl.selectTank(...args),
    setCameraPreset: S.setCameraPreset,
    setDistance: S.setDistance,
    repositionResultCard() {
      S.tc.markTrajInfoDirty()
      S.tc.updateTrajInfoPos()
    },
    setConfig: (idx: number) => S.dl.applyConfig(idx),
    setConfigUiVisible: (visible: boolean) => S.dl.setConfigUiVisible(visible),
    setShellUiVisible: (visible: boolean) => S.dl.setShellUiVisible(visible),
    setShell: S.setShell,
    setShooterConfig: S.setShooterConfig,
    setEquipmentOverride: S.setEquipmentOverride,
    setPitchDeviceBonus: (value: Parameters<typeof S.eqs.setPitchDeviceBonus>[0]) => S.eqs.setPitchDeviceBonus(value),
    setPitchDeviceAvailable: (value: boolean) => S.eqs.setPitchDeviceAvailable(value),
  }
}
