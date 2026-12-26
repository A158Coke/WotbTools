import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { setupAttachmentAnimation, setupCosmeticMotion, textureScroll } from './cosmeticMotion.js'

const scrollExtras = { speed: [6, 0], offset: [0, 0] }
const haloExtras = { speed: [6, 0], offset: [0, 0], additiveTint: [0.48, 0.95, 1.89, 1] }

describe('attachment texture scroll extras', () => {
  it('validates the exported extra shape and rejects malformed payloads', () => {
    expect(textureScroll(scrollExtras)).toEqual({ speed: [6, 0], offset: [0, 0] })
    expect(textureScroll({ speed: [0, 0], offset: [0.5, -0.25] })?.offset).toEqual([0.5, -0.25])
    expect(textureScroll(haloExtras)?.additiveTint).toEqual([0.48, 0.95, 1.89, 1])
    expect(textureScroll({ speed: [0, 0], offset: [0, 0] })).toBeNull()
    expect(textureScroll({ speed: [1], offset: [0, 0] })).toBeNull()
    expect(textureScroll({ speed: ['x', 0], offset: [0, 0] })).toBeNull()
    expect(textureScroll({ speed: [1, 0], offset: [0, 0], additiveTint: [1, 2, 3] })).toBeNull()
    expect(textureScroll(null)).toBeNull()
  })
})

