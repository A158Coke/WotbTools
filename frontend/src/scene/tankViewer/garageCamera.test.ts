import { describe, expect, it } from 'vitest'
import { PerspectiveCamera } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { createGarageCamera, garageRadiusAtElevation, garageVerticalFov } from './garageCamera.js'

function setup() {
  const camera = new PerspectiveCamera(45, 2)
  camera.position.set(0, 2, 30)
  const controls = new OrbitControls(camera)
  controls.minDistance = 3
  controls.maxDistance = 500
  const canvas = new EventTarget()
  const garage = createGarageCamera(camera, controls, canvas as HTMLElement)
  const wheel = (deltaY: number) => canvas.dispatchEvent(Object.assign(
    new Event('wheel', { cancelable: true }), { deltaMode: 0, deltaY },
  ))
  return { camera, controls, garage, wheel }
}

describe('armor garage camera', () => {
  it('changes horizontal FOV linearly and clamps it while keeping the native radius', () => {
    const { camera, controls, garage, wheel } = setup()
    expect(wheel(-50)).toBe(true)
    garage.sync(true, true)
    controls.update()
    garage.limitDistance()
    const distance = controls.getDistance()
    expect(distance).toBeLessThanOrEqual(12.09)
    expect(garage.fov()).toBeCloseTo(garageVerticalFov(64, 2))
    expect(wheel(-50)).toBe(false)
    expect(garage.fov()).toBeCloseTo(garageVerticalFov(59, 2))
    wheel(-1000)
    expect(garage.fov()).toBeCloseTo(garageVerticalFov(30, 2))
    wheel(1000)
    expect(garage.fov()).toBeCloseTo(garageVerticalFov(64, 2))
    expect(controls.getDistance()).toBe(distance)
    camera.aspect = 1
    expect(garage.fov()).toBeCloseTo(64)
  })

  it('keeps the elliptical orbit and restores the original armor pose on exit', () => {
    const { camera, controls, garage } = setup()
    const stockPosition = camera.position.clone()
    garage.sync(true, true)
    camera.position.copy(controls.target).add(camera.up)
    garage.limitDistance()
    expect(controls.getDistance()).toBeCloseTo(12.09 * 0.73)
    camera.position.copy(controls.target).setZ(100)
    garage.limitDistance()
    expect(controls.getDistance()).toBeCloseTo(garageRadiusAtElevation(0))
    garage.setDistance(7)
    expect(controls.getDistance()).toBeCloseTo(7)
    garage.sync(false, true)
    expect(controls.maxDistance).toBe(500)
    expect(controls.enableZoom).toBe(true)
    expect(controls.target.toArray()).toEqual([0, 0, 0])
    expect(camera.position.toArray()).toEqual(stockPosition.toArray())
  })

  it('leaves open-stage distance and orbit limits untouched before and after a garage', () => {
    const { camera, controls, garage } = setup()
    const stockPosition = camera.position.clone()
    garage.limitDistance()
    expect(controls.maxDistance).toBe(500)
    expect(camera.position.toArray()).toEqual(stockPosition.toArray())

    garage.sync(true, true)
    garage.sync(false, true)
    camera.position.set(0, 2, 75)
    garage.limitDistance()
    expect(controls.maxDistance).toBe(500)
    expect(camera.position.toArray()).toEqual([0, 2, 75])
  })

  it('leaves a recorded battle camera in place when the scene enters overview', () => {
    const { camera, controls, garage } = setup()
    garage.sync(true, true)
    controls.maxDistance = 1e6
    controls.minDistance = 0.5
    camera.position.set(80, 120, 160)
    garage.sync(false, false)
    expect(controls.maxDistance).toBe(1e6)
    expect(controls.minDistance).toBe(0.5)
    expect(controls.enableZoom).toBe(true)
    expect(camera.position.toArray()).toEqual([80, 120, 160])
  })
})
