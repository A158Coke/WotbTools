import { MathUtils, Vector2, Vector3 } from 'three'
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import type { PerspectiveCamera } from 'three'

// Data/optionsGlobal.yaml, Hangar 3D. The client zooms by changing its
// horizontal FOV and orbits on a radius scaled along the vertical axis.
const DEFAULT_RADIUS = 12.09
const VERTICAL_RADIUS_RATIO = 0.73
const DEFAULT_PITCH = 20.1
const MIN_PITCH = 5.86
const MAX_PITCH = 67.9
const MIN_FOV = 30
const MAX_FOV = 64
const FOV_PER_PIXEL = 0.1
const TARGET_Y = 1.17

export function garageVerticalFov(horizontalFov: number, aspect: number) {
  return MathUtils.radToDeg(2 * Math.atan(Math.tan(MathUtils.degToRad(horizontalFov / 2)) / aspect))
}

function nativePolarAngle(pitch: number) {
  const elevation = Math.atan(VERTICAL_RADIUS_RATIO * Math.tan(MathUtils.degToRad(pitch)))
  return Math.PI / 2 - elevation
}

export function garageRadiusAtElevation(elevation: number) {
  return DEFAULT_RADIUS / Math.hypot(Math.cos(elevation), Math.sin(elevation) / VERTICAL_RADIUS_RATIO)
}

export function createGarageCamera(camera: PerspectiveCamera, controls: OrbitControls<PerspectiveCamera>, canvas: HTMLElement) {
  const offset = new Vector3()
  const touches = new Map<number, Vector2>()
  let previous: {
    maxDistance: number
    minPolarAngle: number
    maxPolarAngle: number
    enableZoom: boolean
    enablePan: boolean
    target: Vector3
    position: Vector3
  } | undefined
  let horizontalFov = MAX_FOV
  let appliedMaxDistance = DEFAULT_RADIUS
  let requestedDistance = DEFAULT_RADIUS

  function limitDistance() {
    if (!previous) return
    offset.subVectors(camera.position, controls.target)
    const distance = offset.length()
    const elevation = distance ? Math.asin(MathUtils.clamp(offset.y / distance, -1, 1)) : 0
    appliedMaxDistance = garageRadiusAtElevation(elevation)
    controls.maxDistance = appliedMaxDistance
    const clamped = MathUtils.clamp(requestedDistance, controls.minDistance, appliedMaxDistance)
    if (distance > 0 && Math.abs(distance - clamped) > 1e-8) {
      camera.position.copy(controls.target).add(offset.setLength(clamped))
      camera.updateMatrixWorld()
    }
  }

  function sync(active: boolean, restorePose: boolean) {
    if (active && !previous) {
      previous = {
        maxDistance: controls.maxDistance,
        minPolarAngle: controls.minPolarAngle,
        maxPolarAngle: controls.maxPolarAngle,
        enableZoom: controls.enableZoom,
        enablePan: controls.enablePan,
        target: controls.target.clone(),
        position: camera.position.clone(),
      }
      horizontalFov = MAX_FOV
      requestedDistance = DEFAULT_RADIUS
      controls.enableZoom = false
      controls.enablePan = false
      controls.minPolarAngle = nativePolarAngle(MAX_PITCH)
      controls.maxPolarAngle = nativePolarAngle(MIN_PITCH)
      const yaw = controls.getAzimuthalAngle()
      const pitch = MathUtils.degToRad(DEFAULT_PITCH)
      const xz = DEFAULT_RADIUS * Math.cos(pitch)
      controls.target.set(0, TARGET_Y, 0)
      camera.position.copy(controls.target).add(offset.set(
        Math.sin(yaw) * xz, DEFAULT_RADIUS * VERTICAL_RADIUS_RATIO * Math.sin(pitch), Math.cos(yaw) * xz,
      ))
      controls.maxDistance = DEFAULT_RADIUS
      limitDistance()
    } else if (!active && previous) {
      const { target, position, maxDistance, ...settings } = previous
      Object.assign(controls, settings)
      if (controls.maxDistance === appliedMaxDistance) controls.maxDistance = maxDistance
      if (restorePose) {
        controls.target.copy(target)
        camera.position.copy(position)
      }
      previous = undefined
      touches.clear()
    }
  }

  function zoom(deltaPixels: number) {
    horizontalFov = MathUtils.clamp(horizontalFov + deltaPixels * FOV_PER_PIXEL, MIN_FOV, MAX_FOV)
  }

  function wheel(event: WheelEvent) {
    if (!previous || !controls.enabled) return
    event.preventDefault()
    const pixelsPerUnit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 100 : 1
    zoom(event.deltaY * pixelsPerUnit)
  }

  function pointerDown(event: PointerEvent) {
    if (previous && event.pointerType === 'touch') touches.set(event.pointerId, new Vector2(event.clientX, event.clientY))
  }

  function pointerMove(event: PointerEvent) {
    const point = touches.get(event.pointerId)
    if (!point) return
    const other = touches.size === 2 ? [...touches.values()].find(value => value !== point) : undefined
    const before = other ? point.distanceTo(other) : 0
    point.set(event.clientX, event.clientY)
    if (other && controls.enabled) zoom(before - point.distanceTo(other))
  }

  function pointerEnd(event: PointerEvent) {
    touches.delete(event.pointerId)
  }

  canvas.addEventListener('wheel', wheel, { passive: false })
  canvas.addEventListener('pointerdown', pointerDown)
  canvas.addEventListener('pointermove', pointerMove)
  canvas.addEventListener('pointerup', pointerEnd)
  canvas.addEventListener('pointercancel', pointerEnd)
  canvas.addEventListener('lostpointercapture', pointerEnd)

  return {
    sync,
    limitDistance,
    setDistance(distance: number) {
      if (previous) {
        requestedDistance = distance
        limitDistance()
      }
    },
    active: () => !!previous,
    fov: () => garageVerticalFov(horizontalFov, camera.aspect),
    dispose() {
      canvas.removeEventListener('wheel', wheel)
      canvas.removeEventListener('pointerdown', pointerDown)
      canvas.removeEventListener('pointermove', pointerMove)
      canvas.removeEventListener('pointerup', pointerEnd)
      canvas.removeEventListener('pointercancel', pointerEnd)
      canvas.removeEventListener('lostpointercapture', pointerEnd)
    },
  }
}
