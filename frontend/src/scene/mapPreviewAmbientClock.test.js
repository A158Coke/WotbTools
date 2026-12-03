import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { playbackSceneSource } from './__tests__/sceneSource.ts'

const here = dirname(fileURLToPath(import.meta.url))
const src = playbackSceneSource().replace(/\r\n/g, '\n')
const asmSrc = readFileSync(resolve(here, 'sceneryAssembly.ts'), 'utf8').replace(/\r\n/g, '\n')

describe('地图预览和回放环境动画时钟', () => {
  it('预览使用挂钟，回放按可暂停和回拖的时间轴取样', () => {
    expect(src).toMatch(/const mapMode = !!store\.mapReady && !store\.hasData;/)
    expect(src).toMatch(/mapMode \? clock\.elapsedTime : T \/ 1000/)
    expect(src).toMatch(/animLayerMats\.length > 0/)
    expect(src).toMatch(/for \(const mm of animLayerMats\) mm\.uniforms\.uTime\.value = secs;/)
  })

  it('水面材质和其他场景动画使用同一个材质表', () => {
    expect(asmSrc).toMatch(/mm && u && u\.uTime\)/)
  })

  it('换图或重载复位回放时钟', () => {
    expect(src).toMatch(/T = 0; battle\.resetShotPtr\(\);/)
  })
})
