import { verifyMeshErosion } from './shader-check-mesh-erosion.js'
import { verifySpriteGradient } from './shader-check-gradient.js'
import { verifyGarageFog } from './shader-check-garage-fog.js'
import { verifyRateFlow } from './shader-check-rate-flow.js'
import { verifyWorldForces } from './shader-check-world-forces.js'

export async function checkPixelSamples(renderer, logRenderer) {
  const checks = [
    ['sprite three-point gradient', verifySpriteGradient],
    ['mesh alpha erosion', verifyMeshErosion],
    ['garage fog', verifyGarageFog],
    ['rate flow, noise, point gravity and detached bursts', verifyRateFlow],
    ['ordered world forces', verifyWorldForces],
  ]
  const results = []
  for (const [name, check] of checks) {
    const count = await check(renderer) + await check(logRenderer)
    results.push(name + ' (normal + logdepth, ' + count + ' samples)')
  }
  return results
}
