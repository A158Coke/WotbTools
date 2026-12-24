// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { installTimeScrubHandler } from './shotReplayScrub.js'
import { interpTick, lerpTl } from './shotReplayInterp.js'

function pose(dt, x, render = false) {
  return { dt, pos: [x, 0, 0], yaw: 0, roll: 0, render }
}

function setup(shot = {}) {
  const slider = document.createElement('input')
  slider.id = 'time-scrub'
  document.body.append(slider)
  const ctx = {
    s: { tick_samples: [pose(0, 0, true), pose(-1, -1), pose(-.01, 20)], ...shot },
    cx: 2, cy: 1, cz: 0, tPos: [2, 1, 0], tankModel: new THREE.Group(), armorModel: new THREE.Group(),
    rig: { updateTurretGun: vi.fn() }, currentShot: () => true,
    jc: { doPenetrationCheck: vi.fn(), setShotRay: vi.fn(), clearShotRay: vi.fn() },
    dbgInfo: vi.fn(), fmt3: (...values) => values.join('/'),
  }
  window.__worldTickCtx = { launch: new THREE.Vector3(-10, 0, 0), lvDir: new THREE.Vector3(1, 0, 0), rayFar: 20 }
  window.__debugOn = true
  window.__worldImpactMk = new THREE.Group()
  const refresh = installTimeScrubHandler(ctx)
  const move = ms => {
    slider.value = String(ms)
    slider.dispatchEvent(new Event('input'))
  }
  return { ctx, move, slider, refresh }
}

afterEach(() => {
  vi.useRealTimers()
  for (const key of ['__worldTickCtx', '__debugOn', '__worldImpactMk', '__worldPenMode', '__worldSegMk',
    '__shooterModel', '__shooterData', '__fireGunDegT']) delete window[key]
  document.body.replaceChildren()
})

it('interpolates the short arc across the seam and clamps outside the recorded interval', () => {
  const a = Math.PI - .1, b = .1 - Math.PI
  const keys = [[-1, a], [1, b]]
  expect(lerpTl(keys, 0, true)).toBeCloseTo(Math.PI)
  expect(lerpTl(keys.toReversed().map(([t, v]) => [-t, v]), 0, true)).toBeCloseTo(-Math.PI)
  expect(lerpTl(keys, 0)).toBeCloseTo(0)
  expect(lerpTl(keys, -2)).toBe(a)
  expect(lerpTl(keys, 2)).toBe(b)
  expect(lerpTl([[0, 4], [0, 5]], 0)).toBe(4)
  expect(lerpTl([keys[0]], 0)).toBeNull()
  expect(interpTick([{ ...pose(-1, 1), yaw: a }, { ...pose(1, 2), yaw: b }], 0).yaw).toBeCloseTo(Math.PI)
})

it('uses relative fallback ticks, preserves the gun fallback and prefers the recorded part over nearer plates', () => {
  const { ctx, move } = setup({ target_turret_timeline: [[-1, 0], [0, Math.PI / 2]], server_part_index: 2 })
  window.__fireGunDegT = 6
  const plate = (x, section, original) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial())
    mesh.position.x = x
    mesh.userData = { armorSection: section, armorSectionOrig: original }
    ctx.armorModel.add(mesh)
  }
  // The GLB frame turns local +X towards world -X at zero vehicle yaw.
  plate(3, 'deco')
  plate(1, 'hull')
  plate(-1, 'spaced', 'turret')
  move(-500)
  expect(ctx.tankModel.position.toArray()).toEqual([-.5, 0, 0])
  expect(ctx.rig.updateTurretGun).toHaveBeenCalledWith(-45, 6)
  expect(window.__worldImpactMk.visible).toBe(true)
  expect(window.__worldImpactMk.position.x).toBeCloseTo(0)
  expect(ctx.dbgInfo.mock.lastCall.at(-1)).toContain('部件P2')
  ctx.s.server_part_index = 3
  move(0)
  expect(window.__worldImpactMk.position.x).toBeCloseTo(-1.5)
  expect(ctx.dbgInfo.mock.lastCall.at(-1)).not.toContain('部件')
  const p1 = new THREE.Object3D()
  p1.position.set(3, 2, 1)
  window.__worldSegMk = { p1, update: vi.fn() }
  move(0)
  expect(window.__worldImpactMk.position.toArray()).toEqual([3, 2, 1])
  expect(ctx.dbgInfo.mock.lastCall.at(-1)).toContain('DecodeShotSegment P1')
})

it('cancels superseded timers, takes the last valid drag and rebinds only the current panel', () => {
  vi.useFakeTimers()
  const { ctx, move, slider, refresh } = setup()
  window.__worldPenMode = true
  move(-500)
  const old = slider.oninput
  const latest = installTimeScrubHandler(ctx)
  refresh()
  old()
  vi.advanceTimersByTime(110)
  expect(ctx.jc.doPenetrationCheck).not.toHaveBeenCalled()
  move(-300)
  move(-100)
  latest()
  vi.advanceTimersByTime(110)
  expect(ctx.jc.doPenetrationCheck).toHaveBeenCalledOnce()
  expect(ctx.jc.clearShotRay).toHaveBeenCalledOnce()
  expect(ctx.armorModel.position.x).toBeCloseTo(-.1)
  move(-600)
  window.__worldTickCtx = { ...window.__worldTickCtx }
  vi.advanceTimersByTime(110)
  expect(ctx.jc.doPenetrationCheck).toHaveBeenCalledOnce()
})
