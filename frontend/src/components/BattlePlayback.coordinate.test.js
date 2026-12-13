import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const cameraSrc = readFileSync(fileURLToPath(new URL('../composables/usePlaybackCamera.ts', import.meta.url)), 'utf8')
const projectionSrc = readFileSync(fileURLToPath(new URL('../composables/usePlaybackVehicleProjection.ts', import.meta.url)), 'utf8')

// [827:coordinate-projection] 标记/选择/标注的 2.5D 投影接线已由
// composables/usePlaybackProjectionWiring.test.ts 运行生产代码验证；本文件只保留
// MapRenderRect 作为屏幕空间所有者的守卫（历史 case BattlePlayback.coordinate:35）。
describe('Battle Playback 2.5D coordinate SSoT (source regression)', () => {
  it('keeps MapRenderRect as the screen-space owner around the projected terrain', () => {
    expect(cameraSrc).toContain('function mapRenderRect()')
    expect(projectionSrc).toContain('point.xNorm * rect.width * camera.view.scale + camera.view.tx')
    expect(projectionSrc).toContain('point.yNorm * rect.height * camera.view.scale + camera.view.ty')
  })
})