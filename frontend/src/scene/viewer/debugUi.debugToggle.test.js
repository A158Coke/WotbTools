// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { createDebugUi } from './debugUi.js'

// 调试标注切换回归（review P2）：红色弹着点是 __worldAnno 的子对象，
// 父组可见不会显示自身 visible=false 的子对象——__debugSetVisible 必须同步
// __worldImpactMk 与 __worldSegGroup，且 默认关 → 开 → 关 全程可逆。

function makeDebugUi() {
    return createDebugUi({
        L: { technicalEvidence: '技术证据' },
        escapeText: (v) => String(v),
        isDestroyed: () => false,
        getCurrentTargetId: () => 1,
    })
}

function makeSceneState() {
    window.__worldAnno = new THREE.Group()
    window.__worldImpactMk = new THREE.Mesh(
        new THREE.SphereGeometry(0.11, 12, 10),
        new THREE.MeshBasicMaterial(),
    )
    window.__worldImpactMk.visible = false // 命中视角默认隐藏（创建时 debug 关）
    window.__worldAnno.add(window.__worldImpactMk)
    window.__worldSegGroup = new THREE.Group()
    window.__worldSegGroup.visible = false
}

beforeEach(() => {
    document.body.innerHTML = '<div id="turret-controls"></div>'
    delete window.__debugOn
    delete window.__debugSetVisible
    delete window.__worldAnno
    delete window.__worldSegGroup
    delete window.__worldSegMk
    delete window.__segCovered
    delete window.__worldImpactMk
    delete window.__shooterMuzzleMk
    delete window.__shooterMuzzleLine
})

afterEach(() => {
    vi.clearAllMocks()
    delete window.__debugOn
    delete window.__debugSetVisible
    delete window.__worldAnno
    delete window.__worldSegGroup
    delete window.__worldSegMk
    delete window.__segCovered
    delete window.__worldImpactMk
    delete window.__shooterMuzzleMk
    delete window.__shooterMuzzleLine
})

describe('setupShotDebug — debug toggle syncs impact marker and segment group', () => {
    it('默认关闭 → 开启 → 再关闭：红点与段标记全程跟随', () => {
        makeSceneState()
        const debugUi = makeDebugUi()
        debugUi.setupShotDebug(null)

        // 安装时强制重置为关（命中视角默认无标注）
        expect(window.__debugOn).toBe(false)
        expect(window.__worldImpactMk.visible).toBe(false)

        window.__debugSetVisible(true)
        expect(window.__debugOn).toBe(true)
        expect(window.__worldImpactMk.visible).toBe(true)
        expect(window.__worldSegGroup.visible).toBe(true)
        // 父组可见 + 子对象已同步
        expect(window.__worldAnno.visible).toBe(true)

        window.__debugSetVisible(false)
        expect(window.__debugOn).toBe(false)
        expect(window.__worldImpactMk.visible).toBe(false)
        expect(window.__worldSegGroup.visible).toBe(false)
    })

    it('打开技术证据时按覆盖状态刷新段子对象', () => {
        makeSceneState()
        const update = vi.fn((covered) => {
            window.__worldSegGroup.visible = covered && !!window.__debugOn
        })
        window.__worldSegMk = { update, p1: new THREE.Object3D(), p2: new THREE.Object3D() }
        window.__segCovered = true
        const debugUi = makeDebugUi()
        debugUi.setupShotDebug(null)

        window.__debugSetVisible(true)
        expect(update).toHaveBeenCalledWith(true)
        expect(window.__worldSegGroup.visible).toBe(true)
        window.__debugSetVisible(false)
        expect(update).toHaveBeenCalledWith(true) // 覆盖状态仍为 true
        expect(window.__worldSegGroup.visible).toBe(false)
    })

    it('未安装场景对象时不抛错', () => {
        const debugUi = makeDebugUi()
        debugUi.setupShotDebug(null)
        expect(() => window.__debugSetVisible(true)).not.toThrow()
        expect(window.__debugOn).toBe(true)
    })
})
