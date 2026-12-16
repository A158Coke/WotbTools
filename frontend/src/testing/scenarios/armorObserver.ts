import type { TankHost } from '../../scene/tankViewer/sceneHost.js'
import type { AppearanceResult } from '../../scene/tankViewer/appearance.js'

export interface ArmorObserver {
  mount(viewer: TankHost): void
  target(tankId: number, signal: AbortSignal): ((request: Promise<unknown>) => void) | undefined
  model(key: 'armor' | 'visual', generation: number, signal: AbortSignal, request: Promise<void>): void
  appearance(request: Promise<AppearanceResult | undefined>): void
  applied(): void
  cleared(): void
  submit(viewer: TankHost): void
  error(contextLost: boolean): void
  destroyed(viewer: TankHost): void
}

export let armorObserver: ArmorObserver | undefined
export function observeArmor(observer?: ArmorObserver) {
  armorObserver = observer
}
