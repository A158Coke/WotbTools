import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { alignTankShadowFloor, configureTankSunShadow, createTankShadowFloor } from './tankShadows.js'

describe('armor tank shadows', () => {
  it('configures a bounded sun shadow camera around the tank', () => {
    const sun = new THREE.DirectionalLight()
    configureTankSunShadow(sun, 15)
    expect(sun.castShadow).toBe(true)
    expect(sun.shadow.mapSize.toArray()).toEqual([2048, 2048])
    const camera = sun.shadow.camera as THREE.OrthographicCamera
    expect([camera.left, camera.right, camera.top, camera.bottom]).toEqual([-15, 15, 15, -15])
    expect(camera.near).toBe(0.1)
    expect(camera.far).toBe(60)
  })

  it('creates a transparent shadow-only floor that is not a raycast target', () => {
    const floor = createTankShadowFloor(15)
    expect(floor.name).toBe('Tank shadow floor')
    expect(floor.receiveShadow).toBe(true)
    expect(floor.castShadow).toBe(false)
    expect(floor.rotation.x).toBeCloseTo(-Math.PI / 2)
    expect(floor.material).toBeInstanceOf(THREE.ShadowMaterial)
    expect((floor.material as THREE.ShadowMaterial).transparent).toBe(true)
  })

  it('places the shadow receiver below the world-space track contact surface', () => {
    const tank = new THREE.Group()
    tank.position.y = 3
    const track = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 4))
    track.name = 'chassis_track_L'
    track.position.y = -1.5
    tank.add(track, new THREE.Mesh(new THREE.BoxGeometry(1, 12, 1)))
    const floor = createTankShadowFloor(15)
    alignTankShadowFloor(floor, tank)
    expect(floor.position.y).toBeCloseTo(0.48)
  })

  it('rejects non-positive shadow ranges', () => {
    expect(() => configureTankSunShadow(new THREE.DirectionalLight(), 0)).toThrow()
    expect(() => createTankShadowFloor(Number.NaN)).toThrow()
  })
})