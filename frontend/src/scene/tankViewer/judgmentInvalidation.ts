import { disposeHitMarker } from '../viewer/overlayStroke.js'
import type { TankHost } from './sceneHost.js'

type Host = Pick<TankHost, 'fxScene' | 'onJudgmentDistance'> & {
  jc: Pick<TankHost['jc'], 'bumpPenSeq' | 'clearLastClickNdc'>
  tc: Pick<TankHost['tc'], 'tidyTrajectory'>
}

export function invalidateJudgment(S: Host) {
  S.jc.bumpPenSeq()
  S.tc.tidyTrajectory()
  disposeHitMarker(S.fxScene)
  S.jc.clearLastClickNdc()
  S.onJudgmentDistance?.(null)
}