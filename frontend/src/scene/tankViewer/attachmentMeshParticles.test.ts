import { describe, expect, it } from 'vitest'
import { sampleMeshVertexAnimation } from './attachmentMeshParticles.js'
import type { AlphaSegments } from '../playback/attachmentAlphaCurve.js'

describe('mesh particle vertex animation', () => {
  const curve: AlphaSegments = {
    keys: [[0, 1, 0, 0], [0.25, 0, 0, 0], [0.5, -1, 0, 0]],
    hold: [1, 0, 0],
  }

  it('preserves stepped and signed amplitude while advancing the synchronized atlas', () => {
    expect(sampleMeshVertexAnimation(curve, 0, 2, 64, 16, 14, true)).toEqual({ amplitude: 1, frame: 14 })
    expect(sampleMeshVertexAnimation(curve, 0.125, 2, 64, 16, 14, true)).toEqual({ amplitude: 1, frame: 5 })
    expect(sampleMeshVertexAnimation(curve, 0.126, 2, 64, 16, 14, true)).toEqual({ amplitude: 1, frame: 6 })
    expect(sampleMeshVertexAnimation(curve, 0.5, 2, 64, 16, 14, true)).toEqual({ amplitude: 0, frame: 13 })
    expect(sampleMeshVertexAnimation(curve, 0.75, 2, 64, 16, 14, false)).toEqual({ amplitude: -0.5, frame: 15 })
  })
})
