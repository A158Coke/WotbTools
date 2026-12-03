import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { playbackSceneSource } from './__tests__/sceneSource.ts'

const here = dirname(fileURLToPath(import.meta.url))
const src = playbackSceneSource().replace(/\r\n/g, '\n')
const asmSrc = readFileSync(resolve(here, 'sceneryAssembly.ts'), 'utf8').replace(/\r\n/g, '\n')

describe('地图预览环境动画时钟', () => {
  it('回放模式用回放时钟写 uTime', () => {
    expect(src).toMatch(/const mapMode = !!store\.mapReady && !store\.hasData;/)
    expect(src).toMatch(/if \(!mapMode\) \{/)
    expect(src).toMatch(/for \(const mm of animLayerMats\) mm\.uniforms\.uTime\.value = secs;/)
    expect(src).not.toMatch(/AMBIENT_T/)
  })

  it('地图预览全部时间驱动材质按挂钟推进，且内核不再做空闲跳帧', () => {
    expect(src).toMatch(/previewClock \+= dt;/)
    expect(src).toMatch(/if \(previewEpoch !== epoch\) \{\s*previewEpoch = epoch;\s*previewClock = 0;/)
    expect(src).toMatch(/for \(const mm of animLayerMats\) mm\.uniforms\.uTime\.value = previewClock;/)
    expect(src).not.toMatch(/if \(!busy\)/)
  })

  it('水面和其他时间驱动材质共用回放时钟接线', () => {
    expect(asmSrc).toMatch(/if \(mm && u\?\.uTime\)/)
  })

  it('换图/重载复位回放时钟', () => {
    expect(src).toMatch(/T = 0; battle\.resetShotPtr\(\);/)
  })
})
