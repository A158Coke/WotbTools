import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { applyViewComposition, viewShiftPx } from './cameraComposition.js'

describe('回放构图：旋转中心落在视口高度约 2/3（自顶部）', () => {
  it('偏移量按视口高度的 1/6 计算（中心 H/2 + H/6 = 2H/3），非法高度为 0', () => {
    expect(viewShiftPx(900)).toBe(150)
    expect(viewShiftPx(600)).toBe(100)
    expect(viewShiftPx(400)).toBe(67)
    expect(viewShiftPx(2000)).toBe(333)
    expect(viewShiftPx(0)).toBe(0)
    expect(viewShiftPx(Number.NaN)).toBe(0)
  })

  it('setViewOffset 把主点向上移：注视点投影下移、纵横比保持', () => {
    const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.5, 4000)
    camera.updateProjectionMatrix()
    const base = camera.projectionMatrix.elements.slice()
    applyViewComposition(camera, 800, 600)
    expect(camera.aspect).toBeCloseTo(800 / 600, 12)
    expect(camera.view!.enabled).toBe(true)
    expect(camera.view!.offsetY).toBe(-100)
    expect(camera.view!.fullWidth).toBe(800)
    expect(camera.view!.fullHeight).toBe(600)
    // 非对称投影：te[9] > 0 ⇒ 画面主点上移，世界注视点在屏幕上落到中心之下。
    expect(camera.projectionMatrix.elements[9]).toBeGreaterThan(0)
    expect(camera.projectionMatrix.elements[9]).not.toBe(base[9])
  })

  it('follows subsequent resize calls and allows clearing', () => {
    const camera = new THREE.PerspectiveCamera(55, 1, 0.5, 4000)
    applyViewComposition(camera, 1280, 900)
    expect(camera.view!.offsetY).toBe(-150)
    applyViewComposition(camera, 640, 400)
    expect(camera.view!.offsetY).toBe(-67)
    camera.clearViewOffset()
    expect(camera.view!.enabled).toBe(false)
  })
})