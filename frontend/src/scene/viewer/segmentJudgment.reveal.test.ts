// @vitest-environment happy-dom
// 回归（2026-12-06 用户裁示）：服务器解码段与装甲网格没有交时，仍要画出
// DecodeShotSegment 的 P1→P2 线段，不能因为求交失败把整段隐藏。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { installSegmentJudgment } from './segmentJudgment.js'

function makeCtx() {
    const scene = new THREE.Scene()
    const armorModel = new THREE.Group()
    const turret = new THREE.Mesh(
        new THREE.BoxGeometry(2, 4, 1.5),
        new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
    )
    turret.name = 'turret_01_armor_1'
    turret.userData.armorSection = 'turret'
    armorModel.add(turret)
    armorModel.updateMatrixWorld(true)
    scene.add(armorModel)
    return {
        s: {
            hit_token: '3cf3b93af278',
            server_part_index: 2,
            launch_velocity: [0, 0, -1],
        },
        cx: 0, cy: 0, cz: 0,
        armorModel,
        getScene: () => scene,
        dbgInfo: vi.fn(),
        fmt3: (x: number, y: number, z: number) => `(${x},${y},${z})`,
        getTankData: () => ({
            collision_boxes: {
                turret: { min: [-1, -2, -0.5], max: [1, 2, 1] },
                hull: { min: [-1, -3, -0.5], max: [1, 3, 1] },
                chassis: { min: [-1, -3, 0], max: [1, 3, 1] },
                gun: { min: [0, -3, 0], max: [0.5, 3, 0.5] },
            },
        }),
        rig: {
            getArmorPivotTurret: () => null,
            getArmorPivotGun: () => null,
        },
        tc: { tidyTrajectory: vi.fn() },
        showShotError: vi.fn(),
        currentShot: () => true,
        getTurretDeg: () => 0,
        getGunDeg: () => 0,
    }
}

beforeEach(() => {
    document.body.innerHTML = ''
    window.__debugOn = false
})

afterEach(() => {
    delete window.__worldSegGroup
    delete window.__worldSegMk
    delete window.__worldSegShort
    delete window.__worldSegShortOn
    delete window.__segCovered
    delete window.__showDecodedSegment
    delete window.__segRay
    delete window.__segBoxMissing
    delete window.__segDiag
    delete window.__debugOn
    vi.clearAllMocks()
})

describe('installSegmentJudgment — 解码段求交失败仍显示线段', () => {
    it('默认隐藏，求交失败路径调用 showDecodedSegment 后显示 P1→P2 线段', () => {
        installSegmentJudgment(makeCtx() as never)
        expect(window.__worldSegMk).not.toBeNull()
        expect(window.__worldSegShort).not.toBeNull()
        expect(window.__worldSegShort!.visible).toBe(false)
        window.__showDecodedSegment!()
        expect(window.__worldSegGroup!.visible).toBe(true)
        expect(window.__worldSegShort!.visible).toBe(true)
        expect(window.__worldSegMk!.p1.visible).toBe(true)
        expect(window.__worldSegMk!.p2.visible).toBe(true)
    })

    it('目标覆盖范围之外隐藏已揭示的段，回到覆盖范围再显示', () => {
        installSegmentJudgment(makeCtx() as never)
        window.__showDecodedSegment!()
        window.__worldSegMk!.update(false)
        expect(window.__worldSegGroup!.visible).toBe(false)
        expect(window.__worldSegShort!.visible).toBe(false)
        window.__worldSegMk!.update(true)
        expect(window.__worldSegGroup!.visible).toBe(true)
        expect(window.__worldSegShort!.visible).toBe(true)
    })

    it('1.5s 延迟刷新沿用覆盖状态，不会把拖出后的段重新显示', () => {
        vi.useFakeTimers()
        installSegmentJudgment(makeCtx() as never)
        window.__showDecodedSegment!()
        window.__worldSegMk!.update(false)
        vi.advanceTimersByTime(1500)
        expect(window.__worldSegGroup!.visible).toBe(false)
        expect(window.__worldSegShort!.visible).toBe(false)
        vi.useRealTimers()
    })
})