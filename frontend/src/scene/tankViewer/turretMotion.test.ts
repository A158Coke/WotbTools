import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { setupAttachmentAnimation } from './cosmeticMotion.js'

function fixture() {
  const root = new THREE.Group()
  const joint = new THREE.Bone()
  joint.name = 'cover'
  root.add(joint)
  const clip = new THREE.AnimationClip('open', 1.5, [
    new THREE.VectorKeyframeTrack('cover.position', [0, 1.5], [0, 0, 0, 1.5, 0, 0]),
  ])
  const clock = { duration: 1.5, playbackRate: 1, rewindOnFinish: false }
  clip.userData.wotbMotionClock = clock
  const open = { period: 1, thresholdDeg: 100 }
  root.userData.wotbTurretMotion = { schema: 1, bindings: { open } }
  let angle = NaN
  const create = () => setupAttachmentAnimation(root, [clip], () => angle)!
  return { root, joint, clip, clock, open, create, set(value: number) { angle = value } }
}

describe('turret-controlled paint motion', () => {
  it('samples the signed, wrapped angle on alarms and resumes from the current frame', () => {
    const view = fixture(), other = fixture()
    const a = view.create(), b = other.create()
    expect(a.partial).toBe(true)
    other.set(99.99)
    for (const [time, angle, pose] of [
      [0, 0, 0], [.5, 100, 0], [1, 260, 0], [1.5, 45, .5], [2, 0, 1],
      [2.5, -100, .5], [3.5, 120, .5], [5, 0, 1.5], [5.5, 0, 1],
    ]) {
      view.set(angle)
      a.update(12 + time)
      b.update(12 + time)
      expect(view.joint.position.x).toBeCloseTo(pose)
      expect(other.joint.position.x).toBe(0)
    }
    for (const time of [2.25, 5.5, 2.25]) {
      a.sample(time)
      expect(view.joint.position.x).toBeCloseTo(time === 5.5 ? 1 : .75)
    }
    a.update(13.5)
    expect(view.joint.position.x).toBeCloseTo(.5)
    a.restart()
    a.update(1)
    a.update(6.5)
    expect(view.joint.position.x).toBe(0)
    a.dispose()
    b.dispose()
  })

  it('never backfills a missing alarm with a later input or replays skipped cycles', () => {
    const f = fixture(), a = f.create()
    a.update(0)
    f.set(120)
    a.update(1000000.5)
    expect(f.joint.position.x).toBe(0)
    a.update(1000001.5)
    expect(f.joint.position.x).toBeCloseTo(.5)
    f.set(NaN)
    a.update(1000002)
    a.update(1000005)
    expect(f.joint.position.x).toBeCloseTo(1)
    a.dispose()
  })

  it('uses the absolute deadline and the last observation at that instant', () => {
    const f = fixture()
    f.open.period = .1
    f.open.thresholdDeg = 72
    const a = f.create()
    f.set(0)
    a.update(31.111)
    const deadline = 31.111 + 3 * .1
    a.update(deadline)
    f.set(72)
    a.update(deadline)
    f.set(0)
    a.update(deadline + 1e-9)
    a.update(deadline + .05)
    expect(f.joint.position.x).toBeCloseTo(.05)
    a.dispose()
  })

  it('does not loop an unverified driver or override an authored schedule', () => {
    for (const fault of ['no-input', 'period', 'angle', 'clock', 'tracks', 'version', 'duplicate', 'cue']) {
      const { root, clip, joint, clock, open } = fixture()
      if (fault === 'period') open.period = 0
      if (fault === 'angle') open.thresholdDeg = 181
      if (fault === 'clock') clock.rewindOnFinish = true
      if (fault === 'tracks') clip.tracks.push(clip.tracks[0])
      if (fault === 'version') root.userData.wotbTurretMotion.schema = 2
      if (fault === 'cue') root.userData.wotbAttachmentMotion = { open: [{ at: 1.75, repeats: 1 }] }
      const clips = fault === 'duplicate' ? [clip, clip] : [clip]
      const a = setupAttachmentAnimation(root, clips, fault === 'no-input' ? undefined : () => 140)!
      expect(a.partial).toBe(true)
      a.update(0)
      a.update(2)
      expect(joint.position.x).toBeCloseTo(fault === 'cue' ? .25 : 0)
      a.dispose()
    }
  })
})
