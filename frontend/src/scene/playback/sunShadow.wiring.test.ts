import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const read = (p: string) => readFileSync(resolve(here, p), 'utf8').replace(/\r\n/g, '\n')

describe('单级太阳阴影接线', () => {
  it('仅在回放会话 + 有资格画质 + 接地阴影偏好开启时配置太阳阴影', () => {
    const src = read('sceneAssembly.ts')
    expect(src).toMatch(/configureSunShadow\(core\.renderer, core\.sunLight, S\.QKEY,/)
    expect(src).toMatch(/S\.contactShadowCtl\.wantsStencil\(\) && S\.session\.sessionMode\(\) === 'replay'\)/)
    const state = read('sceneState.ts')
    expect(state).toMatch(/const syncSunShadow = \(contactShadows: boolean\) => \{/)
    expect(state).toMatch(/configureSunShadow\(S\.renderer, S\.sunLight, S\.QKEY,/)
    expect(state).toMatch(/syncSunShadow\(target\.contactShadows\)/)
  })

  it('每帧跟焦（target 落在视点、方向沿用地图太阳）', () => {
    const src = read('renderLoop.ts')
    expect(src).toMatch(/updateSunShadowFocus\(S\.sunLight, S\.controls\.target\);/)
  })

  it('静态几何 / 地形投射阴影，坦克投射并接收；水面与天空不投射', () => {
    const assets = read('mapAssets.ts')
    expect(assets).toMatch(/o\.castShadow = !water && !sky/)
    expect(assets).toMatch(/const water = !!\(mat && \(mat as THREE\.Material & \{ userData\?: \{ water\?: boolean \} \}\)\.userData\?\.water\)/)
    const terrain = read('mapWorldTerrain.ts')
    expect(terrain).toMatch(/st\.terrainMesh\.castShadow = true/)
    const vehicles = read('vehicleModelAssets.ts')
    expect(vehicles).toMatch(/if \(mesh\.isMesh\) \{ mesh\.castShadow = true; mesh\.receiveShadow = true \}/)
  })

  it('销毁场景时释放阴影贴图', () => {
    const src = read('sessionRuntime.ts')
    expect(src).toMatch(/S\.sunLight\?\.shadow\?\.dispose\(\)/)
  })
})