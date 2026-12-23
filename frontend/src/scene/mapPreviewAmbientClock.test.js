import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { applyMapEffects, createMapEffectClock } from './playback/mapEffectClock.ts'
import { playbackSceneSource } from './__tests__/sceneSource.ts'

const here = dirname(fileURLToPath(import.meta.url))
const src = playbackSceneSource().replace(/\r\n/g, '\n')
const asmSrc = readFileSync(resolve(here, 'sceneryAssembly.ts'), 'utf8').replace(/\r\n/g, '\n')

describe('地图预览环境动画时钟', () => {
  it('材质、骨骼和雾接收同一帧时间，预览不会为真实回放补开战事件', () => {
    const clock = createMapEffectClock()
    const motion = vi.fn()
    const fog = { update: vi.fn() }
    const materials = [undefined, 'battleStart'].map(startEvent => ({
      userData: { startEvent }, uniforms: { uTime: { value: 0 } },
    }))
    function sample(time) {
      applyMapEffects(time, materials, motion, fog)
      const result = materials.map(mat => mat.uniforms.uTime.value)
      expect(motion).toHaveBeenLastCalledWith(...result)
      expect(fog.update).toHaveBeenLastCalledWith(time)
      return result
    }
    expect(sample(clock.preview(1, 0.05))).toEqual([0.05, 0.05])
    expect(sample(clock.replay(55, []))).toEqual([55, -1])
    expect(sample(clock.replay(55, [{ period: 3, clock: 30 }]))).toEqual([55, 25])
    expect(motion).toHaveBeenCalledTimes(3)
  })

  it('地图预览动画持续推进，回放保留空闲帧短路', () => {
    expect(src).toMatch(/const mapMode = !!store\.mapReady && !store\.hasData;/)
    expect(src).toMatch(/mapAnimating = mapMode && \(animLayerMats\.length > 0 \|\| !!mapMotion \|\| !!fog\)/)
    expect(src).toMatch(/const busy = mapAnimating \|\|/)
    expect(src).toMatch(/if \(!busy\) \{[\s\S]*?return;/)
  })

  it('水面和其他时间驱动材质共用回放时钟接线', () => {
    expect(asmSrc).toMatch(/if \(mm && u\?\.uTime\)/)
  })

  it('换图/重载复位回放时钟', () => {
    expect(src).toMatch(/T = 0; battle\.resetShotPtr\(\);/)
  })
})
