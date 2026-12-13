// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { bindTankTransport } from './tankViewer/tankTransport.js'

function bindPreset(camera, controls, query = '') {
  const host = {
    destroyed: false, contextLost: false, ARMOR_REF_DIST: 15, QP: new URLSearchParams(query),
    camera, controls, ml: { models: { tankModel: new THREE.Group(), armorModel: new THREE.Group() } },
    rig: {
      gunPoseMatrix: new THREE.Matrix4(),
      getArmorPivotGun: () => new THREE.Vector3(0, 0, 2),
      updateTurretGun: vi.fn(),
    },
    eqs: { effectivePitchDevice: () => false },
    dl: { populateShellSelector: vi.fn(), getShooterShells: () => [] },
    tankData: { configs: [{ pitch_limits: { min: -20, max: 20 } }] },
    invalidateJudgment: vi.fn(),
    currentTurretDeg: 0, currentGunDeg: 0,
  }
  host.dl.getCurrentConfigIdx = () => 0
  Object.assign(host, bindTankTransport(() => host))
  return {
    setCameraPreset: host.setCameraPreset,
    applyUrlOptionsOnce: host.applyUrlOptionsOnce,
    pose: () => ({ turretDeg: host.currentTurretDeg, gunDeg: host.currentGunDeg }),
    invalidatedCount: () => host.invalidateJudgment.mock.calls.length,
  }
}

function makeScene() {
  const canvas = document.createElement('canvas')
  Object.defineProperties(canvas, { clientWidth: { value: 800 }, clientHeight: { value: 600 } })
  canvas.setPointerCapture = () => {}
  canvas.releasePointerCapture = () => {}
  document.body.append(canvas)
  document.body.insertAdjacentHTML('beforeend', '<span id="turret-val"></span><span id="gun-val"></span>')
  const camera = new THREE.PerspectiveCamera(50, 800 / 600, 0.1, 1000)
  camera.position.set(0, 0, 15)
  const controls = new OrbitControls(camera, canvas)
  controls.enableDamping = true
  controls.minDistance = 3
  controls.maxDistance = 500
  return { canvas, camera, controls }
}

const pointer = (target, type, x) => target.dispatchEvent(new PointerEvent(type, {
  pointerId: 1, pointerType: 'mouse', button: 0, clientX: x, clientY: 300,
  shiftKey: true, bubbles: true,
}))

describe('装甲相机预设保留用户取景（preserveView）', () => {
  it.each(['hull_down', 'front'])('%s：平移惯性在途时点击，旋转中心保持不变、只换观察方向，距离不跳变', kind => {
    const { canvas, camera, controls } = makeScene()
    const preset = bindPreset(camera, controls)
    try {
      pointer(canvas, 'pointerdown', 300)
      for (let step = 1; step <= 10; step++) {
        pointer(document, 'pointermove', 300 + 14.3 * step)
        controls.update()
      }
      pointer(document, 'pointerup', 443)
      const distanceAtClick = camera.position.distanceTo(controls.target)
      const positionAtClick = camera.position.clone()
      const targetAtClick = controls.target.clone()

      expect(preset.setCameraPreset(kind, { preserveView: true })).toBe(true)

      expect(controls.target.distanceTo(targetAtClick)).toBeLessThan(1e-9)
      expect(camera.position.x).toBeCloseTo(0, 6)
      expect(camera.position.z).toBeCloseTo(2, 6)
      expect(camera.position.distanceTo(controls.target)).toBeCloseTo(distanceAtClick, 6)
      expect(camera.position.y).toBeGreaterThan(2)
      expect(camera.position.distanceTo(positionAtClick)).toBeGreaterThan(0.01)
      for (let frame = 0; frame < 30; frame++) {
        controls.update()
        expect(controls.target.distanceTo(targetAtClick)).toBeLessThan(1e-9)
      }
    } finally {
      canvas.remove()
      document.getElementById('turret-val')?.remove()
      document.getElementById('gun-val')?.remove()
      controls.dispose()
    }
  })

  it.each(['hull_down', 'front'])('%s：炮管姿态切换为预设俯角', kind => {
    const { canvas, camera, controls } = makeScene()
    const preset = bindPreset(camera, controls)
    try {
      expect(preset.setCameraPreset(kind, { preserveView: true })).toBe(true)
      expect(preset.pose()).toEqual({ turretDeg: 0, gunDeg: kind === 'hull_down' ? -20 : 0 })
    } finally {
      canvas.remove()
      document.getElementById('turret-val')?.remove()
      document.getElementById('gun-val')?.remove()
      controls.dispose()
    }
  })

  it.each(['hull_down', 'front'])('%s：真实 OrbitControls 不可达场景（中心远离炮轴）：中心不动、机位仍在轴上', kind => {
    const { canvas, camera, controls } = makeScene()
    const preset = bindPreset(camera, controls)
    try {
      controls.target.set(50, 0, 0)
      camera.position.set(50, 0, 15)
      controls.update()
      const distanceAtClick = camera.position.distanceTo(controls.target)
      const targetAtClick = controls.target.clone()

      expect(preset.setCameraPreset(kind, { preserveView: true })).toBe(true)

      expect(controls.target.distanceTo(targetAtClick)).toBeLessThan(1e-9)
      expect(camera.position.x).toBeCloseTo(0, 6)
      expect(camera.position.z).toBeCloseTo(2, 6)
      expect(camera.position.y).toBeGreaterThan(2)
      const d = camera.position.distanceTo(controls.target)
      expect(d).toBeGreaterThanOrEqual(15)
      expect(d).toBeLessThanOrEqual(500)
      void distanceAtClick
    } finally {
      canvas.remove()
      document.getElementById('turret-val')?.remove()
      document.getElementById('gun-val')?.remove()
      controls.dispose()
    }
  })

  it('无 preserveView（URL 首载）保持完整预设摆位：target = 炮线枢轴、距离 = 15m', () => {
    const { canvas, camera, controls } = makeScene()
    const preset = bindPreset(camera, controls, 'camview=front&heatmap=0')
    try {
      preset.applyUrlOptionsOnce()
      expect(controls.target.toArray()).toEqual([0, 0, 2])
      expect(camera.position.distanceTo(controls.target)).toBeCloseTo(15, 8)
    } finally {
      canvas.remove()
      document.getElementById('turret-val')?.remove()
      document.getElementById('gun-val')?.remove()
      controls.dispose()
    }
  })

  it('姿态预设切换使当前判定失效', () => {
    const { canvas, camera, controls } = makeScene()
    const preset = bindPreset(camera, controls)
    try {
      expect(preset.setCameraPreset('front')).toBe(true)
      expect(preset.invalidatedCount()).toBe(1)
    } finally {
      canvas.remove()
      document.getElementById('turret-val')?.remove()
      document.getElementById('gun-val')?.remove()
      controls.dispose()
    }
  })
})
