import { describe, expect, it } from 'vitest'
import type { AmbientParticles } from './ambientParticles.js'
import { flightPath, mapBurstBirths, planBurst, prepareBurst } from './attachmentParticleBirths.js'
import { mapParticleLoopBirths, mapParticleLoopCycle } from './mapParticleLoops.js'
import { ShaderMaterial } from 'three'
import { isSoftParticleActive } from '../particleDepth.js'
import { pulseAge, pulseBirth, pulseClock, validSingleLoop } from './singleParticleLoop.js'

function neighbor(n: number, direction: bigint) {
  const value = new Float64Array([n])
  const bits = new BigUint64Array(value.buffer)
  bits[0] += direction
  return value[0]
}

const loop = { gap: 0, gapVariation: 0, activeVariation: 0, finish: 2.05 }
const fixed = { count: 1, countVariation: 0, singleParticle: true as const, singleReplenish: true as const }

describe('particle step boundaries', () => {
  it('includes the closing tick but waits until the following tick to repeat', () => {
    for (const tick of [1, 23, 31, 123, 245, 246, 247, 249, 490]) {
      const t = tick / 60
      for (const [end, count] of [[neighbor(t, -1n), tick - 1], [t, tick], [neighbor(t, 1n), tick]]) {
        expect(mapParticleLoopCycle(end)).toBe((count + 1) / 60)
        const births = mapParticleLoopBirths([0, end], { ...loop, finish: end }, 60, 0, tick, () => 0)
        expect(births).toHaveLength(count)
        if (count) expect(births!.at(-1)).toBe(count / 60)
      }
    }
  })

  it('replenishes at the retirement tick including a closed endpoint, without exceeding capacity', () => {
    const births = (life: number, end: number, limit = 80, start = 0) =>
      mapBurstBirths({ ...fixed, life, birthWindow: [start, end] }, limit)
    expect(births(4.15, 250 / 60)).toEqual([1 / 60, 250 / 60])
    expect(births(neighbor(4.15, 1n), 250 / 60)).toEqual([1 / 60])
    expect(births(.05, 10 / 60)).toEqual([1 / 60, 4 / 60, 7 / 60, 10 / 60])
    expect(births(1 / 60, .6, 35)).toBeNull()
    expect(births(1 / 60, .6)).toEqual(Array.from({ length: 36 }, (_, i) => (i + 1) / 60))
    const start = .025
    const end = start + 10 / 60
    expect(births(.05, end, 4, start)).toEqual([1, 4, 7, 10].map(tick => start + tick / 60))
    expect(births(.05, neighbor(end, -1n), 4, start)).toHaveLength(3)
  })

  it('keeps the final living parent pose and samples the right step during bursts', () => {
    const p: Parameters<typeof planBurst>[0] & Pick<AmbientParticles, 'position'> = { ...fixed, life: 1 / 60, lifeVariation: 0, birthWindow: [0, .6],
      position: [0, 0, 0], parentBurst: { parents: [{ at: 0, life: 4.15, size: [1, 1],
        position: [0, 0, 0], velocity: [60, 0, 0], basis: [0, 0, 0, 1] }], forces: [] } }
    expect(planBurst(p, 35)).toBeNull()
    expect(planBurst({ ...p, birthWindow: [0, neighbor(1 / 60, -1n)] }, 1)).toBeNull()
    const flight = p.parentBurst!.parents[0]
    expect(flightPath(flight, [], 0)).toHaveLength(249)
    expect(flightPath({ ...flight, life: neighbor(4.15, 1n) }, [], 0)).toHaveLength(250)
    for (const sameTick of [undefined, true] as const) {
      p.parentBurst!.sameTick = sameTick
      const rows = planBurst(p, 36)!
      expect(rows).toHaveLength(36)
      const sampled = prepareBurst(p, rows)
      for (let i = 0; i < sampled.length; i++) {
        const tick = sameTick ? i : i + 1
        expect(sampled[i].pose[0]).toBe(tick)
        expect(sampled[i].at).toBe(tick / 60)
      }
    }
  })

  it('distinguishes adjacent lifetimes after a delay, a repeat and a rewind', () => {
    const base = { start: 0, end: 1 / 60, duration: 1, singleLoop: { gap: .2, finish: 1 } }
    const life = 2 / 60
    for (const offset of [0, 3]) {
      const material = new ShaderMaterial({
        defines: { SINGLE_LOOP: 1, PLAY_ONCE: 1 },
        uniforms: {
          uPulse: { value: pulseClock({ ...base, life }) }, uDuration: { value: 1 },
          uLife: { value: life }, uSoftDepth: { value: null }, uTime: { value: 0 },
          uPrewarm: { value: 0 }, uOffset: { value: offset }, uStopAt: { value: -1 }, uRepeatCount: { value: 0 },
        },
      })
      for (const cycle of [0, 1, 0]) {
        material.defines.PLAY_ONCE = Number(cycle === 0)
        for (const direction of [-1n, 0n, 1n]) {
          const duration = neighbor(life, direction)
          expect(validSingleLoop({ ...base, life: duration })).toBe(true)
          material.uniforms.uLife.value = duration
          for (const tick of [2, 3, 4, 3]) {
            material.uniforms.uTime.value = offset + cycle + tick / 60
            const alive = (tick - 1) / 60 < duration
            expect(pulseAge(material) >= 0).toBe(alive)
            expect(isSoftParticleActive(material)).toBe(alive)
          }
        }
      }
      material.dispose()
    }
  })

  it('finds every pulse at its exact tick in reverse as well as forward order', () => {
    const pulse = pulseClock({ start: .1, end: .2, duration: 100, life: 2, singleLoop: { gap: 3, finish: 99 } })!
    for (const i of [1, 2, 15, 30, 29, 2, 1, 0]) {
      const t = (194 + i * 187) / 60
      expect(pulseBirth(t, pulse)).toBe(t)
      expect(pulseBirth(neighbor(t, -1n), pulse)).toBe((i ? 194 + (i - 1) * 187 : 7) / 60)
      expect(pulseBirth(neighbor(t, 1n), pulse)).toBe(t)
    }
  })
})