describe('attachment cosmetic motion', () => {
  it('samples the first offset, repeated completion pairs and same-instant reentry in clip seconds', () => {
    const root = new THREE.Group()
    const node = new THREE.Bone()
    node.name = 'arm'
    root.add(node)
    const clip = new THREE.AnimationClip('intro', 5, [
      new THREE.VectorKeyframeTrack('arm.position', [0, 5], [0, 0, 0, 5, 0, 0]),
    ])
    clip.userData.wotbMotionClock = { duration: 5, playbackRate: 2, rewindOnFinish: true }
    const start = { at: .5, repeats: 1, frameOffset: 2, restartFrame: 1 }
    root.userData.wotbAttachmentMotion = {
      intro: [start, { at: 5, repeats: 1, restartFrame: 1 }, { at: 10, repeats: 0 }],
    }
    const player = setupAttachmentAnimation(root, [clip])!
    expect(player.partial).toBe(false)
    for (const [t, x] of [[0, 0], [.5, 2], [1.999, 4.998], [2, 1], [4, 1], [5, 0], [7.5, 1], [10, 0], [2, 1]]) {
      player.sample(t)
      expect(node.position.x).toBeCloseTo(x)
    }
    player.dispose()
    for (const bad of [{ frameOffset: NaN }, { restartFrame: 5 }, { repeats: -1 }, { restartFrame: -1 }]) {
      root.userData.wotbAttachmentMotion = { intro: [{ ...start, ...bad }] }
      const blocked = setupAttachmentAnimation(root, [clip])!
      expect(blocked.partial).toBe(true)
      blocked.sample(1)
      expect(node.position.x).toBe(0)
      blocked.dispose()
    }
  })

  it('uses independent clip clocks including the hold after the last key and rejects an invalid sibling', () => {
    const model = new THREE.Group()
    const joint = (name: string, duration: number, playbackRate: number, rewindOnFinish: boolean) => {
      const node = new THREE.Bone()
      node.name = name
      model.add(node)
      const clip = new THREE.AnimationClip(name, 1, [
        new THREE.VectorKeyframeTrack(name + '.position', [0, 1], [0, 0, 0, 2, 0, 0]),
      ])
      clip.userData.wotbMotionClock = { duration, playbackRate, rewindOnFinish }
      return { node, clip }
    }
    const slow = joint('slow', 2, 0.5, false)
    const fast = joint('fast', 1, 2, true)
    const bad = joint('bad', .5, 1, false)
    model.userData.wotbAttachmentMotion = { fast: [{ at: .5, repeats: 1 }] }
    const motion = setupAttachmentAnimation(model, [slow.clip, fast.clip, bad.clip])!
    expect(motion.partial).toBe(true)
    for (const [time, x, y] of [[0, 0, 0], [.75, .75, 1], [1, 1, 0], [3, 2, 0], [4, 0, 0], [.75, .75, 1]]) {
      motion.sample(time)
      expect(slow.node.position.x).toBeCloseTo(x)
      expect(fast.node.position.x).toBeCloseTo(y)
      expect(bad.node.position.x).toBe(0)
    }
    motion.dispose()
    expect(slow.node.position.x).toBe(0)
  })

  it('plays the GLB joint track and restarts at the authored loop frame', () => {
    const model = new THREE.Group()
    model.userData.wotbAttachmentLoopStart = 3
    const joint = new THREE.Object3D()
    joint.name = 'attachmentJoint'
    model.add(joint)
    const clip = new THREE.AnimationClip('Holiday Magic', 11, [
      new THREE.VectorKeyframeTrack('attachmentJoint.position', [0, 3, 11], [0, 0, 0, 3, 0, 0, 11, 0, 0]),
    ])
    const motion = setupAttachmentAnimation(model, [clip])!
    motion.update(100)
    expect(joint.position.x).toBe(0)
    motion.update(104)
    expect(joint.position.x).toBeCloseTo(4)
    motion.update(111)
    expect(joint.position.x).toBe(3)
    motion.update(112)
    expect(joint.position.x).toBeCloseTo(4)
    motion.dispose()
    motion.update(115)
    expect(joint.position.x).toBe(0)
  })

  it('plays active joint tracks through their own loop and skips inactive targets', () => {
    const model = new THREE.Group()
    const short = new THREE.Object3D()
    short.name = 'short'
    const long = new THREE.Object3D()
    long.name = 'long'
    model.add(short, long)
    const track = (name: string, duration: number) => new THREE.VectorKeyframeTrack(
      name + '.position', [0, duration], [0, 0, 0, duration, 0, 0],
    )
    const shortClip = new THREE.AnimationClip('short', 2, [track('short', 2), track('inactive', 2)])
    const longClip = new THREE.AnimationClip('long', 3, [track('long', 3)])
    const motion = setupAttachmentAnimation(model, [shortClip, longClip])
    motion?.update(0)
    motion?.update(3.5)
    expect(short.position.x).toBeCloseTo(1.5)
    expect(long.position.x).toBeCloseTo(0.5)
    motion?.dispose()
    expect(setupAttachmentAnimation(new THREE.Group(), [shortClip])).toBeNull()
  })

  it('starts event-controlled joint tracks at their delay and holds the end of a one-shot', () => {
    const model = new THREE.Group()
    const joint = new THREE.Object3D()
    joint.name = 'rotator'
    joint.position.x = 4
    model.add(joint)
    model.userData.wotbAttachmentMotion = { rotate: [{ at: 2, repeats: 1 }, { at: 5, repeats: 1 }] }
    const clip = new THREE.AnimationClip('rotate', 1, [
      new THREE.VectorKeyframeTrack('rotator.position', [0, 1], [0, 0, 0, 2, 0, 0]),
    ])
    const motion = setupAttachmentAnimation(model, [clip])!
    motion.update(10)
    motion.update(11.9)
    expect(joint.position.x).toBe(4)
    motion.update(12.5)
    expect(joint.position.x).toBeCloseTo(1)
    motion.update(14)
    expect(joint.position.x).toBeCloseTo(2)
    motion.update(15.1)
    expect(joint.position.x).toBeCloseTo(0.2)
    motion.dispose()
  })

  it('keeps stopped props at rest when the same event starts a different prop', () => {
    const model = new THREE.Group()
    const first = new THREE.Object3D()
    const second = new THREE.Object3D()
    first.name = 'first'
    second.name = 'second'
    model.add(first, second)
    model.userData.wotbAttachmentMotion = {
      first: [{ at: 0, repeats: 1 }, { at: 0.75, repeats: 0 }],
      second: [{ at: 0, repeats: 0 }, { at: 0.75, repeats: 1 }],
    }
    const clips = [first, second].map(node => new THREE.AnimationClip(node.name, 1, [
      new THREE.VectorKeyframeTrack(node.name + '.position', [0, 1], [0, 0, 0, 1, 0, 0]),
    ]))
    const motion = setupAttachmentAnimation(model, clips)!
    motion.update(10)
    motion.update(10.5)
    expect(first.position.x).toBeCloseTo(0.5)
    expect(second.position.x).toBe(0)
    motion.update(11)
    expect(first.position.x).toBe(0)
    expect(second.position.x).toBeCloseTo(0.25)
    motion.update(10.75)
    expect([first.position.x, second.position.x]).toEqual([0, 0])
    motion.update(10.5)
    expect([first.position.x, second.position.x]).toEqual([0.5, 0])
    motion.dispose()
  })

  it('rejects malformed cues while an omitted and a constant track still play', () => {
    const model = new THREE.Group()
    const joints = ['invalid', 'loop', 'constant'].map(name => {
      const joint = new THREE.Group()
      joint.name = name
      return joint
    })
    model.add(...joints)
    model.userData.wotbAttachmentMotion = { invalid: { at: 0 }, constant: [{ at: 1, repeats: -1 }] }
    const clips = joints.map(({ name }) => {
      const track = name === 'constant'
        ? new THREE.VectorKeyframeTrack(name + '.position', [0], [3, 0, 0])
        : new THREE.VectorKeyframeTrack(name + '.position', [0, 1], [0, 0, 0, 1, 0, 0])
      return new THREE.AnimationClip(name, -1, [track])
    })
    const motion = setupAttachmentAnimation(model, clips)!
    motion.update(0)
    motion.update(1.5)
    expect(joints.map(joint => joint.position.x)).toEqual([0, 0.5, 3])
    motion.update(0.5)
    expect(joints.map(joint => joint.position.x)).toEqual([0, 0.5, 0])
    motion.dispose()
  })

  it('holds the fired pose after one play while the base motion keeps looping', () => {
    const model = new THREE.Group()
    const base = new THREE.Object3D()
    base.name = 'base'
    const firing = new THREE.Object3D()
    firing.name = 'firing'
    model.add(base, firing)
    model.userData.wotbAttachmentOnce = ['shoot']
    const clip = (name: string, joint: string, duration: number) => new THREE.AnimationClip(name, duration, [
      new THREE.VectorKeyframeTrack(joint + '.position', [0, duration], [0, 0, 0, duration, 0, 0]),
    ])
    const motion = setupAttachmentAnimation(model, [clip('base', 'base', 3), clip('shoot', 'firing', 1)])!
    motion.update(10)
    motion.update(10.5)
    expect(firing.position.x).toBeCloseTo(0.5)
    motion.update(11.5)
    motion.update(13.5)
    expect(firing.position.x).toBeCloseTo(1)
    expect(base.position.x).toBeCloseTo(0.5)
    motion.update(10.25)
    expect(firing.position.x).toBeCloseTo(0.25)
    expect(base.position.x).toBeCloseTo(0.25)
    motion.update(11)
    expect(firing.position.x).toBeCloseTo(1)
    expect(base.position.x).toBeCloseTo(1)
    motion.restart()
    motion.update(99)
    expect(firing.position.x).toBe(0)
    expect(base.position.x).toBe(0)
    motion.dispose()
  })

  it('applies angular alpha fading to stationary additive materials', () => {
    const source = new THREE.MeshStandardMaterial({ map: new THREE.Texture() })
    source.userData.wotbTextureScroll = { speed: [0, 0], offset: [0, 0],
      additiveTint: [1, 1, 1, 1], angleBlend: [0.7, 1, 0.2, 1] }
    const model = new THREE.Group()
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), source)
    model.add(mesh)
    const motion = setupCosmeticMotion(model)!
    const halo = mesh.material as unknown as THREE.MeshBasicMaterial
    const shader = { vertexShader: THREE.ShaderLib.basic.vertexShader,
      fragmentShader: THREE.ShaderLib.basic.fragmentShader, uniforms: {} }
    halo.onBeforeCompile(shader as never, null as never)
    expect(halo.blending).toBe(THREE.AdditiveBlending)
    expect(shader.vertexShader).toContain('vWotbHaloView = mvPosition.xyz;')
    expect(shader.fragmentShader).toContain('diffuseColor.a *= pow(wotbAngle, wotbAngleBlend.w);')
    motion.dispose()
    expect(mesh.material).toBe(source)
  })

  it('fades a stationary alpha-blended mesh without changing its blending equation', () => {
    const source = new THREE.MeshBasicMaterial({ map: new THREE.Texture(), transparent: true, depthWrite: false })
    source.userData.wotbTextureScroll = { speed: [0, 0], offset: [0, 0], angleBlend: [0, 1, 0, 1] }
    const group = new THREE.Group()
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(), source)
    group.add(mesh)
    const motion = setupCosmeticMotion(group)!
    const shader = { vertexShader: THREE.ShaderLib.basic.vertexShader,
      fragmentShader: THREE.ShaderLib.basic.fragmentShader, uniforms: {} }
    mesh.material.onBeforeCompile(shader as never, null as never)
    expect(mesh.material.blending).toBe(THREE.NormalBlending)
    expect(mesh.material.depthWrite).toBe(false)
    expect(shader.fragmentShader).toContain('diffuseColor.a *= pow(wotbAngle, wotbAngleBlend.w);')
    motion.dispose()
    expect(mesh.material).toBe(source)
  })

  it('keeps plain attachments untouched', () => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
    const model = new THREE.Group()
    model.add(mesh)
    expect(setupCosmeticMotion(model)).toBeNull()
  })

  it('converts halo materials to unlit additive and scrolls cloned UV0 textures', () => {
    const map = new THREE.Texture()
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(),
      Object.assign(new THREE.MeshStandardMaterial({ map }), { userData: { wotbTextureScroll: haloExtras } }))
    const model = new THREE.Group()
    model.add(mesh)
    const motion = setupCosmeticMotion(model)
    expect(motion).not.toBeNull()
    const halo = mesh.material as unknown as THREE.MeshBasicMaterial
    expect(halo.isMeshBasicMaterial).toBe(true)
    expect(halo.blending).toBe(THREE.AdditiveBlending)
    expect(halo.depthWrite).toBe(false)
    expect(halo.color.r).toBeCloseTo(0.48)
    expect(halo.color.b).toBeGreaterThan(1)
    expect(halo.map).not.toBe(map)
    expect(halo.map!.wrapS).toBe(THREE.RepeatWrapping)
    motion!.update(0.25)
    expect(halo.map!.offset.x).toBeCloseTo(0.5) // 6 * 0.25 = 1.5 wraps through x - floor(x) to 0.5
    motion!.update(2)
    expect(halo.map!.offset.x).toBeCloseTo(0) // 6 * 2 = 12 -> frac 0
    const v = new THREE.Texture()
    const negative = new THREE.Mesh(new THREE.BoxGeometry(),
      Object.assign(new THREE.MeshStandardMaterial({ map: v }),
        { userData: { wotbTextureScroll: { speed: [0, -2.46], offset: [0.5, 0] } } }))
    model.add(negative)
    const motion2 = setupCosmeticMotion(model)
    motion2!.update(0.5)
    const offset = (negative.material as THREE.MeshStandardMaterial).map!.offset
    expect(offset.y).toBeCloseTo(0.77) // -2.46 * 0.5 = -1.23 wraps through x - floor(x) to 0.77
    expect(offset.x).toBeCloseTo(0.5)
  })

  it('stops advancing after disposal and restores the authored materials', () => {
    const map = new THREE.Texture()
    const haloMesh = new THREE.Mesh(new THREE.BoxGeometry(),
      Object.assign(new THREE.MeshStandardMaterial({ map }), { userData: { wotbTextureScroll: haloExtras } }))
    const scrollMesh = new THREE.Mesh(new THREE.BoxGeometry(),
      Object.assign(new THREE.MeshStandardMaterial({ map }),
        { userData: { wotbTextureScroll: { speed: [0.2, 0.025], offset: [0, 0] } } }))
    const model = new THREE.Group()
    model.add(haloMesh, scrollMesh)
    const originalHalo = haloMesh.material as THREE.MeshStandardMaterial
    const originalScroll = scrollMesh.material as THREE.MeshStandardMaterial
    const motion = setupCosmeticMotion(model)
    motion!.update(1)
    const scrolled = scrollMesh.material as THREE.MeshStandardMaterial
    expect(scrolled.map).not.toBe(map)
    expect(scrolled.map!.offset.y).toBeCloseTo(0.025)
    expect((haloMesh.material as unknown as THREE.MeshBasicMaterial).map!.offset.x).toBeCloseTo(0)
    motion!.dispose()
    expect(haloMesh.material).toBe(originalHalo)
    expect(scrollMesh.material).toBe(originalScroll)
    expect(originalHalo.map).toBe(map)
    expect(originalScroll.map).toBe(map)
    motion!.update(3) // must not throw or advance disposed clones
    expect((scrollMesh.material as THREE.MeshStandardMaterial).map!.offset.x).toBe(0)
  })
})
