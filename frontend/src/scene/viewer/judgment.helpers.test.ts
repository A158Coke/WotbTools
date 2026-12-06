// @vitest-environment happy-dom
// 回归（2026-12-06 复审）：HE 爆点外法向必须取实际求交射线方向的反向。
// 补算射线从服务器段 P1 出发时，P1 可能横向偏离原发射射线，不能再用
// “命中点→原发射点”近似。
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { forwardRayRange, heOutwardDirection } from './judgment.js'

describe('heOutwardDirection', () => {
    it('有实际射线时取射线反向，P1 横向偏离也不受影响', () => {
        const rayDir = new THREE.Vector3(0, 0, -1)
        const staleViewDir = new THREE.Vector3(1, 0, 0)
        const out = heOutwardDirection(true, rayDir, staleViewDir)
        expect(out.x).toBeCloseTo(0, 6)
        expect(out.y).toBeCloseTo(0, 6)
        expect(out.z).toBe(1)
    })

    it('只有相机点击时退回 viewDir', () => {
        const rayDir = new THREE.Vector3(0, 0, -1)
        const viewDir = new THREE.Vector3(1, 0, 0)
        expect(heOutwardDirection(false, rayDir, viewDir).toArray()).toEqual([1, 0, 0])
    })
})

describe('forwardRayRange', () => {
    it('终点在起点前方时返回正有效长度', () => {
        const origin = new THREE.Vector3(100, 0, 0)
        const dir = new THREE.Vector3(1, 0, 0)
        expect(forwardRayRange(origin, dir, new THREE.Vector3(180, 0, 0))).toBe(80)
    })

    it('终点在起点后方时返回负值，调用方必须跳过补算', () => {
        const origin = new THREE.Vector3(100, 0, 0)
        const dir = new THREE.Vector3(1, 0, 0)
        expect(forwardRayRange(origin, dir, new THREE.Vector3(80, 0, 0))).toBe(-20)
    })
})