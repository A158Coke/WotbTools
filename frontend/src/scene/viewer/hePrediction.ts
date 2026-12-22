import { Plane, Vector3 } from 'three'
import { HE_SAMPLE, HE_SAMPLE_DIRECTIONS, heSampleFromHits } from '../heSplash.js'
import { isClippedModuleHit, raycastGridAll, RC, type RicochetGrid } from '../armorCollisionPack.js'

export interface PredictionInput {
  grid: RicochetGrid
  points: Float32Array
  clip: number[] | null
  damage: number
  explosionRadius: number
  liningFactor: number
}

// Spread early rays over the sphere by choosing the farthest remaining
// direction. Fixed order, independent of the target. Preserve repeated poles.
export const predictionDirections = (() => {
  const directions = HE_SAMPLE_DIRECTIONS
  const distance = new Float64Array(directions.length).fill(Infinity)
  const order: Vector3[] = []
  let next = 0
  while (order.length < directions.length) {
    const current = directions[next]
    order.push(current)
    distance[next] = -1
    let farthest = -1
    for (let i = 0; i < directions.length; i++) {
      distance[i] = Math.min(distance[i], current.distanceToSquared(directions[i]))
      if (distance[i] > farthest) { next = i; farthest = distance[i] }
    }
  }
  return order
})()

export function createPrediction(input: PredictionInput, eye: number[]) {
  const { grid, points, clip, damage, explosionRadius } = input
  const plane = clip ? new Plane(new Vector3().fromArray(clip), clip[3]) : null
  const camera = new Vector3().fromArray(eye)
  const origin = new Vector3(), outside = new Vector3()
  const lower = new Float64Array(points.length / 3)
  const upper = new Float64Array(lower.length)
  const counts = new Uint16Array(lower.length)
  return function refine(index: number, end: number) {
    origin.fromArray(points, index * 3)
    outside.subVectors(camera, origin).normalize()
    origin.addScaledVector(outside, HE_SAMPLE.ORIGIN_OFFSET)
    for (let i = counts[index]; i < end; i++) {
      // Even a zero-thickness path beyond BOTH horizons cannot improve
      // either roll. Keep the grid's endpoint tolerance.
      const radius = explosionRadius * Math.max(
        1 - lower[index] / (0.5 * damage * HE_SAMPLE.LOWER),
        1 - upper[index] / (0.5 * damage * HE_SAMPLE.UPPER))
      const hits = raycastGridAll(grid, origin, predictionDirections[i],
        RC.MIN_CONTINUATION_T, radius + 1e-4, true, true)
      const sample = heSampleFromHits(plane && hits
        ? hits.filter(h => !isClippedModuleHit(h.section, h.point, plane)) : hits, input)
      if (!sample.valid) continue
      lower[index] = Math.max(lower[index], sample.lower)
      upper[index] = Math.max(upper[index], sample.upper)
    }
    counts[index] = Math.max(counts[index], end)
    return (lower[index] + upper[index]) / damage
  }
}
