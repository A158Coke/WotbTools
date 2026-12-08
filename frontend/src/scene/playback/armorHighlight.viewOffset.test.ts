import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { composeArmorViewOffset, spacedRectOf } from './armorHighlightPick.ts'
import { applyViewComposition } from './cameraComposition.ts'

// 开镜装甲 RT 的回归：RT 必须渲染主相机在 scissor 内看到的**同一批射线**。
// 回放舞台通过 applyViewComposition 把主点整体上移（offsetY=-h/6）；只把
// scissor 的裁剪写进 armorCamera 会丢掉这个偏移，spaced/state 缓冲就会在
// 屏幕上错位采样（炮盾这类间隙甲读成空 → 只剩主装甲颜色）。

const W = 1600
const H = 900
const SIZE = { x: W, y: H }
const SCISSOR = { x: 320, y: 240, z: 480, w: 360 }

function makeCamera(): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(45, W / H, 0.1, 1000)
  camera.position.set(4, 3, 14)
  camera.lookAt(0, 0, 0)
  camera.updateMatrixWorld(true)
  return camera
}

function pointAtScissorFraction(camera: THREE.PerspectiveCamera, fx: number, fy: number): THREE.Vector3 {
  // fx/fy：scissor 内自左/自下的比例（0..1），与着色器 scBuf 同口径。
  const px = SCISSOR.x + fx * SCISSOR.z
  const py = SCISSOR.y + fy * SCISSOR.w
  const ndc = new THREE.Vector3((px / W) * 2 - 1, (py / H) * 2 - 1, 0.5)
  return ndc.unproject(camera)
}

function armorCameraFor(main: THREE.PerspectiveCamera): THREE.PerspectiveCamera {
  const composed = composeArmorViewOffset(main.view, SCISSOR, SIZE)
  const armor = new THREE.PerspectiveCamera(45, W / H, 0.1, 1000)
  armor.position.copy(main.position)
  armor.quaternion.copy(main.quaternion)
  armor.setViewOffset(
    composed.fullWidth, composed.fullHeight,
    composed.offsetX, composed.offsetY,
    composed.width, composed.height,
  )
  armor.updateMatrixWorld(true)
  return armor
}

function expectScissorMapping(main: THREE.PerspectiveCamera): void {
  const armor = armorCameraFor(main)
  for (const [fx, fy] of [[0.5, 0.5], [0.25, 0.7], [0.8, 0.3]] as const) {
    const point = pointAtScissorFraction(main, fx, fy)
    const ndc = point.clone().project(armor)
    expect(ndc.x).toBeCloseTo(fx * 2 - 1, 5)
    expect(ndc.y).toBeCloseTo(fy * 2 - 1, 5)
  }
}

describe('composeArmorViewOffset', () => {
  it('无视图偏移时保持原 scissor 裁剪', () => {
    expectScissorMapping(makeCamera())
  })

  it('回放构图偏移（offsetY=-h/6）被合成为裁剪的子窗口', () => {
    const main = makeCamera()
    applyViewComposition(main, W, H)
    expect(main.view?.offsetY).toBe(-150)
    expectScissorMapping(main)
  })

  it('水平与垂直偏移同时存在时仍与主相机射线一致', () => {
    const main = makeCamera()
    main.setViewOffset(W, H, 40, -120, W, H)
    expectScissorMapping(main)
  })

  it('回归：只写裁剪（旧行为）会与主相机射线错位', () => {
    const main = makeCamera()
    applyViewComposition(main, W, H)
    const legacy = new THREE.PerspectiveCamera(45, W / H, 0.1, 1000)
    legacy.position.copy(main.position)
    legacy.quaternion.copy(main.quaternion)
    legacy.setViewOffset(W, H, SCISSOR.x, H - (SCISSOR.y + SCISSOR.w), SCISSOR.z, SCISSOR.w)
    legacy.updateMatrixWorld(true)
    const point = pointAtScissorFraction(main, 0.5, 0.5)
    const ndc = point.clone().project(legacy)
    // 构图偏移 150px 相对 360px 高的裁剪约 0.83 NDC，足以让间隙甲采样落到盾外。
    expect(Math.abs(ndc.y)).toBeGreaterThan(0.5)
  })

  it('spacedRect 采样口径与合成后的 RT 投影一致', () => {
    const main = makeCamera()
    applyViewComposition(main, W, H)
    const armor = armorCameraFor(main)
    const rect = spacedRectOf(SCISSOR.x, SCISSOR.y, SCISSOR.z, SCISSOR.w, W, H, new THREE.Vector4())
    for (const [fx, fy] of [[0.5, 0.5], [0.25, 0.7], [0.8, 0.3]] as const) {
      const point = pointAtScissorFraction(main, fx, fy)
      const px = SCISSOR.x + fx * SCISSOR.z
      const py = SCISSOR.y + fy * SCISSOR.w
      const shaderUv = new THREE.Vector2((px / W - rect.x) / rect.z, (py / H - rect.y) / rect.w)
      const ndc = point.clone().project(armor)
      expect(shaderUv.x).toBeCloseTo((ndc.x + 1) / 2, 5)
      expect(shaderUv.y).toBeCloseTo((ndc.y + 1) / 2, 5)
    }
  })
})