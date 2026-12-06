// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { buildTrajectoryAnnotation } from './shotReplaySeg.js'

// 命中视角标注契约（2026-11-29 用户裁示）：
// - 红色弹着点标记仅调试模式可见；
// - 发射点/速度向量/服务器终点标记与弹道弦维持 MISS 结果才默认可见（命中视角默认无标注）。

function makeCtx(overrides = {}) {
    return {
        s: {
            launch_velocity: [100, 0, 0],
            server_part_index: null,
            armor_group: 1,
            ...overrides.s,
        },
        cx: 0, cy: 0, cz: 0,
        armorModel: null,
        dbgInfo: vi.fn(),
        fmt3: (x, y, z) => `(${x},${y},${z})`,
        ...overrides.ctx,
    }
}

function addHittableArmor() {
    const armorModel = new THREE.Group()
    const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(2, 2, 2),
        new THREE.MeshBasicMaterial(),
    )
    mesh.position.set(10, 1, 0)
    mesh.userData.armorSection = 'hull'
    armorModel.add(mesh)
    armorModel.updateMatrixWorld(true)
    return armorModel
}

const BA = [0, 1, 0]
const BB = [10, 1, 0]

beforeEach(() => {
    window.__worldAnno = new THREE.Group()
    window.__debugOn = false
    window.__worldImpactMk = null
    window.__launchPointMk = null
})

afterEach(() => {
    vi.clearAllMocks()
    delete window.__worldAnno
    delete window.__debugOn
    delete window.__worldImpactMk
    delete window.__launchPointMk
})

describe('buildTrajectoryAnnotation — 命中视角默认无标注', () => {
    it('红色弹着点标记默认隐藏，调试模式可见', () => {
        const ctx = makeCtx({ ctx: { armorModel: addHittableArmor() } })
        buildTrajectoryAnnotation(ctx, BA, BB, false)
        expect(window.__worldImpactMk).not.toBeNull()
        expect(window.__worldImpactMk.visible).toBe(false)
        expect(window.__worldImpactMk.position.x).toBeCloseTo(9, 3) // 射线命中装甲盒表面
    })

    it('调试模式创建时弹着点标记直接可见', () => {
        window.__debugOn = true
        const ctx = makeCtx({ ctx: { armorModel: addHittableArmor() } })
        buildTrajectoryAnnotation(ctx, BA, BB, false)
        expect(window.__worldImpactMk.visible).toBe(true)
    })

    it('弹道弦与发射点标记维持 MISS 才默认可见', () => {
        buildTrajectoryAnnotation(makeCtx(), BA, BB, false)
        const polylines = window.__worldAnno.children.filter(c => c.isGroup)
        expect(polylines.length).toBeGreaterThanOrEqual(1)
        expect(polylines[0].visible).toBe(false)
        expect(window.__launchPointMk.visible).toBe(false)

        buildTrajectoryAnnotation(makeCtx(), BA, BB, true)
        const polylinesMiss = window.__worldAnno.children.filter(c => c.isGroup)
        expect(polylinesMiss.at(-1).visible).toBe(true)
        expect(window.__launchPointMk.visible).toBe(true)
    })

    it('相机方向取发射速度，命中几何方向仍取端点弦', () => {
        const res = buildTrajectoryAnnotation(
            makeCtx({ s: { launch_velocity: [0, 0, 100] } }),
            [0, 0, 0], [100, 50, 0], false,
        )
        expect(res.ctxCamDir.toArray()).toEqual([0, 0, 1])
        expect(res.ctxLvDir.x).toBeCloseTo(100 / Math.hypot(100, 50), 6)
        expect(res.ctxLvDir.y).toBeCloseTo(50 / Math.hypot(100, 50), 6)
        expect(res.ctxLvDir.z).toBeCloseTo(0, 6)
    })

    it('无发射速度时相机退回首段 via 方向', () => {
        const res = buildTrajectoryAnnotation(
            makeCtx({ s: { launch_velocity: [0, 0, 0], via: [[0, 0, 30]] } }),
            [0, 0, 0], [100, 50, 0], false,
        )
        expect(res.ctxCamDir.toArray()).toEqual([0, 0, 1])
    })
})
