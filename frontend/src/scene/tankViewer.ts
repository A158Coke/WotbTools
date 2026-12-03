export { dollyZoomFov, mirrorShotData } from './viewer/viewerMath.js'
import { createTankHost, type TankHost, type TankViewerOptions } from './tankViewer/sceneHost.js'
import { bindTankStatus, initTankStatus } from './tankViewer/tankStatus.js'
import { bindTankScene, initTankScene } from './tankViewer/tankScene.js'
import { bindTankArmor, initTankArmor } from './tankViewer/tankArmor.js'
import { bindTankTransport } from './tankViewer/tankTransport.js'
import { bindTankShell } from './tankViewer/tankRuntime.js'
import { bindTankShotCheck, initTankShotCheck } from './tankViewer/tankLoop.js'
import { createTankApi } from './tankViewer/tankApi.js'

export function initTankViewer(options: TankViewerOptions = {}) {
  const state = createTankHost(options)
  const host = (): TankHost => S
  const bound = Object.assign(state, {
    ...bindTankStatus(host),
    ...bindTankScene(host),
    ...bindTankArmor(host),
    ...bindTankTransport(host),
    ...bindTankShell(host),
    ...bindTankShotCheck(host),
  })
  const prepared = initTankStatus(bound)
  const S = Object.assign(prepared, initTankScene(prepared))
  initTankArmor(S)
  initTankShotCheck(S)
  return createTankApi(S)
}
