// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { installViewSwitch } from './shotReplayPanel.js'

// 查看弹着点视角回归：
// 1) 重复点击必须重新把镜头吸附回弹道来向上（曾因幂等守卫成为空操作）；
// 2) 镜头-目标距离保持 15m（与 browser-armor-shot-readiness 门禁口径一致）；
// 3) 无弹着点证据时目标投影回弹道射线，镜头仍严格落在射线上。

const CAM_BACK = 15

function makeHarness({ withSeg = true, p1X = 50, camDir = null } = {}) {
    const tankModel = new THREE.Group()
    tankModel.position.set(60, 5, 3)
    const armorModel = new THREE.Group() // 空：几何射线无交点，走兜底链
    const camera = new THREE.PerspectiveCamera()
    const controls = {
        target: new THREE.Vector3(),
        update: vi.fn(),
    }
    const setWorldOverviewMode = vi.fn()
    const launch = new THREE.Vector3(0, 1, 0)
    const dir = new THREE.Vector3(1, 0.05, 0).normalize()
    window.__worldTickCtx = { launch, lvDir: dir, camDir: camDir || dir, lvSpd: 100, rayFar: 100 }
    window.__worldImpactMk = null
    window.__worldSegGroup = null
    window.__shotIsHit = true
    if (withSeg) {
        window.__worldSegGroup = new THREE.Group()
        window.__worldSegMk = {
            update: () => {},
            p1: new THREE.Object3D(),
            p2: new THREE.Object3D(),
        }
        window.__worldSegMk.p1.position.set(p1X, 1.2, 0)
    } else {
        window.__worldSegMk = null
    }
    installViewSwitch({
        QP: new URLSearchParams(),
        L: { shotView: 'view', relativeView: 'impact', worldView: 'world' },
        tankModel, armorModel, getCamera: () => camera, getControls: () => controls,
        setWorldOverviewMode,
    })
    return { tankModel, armorModel, camera, controls, setWorldOverviewMode, launch, dir }
}

// 镜头必须在弹着点正后方、沿弹道来向退 15m 处：aim - camera = dir * 15
function expectBehindImpactOnTrajectory(cameraPos, aim, dir) {
    const back = new THREE.Vector3().subVectors(aim, cameraPos)
    expect(back.length()).toBeCloseTo(CAM_BACK, 6)
    expect(back.angleTo(dir)).toBeCloseTo(0, 6)
}

function distToRay(p, launch, dir) {
    const rel = new THREE.Vector3().subVectors(p, launch)
    const proj = rel.dot(dir)
    return rel.addScaledVector(dir, -proj).length()
}

const relBtn = () => document.getElementById('rel-view-toggle')
const worldBtn = () => document.getElementById('world-view-toggle')

beforeEach(() => {
    document.body.innerHTML = '<div id="corner-br"></div>'
})

afterEach(() => {
    vi.clearAllMocks()
    delete window.__worldTickCtx
    delete window.__worldSegGroup
    delete window.__worldSegMk
    delete window.__worldImpactMk
    delete window.__shotIsHit
})

describe('installViewSwitch — impact view follows the shot trajectory', () => {
    it('activates on load aiming at the decoded segment P1 from 15m back along the trajectory', () => {
        const { camera, controls, dir } = makeHarness()
        // 加载即自动进入弹着点视角（__shotIsHit）
        expect(controls.target.distanceTo(window.__worldSegMk.p1.position)).toBeLessThan(1e-6)
        expectBehindImpactOnTrajectory(camera.position, controls.target, dir)
    })

    it('re-snaps onto the trajectory when clicked again after the camera drifted off (was a no-op)', () => {
        const { camera, controls, dir } = makeHarness()
        // 模拟用户把镜头拖离
        camera.position.set(0, 10, 40)
        controls.target.set(9, 9, 9)
        relBtn().click()
        expect(controls.target.distanceTo(window.__worldSegMk.p1.position)).toBeLessThan(1e-6)
        expectBehindImpactOnTrajectory(camera.position, controls.target, dir)
    })

    it('does not overwrite the overview snapshot when re-snapping in impact view', () => {
        const { camera, controls, dir } = makeHarness()
        // 安装时自动激活，快照 = 激活前机位（默认 pos/target 均为原点）
        camera.position.set(3, 8, 30) // 拖动（仍在弹着点视角）
        relBtn().click() // 重新吸附（不得覆盖世界视图快照）
        expectBehindImpactOnTrajectory(camera.position, controls.target, dir)
        camera.position.set(-20, 12, 5)
        worldBtn().click() // 回世界视图 → 回到激活前机位
        expect(camera.position.x).toBeCloseTo(0, 6)
        expect(camera.position.y).toBeCloseTo(0, 6)
        expect(camera.position.z).toBeCloseTo(0, 6)
        // 世界视图下用户转到新机位 → 进弹着点应快照该机位，来回切换可复原
        const orbitPos = new THREE.Vector3(7, 9, 11)
        const orbitTarget = new THREE.Vector3(2, 1, 3)
        camera.position.copy(orbitPos)
        controls.target.copy(orbitTarget)
        relBtn().click()
        expectBehindImpactOnTrajectory(camera.position, controls.target, dir)
        worldBtn().click()
        expect(camera.position.distanceTo(orbitPos)).toBeLessThan(1e-6)
        expect(controls.target.distanceTo(orbitTarget)).toBeLessThan(1e-6)
    })

    it('projects the aim onto the ray when no impact evidence exists, keeping the camera on the ray', () => {
        const { camera, controls, tankModel, launch, dir } = makeHarness({ withSeg: false })
        relBtn().click()
        // 目标 = launch + dir * clamp(dot(tank-launch), 0, rayFar) —— 严格在射线上
        const rel = new THREE.Vector3().subVectors(tankModel.position, launch)
        const expected = launch.clone().addScaledVector(
            dir, Math.max(0, Math.min(100, rel.dot(dir))))
        expect(controls.target.distanceTo(expected)).toBeLessThan(1e-6)
        expect(distToRay(camera.position, launch, dir)).toBeLessThan(1e-6)
        expect(camera.position.distanceTo(controls.target)).toBeCloseTo(CAM_BACK, 6)
    })

    it('very short shots also default to the annotated trajectory direction', () => {
        // 8m 超近弹仍按标注弹道方向吸附；命中段本身由解码线段另行标注。
        const { camera, controls, dir } = makeHarness({ p1X: 8 })
        expect(controls.target.distanceTo(window.__worldSegMk.p1.position)).toBeLessThan(1e-6)
        expectBehindImpactOnTrajectory(camera.position, controls.target, dir)
    })

    it('camera uses camDir while lvDir stays the hit-geometry direction', () => {
        const camDir = new THREE.Vector3(0, 0, 1)
        const { camera, controls } = makeHarness({ camDir })
        expectBehindImpactOnTrajectory(camera.position, controls.target, camDir)
        const backToLv = new THREE.Vector3().subVectors(controls.target, camera.position)
        expect(backToLv.angleTo(window.__worldTickCtx.lvDir)).toBeGreaterThan(0.5)
    })
})
