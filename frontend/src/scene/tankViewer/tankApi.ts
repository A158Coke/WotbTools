import type { TankHost } from './sceneHost.js'
import { armorObserver } from '../../testing/scenarios/armorObserver.js'
import type { AppearanceSelection } from './appearance.js'

type TankApiHost = Pick<TankHost, 'destroy' | 'retry' | 'isContextLost' | 'setCameraPreset' | 'setDistance'
  | 'setShell' | 'setShooterConfig' | 'setEquipmentOverride' | 'setEqualizer' | 'equalizerAvailable' | 'equalizerHasBonus'> & {
  appearance: Pick<TankHost['appearance'], 'select' | 'show'>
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
    setAppearance: async (selection: AppearanceSelection) => {
      const request = S.appearance.select(selection)
      if (import.meta.env.MODE === 'windows-testing') armorObserver?.appearance(request)
      const result = await request
      S.appearance.show()
      return result
    },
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
    setEqualizer: (on: boolean) => S.setEqualizer(on),
    equalizerAvailable: () => S.equalizerAvailable(),
    equalizerHasBonus: () => S.equalizerHasBonus(),
    setPitchDeviceBonus: (value: Parameters<typeof S.eqs.setPitchDeviceBonus>[0]) => S.eqs.setPitchDeviceBonus(value),
    setPitchDeviceAvailable: (value: boolean) => S.eqs.setPitchDeviceAvailable(value),
  }
}
