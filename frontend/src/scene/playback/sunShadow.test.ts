import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { makeBillboardMaterial, makeSpeedtreeStaticMaterial } from '../sceneryMaterials.js'
import { canCastScenerySunShadow, configureSunShadow, disposeSunShadow, sunShadowRange, updateSunShadowFocus } from './sunShadow.js'

function fakeRenderer() {
  return { shadowMap: { enabled: false, type: 0, autoUpdate: true, needsUpdate: false } } as unknown as THREE.WebGLRenderer
}

describe('单级太阳阴影（回放内核）', () => {
  it('keeps static casters and Three-native masks while excluding custom shader cutouts', () => {
    const geometry = new THREE.BufferGeometry()
    const opaque = new THREE.MeshLambertMaterial()
    const masked = new THREE.MeshLambertMaterial({ map: new THREE.Texture(), alphaTest: 0.33 })
    const tree = makeSpeedtreeStaticMaterial(new THREE.MeshStandardMaterial({ map: new THREE.Texture() }), true)
    const billboard = makeBillboardMaterial(new THREE.MeshStandardMaterial({ map: new THREE.Texture() }))
    expect(canCastScenerySunShadow(new THREE.Mesh(geometry, opaque))).toBe(true)
    expect(canCastScenerySunShadow(new THREE.InstancedMesh(geometry, masked, 1))).toBe(true)
    expect(canCastScenerySunShadow(new THREE.InstancedMesh(geometry, tree, 1))).toBe(false)
    expect(canCastScenerySunShadow(new THREE.Mesh(geometry, [opaque, billboard]))).toBe(false)

    const sky = new THREE.Mesh(geometry, opaque)
    sky.userData.isSky = true
    expect(canCastScenerySunShadow(sky)).toBe(false)
    const water = new THREE.MeshLambertMaterial()
    water.userData.water = true
    expect(canCastScenerySunShadow(new THREE.Mesh(geometry, [opaque, water]))).toBe(false)
    expect(canCastScenerySunShadow(new THREE.Mesh(geometry,
      new THREE.MeshLambertMaterial({ transparent: true })))).toBe(false)
  })

  it('只有高清 / 极致启用，级联半径 64 / 84 m；其余档不建阴影', () => {
    expect(sunShadowRange('high')).toBe(64)
    expect(sunShadowRange('ultra')).toBe(84)
    expect(sunShadowRange('low')).toBe(0)
    expect(sunShadowRange('mid')).toBe(0)

    const renderer = fakeRenderer()
    const sun = new THREE.DirectionalLight()
    const off = configureSunShadow(renderer, sun, 'high', false)
    expect(off.enabled).toBe(false)
    expect(renderer.shadowMap.enabled).toBe(false)
    expect(sun.castShadow).toBe(false)

    const on = configureSunShadow(renderer, sun, 'ultra', true)
    expect(on).toEqual({ enabled: true, range: 84 })
    expect(renderer.shadowMap.enabled).toBe(true)
    expect(renderer.shadowMap.type).toBe(THREE.PCFSoftShadowMap)
    expect(renderer.shadowMap.autoUpdate).toBe(false)
    expect(renderer.shadowMap.needsUpdate).toBe(true)
    expect(sun.castShadow).toBe(true)
    expect(sun.shadow.mapSize.toArray()).toEqual([2048, 2048])
    const cam = sun.shadow.camera as THREE.OrthographicCamera
    expect(cam.left).toBe(-84)
    expect(cam.right).toBe(84)
    expect(cam.top).toBe(84)
    expect(cam.bottom).toBe(-84)
    expect(cam.far).toBe(336)
  })

  it('关闭时释放阴影贴图；关闭后不再跟焦', () => {
    const renderer = fakeRenderer()
    const sun = new THREE.DirectionalLight()
    configureSunShadow(renderer, sun, 'high', true)
    const map = { dispose: vi.fn() }
    ;(sun.shadow as unknown as { map: unknown }).map = map
    const off = configureSunShadow(renderer, sun, 'high', false)
    expect(off.enabled).toBe(false)
    expect(map.dispose).toHaveBeenCalledTimes(1)
    expect(sun.shadow.map).toBeNull()

    sun.position.set(10, 20, 30)
    sun.target.position.set(0, 0, 0)
    updateSunShadowFocus(sun, { x: 5, y: 0, z: 5 })
    expect(sun.target.position.toArray()).toEqual([0, 0, 0])
  })

  it('跟焦保持地图太阳方向：target 落在焦点、position 沿反方向后退 2×级联半径', () => {
    const renderer = fakeRenderer()
    const sun = new THREE.DirectionalLight()
    configureSunShadow(renderer, sun, 'high', true)
    // applyMapLighting 的落点：position = −direction × 1000，target = 原点
    sun.position.set(427, 572, 700)
    sun.target.position.set(0, 0, 0)
    const dir = new THREE.Vector3().subVectors(sun.target.position, sun.position).normalize()

    const focus = { x: 120, y: 3, z: -80 }
    updateSunShadowFocus(sun, focus)
    expect(sun.target.position.toArray()).toEqual([120, 3, -80])
    const back = new THREE.Vector3().subVectors(sun.position, sun.target.position)
    expect(back.length()).toBeCloseTo(2 * 64, 5)
    expect(back.clone().normalize().dot(dir)).toBeCloseTo(-1, 6)

    // 第二次跟焦方向不变（方向从当前灯位/目标反推）
    const focus2 = { x: -40, y: 0, z: 60 }
    updateSunShadowFocus(sun, focus2)
    const dir2 = new THREE.Vector3().subVectors(sun.target.position, sun.position).normalize()
    expect(dir2.dot(dir)).toBeCloseTo(1, 6)
  })

  it('按需更新阴影贴图：静态帧与微抖动不重绘，超过 0.5 texel 或动态帧触发 needsUpdate', () => {
    const renderer = fakeRenderer()
    const sun = new THREE.DirectionalLight()
    configureSunShadow(renderer, sun, 'high', true)
    ;(sun.shadow as unknown as { map: unknown }).map = { dispose: vi.fn() }
    sun.position.set(100, 200, 100)
    sun.target.position.set(0, 0, 0)

    updateSunShadowFocus(sun, { x: 10, y: 0, z: 20 }, false)
    expect(renderer.shadowMap.needsUpdate).toBe(true)

    // 模拟渲染器完成阴影渲染后的复位
    renderer.shadowMap.needsUpdate = false
    // 静止帧 / 小于 0.5 texel (64 / 2048 = 0.03125m) 的微小抖动不触发重绘
    updateSunShadowFocus(sun, { x: 10.01, y: 0, z: 20 }, false)
    expect(renderer.shadowMap.needsUpdate).toBe(false)

    // 播放动态帧即使焦点不变也触发重绘
    updateSunShadowFocus(sun, { x: 10.01, y: 0, z: 20 }, true)
    expect(renderer.shadowMap.needsUpdate).toBe(true)

    // 焦点移动超过 0.5 texel 触发重绘
    renderer.shadowMap.needsUpdate = false
    updateSunShadowFocus(sun, { x: 11, y: 0, z: 20 }, false)
    expect(renderer.shadowMap.needsUpdate).toBe(true)
  })

  it('dispose 会关闭投影并清空贴图', () => {
    const sun = new THREE.DirectionalLight()
    configureSunShadow(fakeRenderer(), sun, 'ultra', true)
    const map = { dispose: vi.fn() }
    ;(sun.shadow as unknown as { map: unknown }).map = map
    disposeSunShadow(sun)
    expect(sun.castShadow).toBe(false)
    expect(map.dispose).toHaveBeenCalledTimes(1)
    expect(sun.shadow.map).toBeNull()
  })
})