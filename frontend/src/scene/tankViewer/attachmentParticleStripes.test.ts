import * as THREE from 'three'
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { describe, expect, it, vi } from 'vitest'
import { disposeObject3D } from '../materialDispose.js'
import { setupParticleEffects } from './cosmeticParticles.js'
import { setupAttachmentAnimation } from './cosmeticMotion.js'
import { buildAttachmentParticleStripes, stripeAtlasUv } from './attachmentParticleStripes.js'

const flat = (value: number) => ({ keys: [[0, value, 0, 0]], hold: [0] })

function stripeParser(getDependency = async (_type: string, _index: number) => new THREE.Texture()) {
  return { getDependency } as GLTF['parser']
}

function stripe() {
  return {
    name: 'Soul trail', texture: 0, rect: [0, 0, 1, 1], matrix: new THREE.Matrix4().toArray(),
    blend: 'alpha', basis: 17, start: 0, end: 100, duration: 100, offset: 0, prewarm: 1,
    alpha: 1, life: 0.7, width: 0.08, step: 0.01, tile: 0.3, scrollU: 0, scrollV: -0.3,
    fadeFront: 0.2, fadeBack: 0.2, perspective: true, randomOffset: true, softDepthSlope: 4,
    widthCurve: flat(1), color: Array.from({ length: 4 }, () => flat(1)), tint: Array.from({ length: 4 }, () => flat(1)),
    lod: { distances: [3, 35, 75, 150], active: [false, true, true, false] },
    parent: {
      rate: 5, rateVariation: 5, life: 0.6, lifeVariation: 1, speed: 5, speedVariation: 0,
      start: 0, end: 100, radius: 0.2, basis: [0, 0, 0, 1], power: 1,
      forces: [
        { kind: 'drag', timing: 'const', power: [flat(6), flat(6), flat(6)], turbulence: flat(0),
          direction: [0, 0, 1], center: [0, 0, 0], radius: 1, randomTarget: false, kill: false,
          frequency: 0, turbulenceFrequency: 0, bias: 1, backward: 0, velocityTurbulence: false },
        { kind: 'wind', timing: 'ovr_prt', power: [flat(1), flat(0), flat(0)], turbulence: flat(2),
          direction: [0, 0, 1], center: [0, 0, 0], radius: 1, randomTarget: false, kill: false,
          frequency: 0, turbulenceFrequency: 0.6, bias: 1, backward: 0, velocityTurbulence: true },
      ],
    },
  }
}

function socketWind(direction: number[], world: boolean) {
  const base = stripe()
  // One birth on tick 1, a single impulse on tick 2, then inertial drift.
  // No turbulence or frequency gain. A non-unit bias must not affect it.
  const wind = { ...base.parent.forces[1], direction, world, window: [0, 2 / 60],
    bias: 4, turbulence: flat(0), turbulenceFrequency: 0, velocityTurbulence: false }
  return {
    ...base, basis: 1, opacity: flat(1), opacityDuration: 3, prewarm: 0, step: .00001, width: .001,
    parent: { ...base.parent, cone: 0, radius: 0, speed: 0, rate: 60, rateVariation: 0,
      end: 1 / 60, life: 3, lifeVariation: 0, forces: [wind] },
  }
}

function headCenter(mesh: THREE.Mesh) {
  const position = mesh.geometry.getAttribute('position')
  expect(mesh.geometry.drawRange.count).toBeGreaterThan(0)
  return new THREE.Vector3().fromBufferAttribute(position, 0)
    .lerp(new THREE.Vector3().fromBufferAttribute(position, 1), .5)
}

describe('socket stripe wind', () => {
  it('keeps world wind on the DAVA axes while local wind follows the mount and joint', async () => {
    const anchor = new THREE.Group(), model = new THREE.Group(), joint = new THREE.Group()
    anchor.add(model)
    model.add(joint)
    model.rotation.x = -Math.PI / 2
    joint.scale.setScalar(.01)
    joint.userData.wotbPathStripes = { schema: 1, layers: [
      socketWind([2, -3, 5], true), socketWind([2, -3, 5], false), socketWind([0, 0, 0], true),
    ] }
    const effect = (await setupParticleEffects(model, stripeParser()))!
    const [world, local, calm] = effect.roots[0].children as THREE.Mesh[]
    const camera = new THREE.PerspectiveCamera()
    camera.position.z = 6
    try {
      for (const [yaw, roll, expected] of [
        [0, 0, [2, 5, 3]], [Math.PI / 2, 0, [3, 5, -2]], [Math.PI / 2, Math.PI / 2, [-2, 5, -3]],
      ] as const) {
        anchor.rotation.y = yaw
        joint.rotation.z = roll
        effect.restart()
        effect.update(0)
        effect.update(3 / 60)
        effect.prepare(camera)
        // 100 * dt² changes speed, the next dt advances position.
        expect(headCenter(world).multiplyScalar(2160).toArray()).toEqual(
          [2, 5, 3].map(n => expect.closeTo(n, 5)))
        expect(headCenter(local).multiplyScalar(2160).toArray()).toEqual(
          expected.map(n => expect.closeTo(n, 5)))
        expect(calm.geometry.drawRange.count).toBe(0)
      }
    } finally {
      disposeObject3D(anchor)
    }
  })

  it('uses the joint pose at the impulse step on direct seeks and checkpoint replay', async () => {
    const anchor = new THREE.Group(), model = new THREE.Group(), joint = new THREE.Group()
    anchor.add(model)
    model.add(joint)
    anchor.rotation.y = Math.PI / 2
    model.rotation.x = -Math.PI / 2
    joint.userData.wotbPathStripes = { schema: 1, layers: [socketWind([1, 0, 0], true)] }
    const effect = (await setupParticleEffects(model, stripeParser()))!
    const mesh = effect.roots[0].children[0] as THREE.Mesh
    const camera = new THREE.PerspectiveCamera()
    camera.position.z = 6
    const pose = (time: number) => { joint.rotation.x = time === 2 / 60 ? Math.PI / 2 : 0 }
    function sample(time: number) {
      effect.update(time, pose)
      effect.prepare(camera)
      return headCenter(mesh).toArray()
    }
    try {
      effect.update(0, pose)
      const at = 75 / 60
      // At tick 2 the +X impulse becomes local +Z. From tick 3 the
      // inherited joint rotation carries that speed into scene +Y.
      const expected = sample(at)
      const center = [0, 73 / 2160, 0].map(n => expect.closeTo(n, 7))
      expect(expected).toEqual(center)
      // The projected edges round to different Float32 coordinates.
      camera.rotation.z = Math.PI / 2
      expect(sample(at)).toEqual(center)
      camera.rotation.z = 0
      expect(sample(at)).toEqual(expected)
      sample(2)
      expect(sample(at)).toEqual(expected)
      expect(sample(3 / 60)).toEqual([0, 1 / 2160, 0].map(n => expect.closeTo(n, 8)))
      expect(sample(at)).toEqual(expected)
    } finally {
      disposeObject3D(anchor)
    }
  })
})

describe('attachment particle stripes', () => {
  it('reconstructs a socket cone through prewarm, a force window and a pose change', async () => {
    const model = new THREE.Group(), joint = new THREE.Group()
    model.add(joint)
    const original = stripe()
    const wind = { ...original.parent.forces[1], window: [0, 1.5], world: true, turbulence: flat(0) }
    const row = { ...original, opacity: flat(1), opacityDuration: 2, prewarm: 1, offset: 2,
      parent: { ...original.parent, cone: Math.PI / 10, radius: 0, forces: [wind] } }
    joint.userData.wotbPathStripes = { schema: 1, layers: [row] }
    const parser = stripeParser()
    const effect = (await setupParticleEffects(model, parser))!
    const camera = new THREE.PerspectiveCamera()
    camera.position.z = 6
    const geometry = (effect.roots[0].children[0] as THREE.Mesh).geometry
    function sample(time: number) {
      const pose = (at: number) => { joint.rotation.y = at * 0.3 }
      pose(time)
      effect.update(time, pose)
      effect.prepare(camera)
      const count = geometry.drawRange.count
      return count ? Array.from(geometry.getAttribute('position').array.slice(0, count + 6)) : []
    }
    expect(effect.partial).toBe(false)
    expect(sample(0)).toEqual([])
    for (let i = 0; i < 180; i++) sample(i / 60)
    const reference = sample(3)
    expect(reference.length).toBeGreaterThan(0)
    sample(5)
    expect(sample(3)).toEqual(reference)
    effect.restart()
    sample(0)
    expect(sample(3)).toEqual(reference)
    disposeObject3D(model)
  })

  it('follows the finite parent path and rewinds the remaining tail without sharing blend state', async () => {
    const scene = new THREE.Scene()
    const layer = { ...stripe(), start: 0, end: 1, prewarm: 0, offset: 2, duration: 1.5, life: 0.5,
      repeatCount: 1, perspective: false, parent: null, opacity: flat(0.75),
      parentPath: Array.from({ length: 60 }, (_, tick) => [tick / 10, 0, 0]) }
    scene.userData.wotbPathStripes = { schema: 1, layers: [
      layer, { ...layer, blend: 'additive', noise: { texture: 1, strength: 0.15 } },
    ] }
    const textures = [new THREE.Texture(), new THREE.Texture()]
    const parser = { getDependency: async (_: string, i: number) => textures[i] } as unknown as GLTF['parser']
    const effect = (await setupParticleEffects(scene, parser))!
    expect(effect.partial).toBe(false)
    const [alpha, fire] = effect.roots[0].children as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>[]
    expect(alpha.material.blending).toBe(THREE.NormalBlending)
    expect(fire.material.blending).toBe(THREE.AdditiveBlending)
    expect(fire.material.uniforms.uNoise.value).toBe(textures[1])
    const camera = new THREE.PerspectiveCamera()
    camera.position.z = 6
    const sample = (time: number) => {
      effect.update(time)
      effect.prepare(camera)
      const count = fire.geometry.drawRange.count
      expect(alpha.geometry.drawRange.count).toBe(count)
      const points = fire.geometry.getAttribute('position')
      return { count, x: (points.getX(0) + points.getX(1)) / 2 }
    }
    sample(0)
    expect(sample(1.999).count).toBe(0)
    const active = sample(2.5)
    expect(active.count).toBeGreaterThan(0)
    expect(active.x).toBeCloseTo(3)
    const tail = sample(3.2)
    expect(tail.count).toBeGreaterThan(0)
    expect(tail.count).toBeLessThan(active.count)
    expect(sample(3.5).count).toBe(0)
    expect(sample(3.2)).toEqual(tail)
    expect(sample(2.5)).toEqual(active)
    disposeObject3D(scene)
  })

  it('separates child fade, path end and drifting edge expiry across a seek', async () => {
    const scene = new THREE.Scene()
    const opacity = { keys: [[0, 1, 0, 0], [1, 0, 0, 0]], hold: [0, 0] }
    const row = { ...stripe(), end: 1, prewarm: 0, duration: 2, life: 1, opacityDuration: 1.5,
      fadeFront: 0, fadeBack: 0, repeatCount: 1, parent: null, opacity, nodeVelocity: [0, 0.2, 0],
      parentPath: Array.from({ length: 60 }, (_, tick) => [tick / 60, 0, 0]) }
    scene.userData.wotbPathStripes = { schema: 1, layers: [row] }
    const parser = stripeParser()
    const effect = (await setupParticleEffects(scene, parser))!
    expect(effect.partial).toBe(false)
    const mesh = effect.roots[0].children[0] as THREE.Mesh
    const camera = new THREE.PerspectiveCamera()
    camera.position.z = 7
    const sample = (t: number) => {
      effect.update(t)
      effect.prepare(camera)
      const pos = mesh.geometry.getAttribute('position')
      return { count: mesh.geometry.drawRange.count, y: (pos.getY(0) + pos.getY(1)) / 2,
        alpha: mesh.geometry.getAttribute('ribbonColor').getW(0) }
    }
    sample(0)
    const tail = sample(1.3)
    expect(tail.count).toBeGreaterThan(0)
    expect(tail.y).toBeGreaterThan(.05)
    expect(tail.alpha).toBeGreaterThan(.2)
    expect(sample(2).count).toBe(0)
    expect(sample(1.3)).toEqual(tail)
    disposeObject3D(scene)
  })

  it('generates both authored bases for a moving joint without scaling width or moving old points', async () => {
    const root = new THREE.Group(), joint = new THREE.Group()
    root.add(joint)
    const base = { ...stripe(), matrix: new THREE.Matrix4().makeScale(111, 111, 111).toArray(),
      basis: 33, end: 1, prewarm: 0, duration: 5, repeatCount: 1, socketHead: true,
      life: .2, parent: null, opacityDuration: 1, opacity: flat(1), perspective: false }
    joint.userData.wotbPathStripes = { schema: 1, layers: [base, { ...base, basis: 32 }] }
    const parser = stripeParser()
    const effect = (await setupParticleEffects(root, parser))!
    expect(effect.partial).toBe(false)
    const [both, single] = effect.roots[0].children as THREE.Mesh[]
    const camera = new THREE.PerspectiveCamera()
    camera.position.z = 7
    const sample = (t: number) => {
      const pose = (at: number) => { joint.position.x = at }
      pose(t)
      effect.update(t, pose)
      effect.prepare(camera)
      const count = both.geometry.drawRange.count
      expect(count).toBe(single.geometry.drawRange.count * 2)
      const positions = both.geometry.getAttribute('position')
      return { count, dx: Math.abs(positions.getX(0) - positions.getX(1)),
        values: Array.from(positions.array.slice(0, count + 12)) }
    }
    sample(0)
    const frame = sample(.8)
    expect(frame.count).toBeGreaterThan(0)
    expect(frame.dx).toBeCloseTo(.08)
    expect(sample(1.05).count).toBeGreaterThan(0)
    expect(sample(1.21).count).toBe(0)
    expect(sample(.8)).toEqual(frame)
    disposeObject3D(root)
  })

  it('projects a moving source using per-point widths and integrated V scroll', async () => {
    const scene = new THREE.Scene()
    const flight = { at: .1, position: [1, 0, 0], velocity: [6, 0, 0], life: 1., size: [1, 1], basis: [0, 0, 0, 1] }
    const layer = { ...stripe(), basis: 32, prewarm: 0, start: 0, end: 1, duration: 2, repeatCount: 1,
      matrix: new THREE.Matrix4().makeTranslation(1, 0, 0).toArray(), parent: null, opacity: flat(1),
      opacityDuration: 1.5, flight: { parents: [flight], forces: [] }, flightIndex: 0,
      widthSamples: Array.from({ length: 60 }, (_, i) => i === 30 ? .5 : .1),
      scrollCurve: flat(.6), scrollV: 0, randomOffset: false, perspective: false }
    scene.userData.wotbPathStripes = { schema: 1, layers: [layer] }
    const parser = stripeParser()
    const effects = (await setupParticleEffects(scene, parser))!
    expect(effects.partial).toBe(false)
    const geometry = (effects.roots[0].children[0] as THREE.Mesh).geometry
    const camera = new THREE.PerspectiveCamera()
    camera.position.z = 6
    const sample = (seconds: number) => {
      effects.update(seconds)
      effects.prepare(camera)
      const points = geometry.getAttribute('position')
      return [points.getX(0), Math.abs(points.getY(0) - points.getY(1)), geometry.getAttribute('ribbonUv').getY(0)]
    }
    sample(0)
    const reference = sample(.5)
    expect(reference[0]).toBeCloseTo(4)
    expect(reference[1]).toBeCloseTo(.5)
    expect(reference[2]).toBeCloseTo(.3)
    sample(2)
    expect(sample(.5)).toEqual(reference)
    disposeObject3D(scene)
  })

  it('keeps valid siblings and flags an invalid path, missing texture or unknown envelope', async () => {
    const good = { ...stripe(), parent: null, prewarm: 0, end: 1, duration: 2, repeatCount: 1,
      opacity: flat(1), parentPath: Array.from({ length: 60 }, () => [0, 0, 0]) }
    const parser = { getDependency: async (_: string, index: number) =>
      index === 0 ? new THREE.Texture() : null } as unknown as GLTF['parser']
    for (const bad of [{ ...good, texture: 1 }, { ...good, parentPath: [] }, { ...good, blend: 'unknown' },
      { ...good, noise: { strength: 1, texture: 1 }, perspective: false }, { ...good, opacity: null }]) {
      const scene = new THREE.Scene()
      scene.userData.wotbPathStripes = { schema: 1, layers: [good, bad] }
      const effect = (await setupParticleEffects(scene, parser))!
      expect(effect.partial).toBe(true)
      expect(effect.roots[0].children).toHaveLength(1)
      disposeObject3D(scene)
    }
    const unknown = new THREE.Scene()
    unknown.userData.wotbPathStripes = { schema: 2, layers: [good] }
    expect((await setupParticleEffects(unknown, parser))?.partial).toBe(true)
  })

  it('applies U scroll after the atlas rectangle and repeats V scroll with a distance offset', () => {
    const rect: [number, number, number, number] = [0.125, 0, 0.625, 1]
    expect(stripeAtlasUv(rect, 0, 2, 0.5, 0.125, -0.25, 0)).toEqual([0.25, 0.75])
    expect(stripeAtlasUv(rect, 1, 2, 0.5, 0.125, -0.25, 0)).toEqual([0.875, 0.75])
    expect(stripeAtlasUv(rect, 0, 2, 0.5, 0.125, -0.25, 0.75)).toEqual([0.25, 0.875])
  })
  it('prewarms a moving soft trail and honors the authored near LOD', async () => {
    const scene = new THREE.Scene()
    scene.userData.attachmentStripes = [stripe()]
    const parser = stripeParser()
    const { group, materials, stripes } = await buildAttachmentParticleStripes({ scene, parser })
    scene.add(group)
    scene.updateMatrixWorld(true)
    expect(materials).toHaveLength(1)
    expect(materials[0].uniforms.uSoftDepthSlope.value).toBe(4)
    const mesh = group.children[0] as THREE.Mesh
    const camera = new THREE.PerspectiveCamera()

    function sample(distance: number, time: number) {
      camera.position.z = distance
      camera.updateMatrixWorld(true)
      materials[0].uniforms.uTime.value = time
      stripes[0].advance()
      stripes[0].prepare(camera)
      const position = mesh.geometry.getAttribute('position').array
      const alpha = mesh.geometry.getAttribute('ribbonColor').array
      const count = mesh.geometry.drawRange.count
      return { count, coordinates: Array.from(position.slice(0, 12)), alpha: Array.from(alpha.slice(0, 128)) }
    }

    const first = sample(6, 0)
    expect(first.count).toBeGreaterThan(30)
    expect(first.alpha.some(value => value > 0 && value < 1)).toBe(true)
    expect(sample(6, 0.15).coordinates).not.toEqual(first.coordinates)
    expect(sample(2, 0.15).count).toBe(0)
    expect(sample(6, 0.15).count).toBeGreaterThan(30)
  })

  it('samples history without drawing and rebuilds only the camera projection on repeated passes', async () => {
    const scene = new THREE.Scene()
    scene.userData.attachmentStripes = [{ ...stripe(), offset: 1, repeatCount: 1, duration: 4, end: 4 }]
    const parser = stripeParser()
    const effect = (await setupParticleEffects(scene, parser))!
    const mesh = effect.roots[0].children[0] as THREE.Mesh
    const main = new THREE.PerspectiveCamera()
    const other = new THREE.PerspectiveCamera()
    main.position.z = 6
    other.position.x = 6
    other.lookAt(0, 0, 0)
    function frame(camera: THREE.Camera) {
      effect.prepare(camera)
      const count = mesh.geometry.drawRange.count
      return { count, positions: Array.from(mesh.geometry.getAttribute('position').array.slice(0, 12)) }
    }
    effect.update(10)
    expect(frame(main).count).toBe(0)
    effect.update(11)
    const start = frame(main)
    expect(start.count).toBeGreaterThan(0)
    effect.update(11.15)
    const later = frame(main)
    expect(later.positions).not.toEqual(start.positions)
    expect(frame(other).positions).not.toEqual(later.positions)
    expect(frame(main)).toEqual(later)
    effect.update(14)
    expect(frame(main).count).toBe(0)
    effect.update(11.15)
    expect(frame(main)).toEqual(later)
    effect.restart()
    effect.update(20)
    expect(frame(main).count).toBe(0)
    effect.update(21)
    expect(frame(main)).toEqual(start)
    disposeObject3D(scene)
  })

  it('restores the emitter remainder, parent motion and drifting points at a checkpoint', async () => {
    const scene = new THREE.Scene()
    scene.userData.attachmentStripes = [{ ...stripe(), nodeVelocity: [0.1, 0.3, 0], prewarm: 0 }]
    const parser = stripeParser()
    const effect = (await setupParticleEffects(scene, parser))!
    const camera = new THREE.PerspectiveCamera()
    camera.position.z = 6
    const mesh = effect.roots[0].children[0] as THREE.Mesh
    let samples = 0
    function sample(time: number) {
      samples = 0
      effect.update(time, elapsed => { samples++; scene.position.x = Math.sin(elapsed) })
      effect.prepare(camera)
      const { attributes, index, drawRange } = mesh.geometry
      const used = index!.array.slice(0, drawRange.count)
      expect(used.length).toBeGreaterThan(0)
      const vertices = Math.max(...used) + 1
      return Object.values(attributes).map(attr => Array.from(attr.array.slice(0, vertices * attr.itemSize)))
    }
    effect.update(0)
    const expected = sample(2.5)
    sample(3.5)
    expect(sample(2.5)).toEqual(expected)
    expect(samples).toBe(31)
    sample(11)
    expect(sample(2.5)).toEqual(expected)
    expect(samples).toBe(151)
    disposeObject3D(scene)
  })

  it.each(['legacy', 'parentPath'])('replays a moving socket and restores the sampled skeleton (%s)', async kind => {
    const camera = new THREE.PerspectiveCamera()
    camera.position.z = 7
    camera.updateMatrixWorld()
    const create = async () => {
      const model = new THREE.Group()
      const joint = new THREE.Group()
      joint.name = 'socket'
      model.add(joint)
      const base = { ...stripe(), prewarm: 0, parent: null, offset: 0.25 }
      if (kind === 'legacy') joint.userData.attachmentStripes = [base]
      else joint.userData.wotbPathStripes = { schema: 1, layers: [{
        ...base, end: 3, duration: 3.7, repeatCount: 1, opacity: flat(1),
        parentPath: Array.from({ length: 180 }, (_, i) => [0, i / 120, 0]),
      }] }
      const parser = stripeParser()
      const effect = (await setupParticleEffects(model, parser))!
      const track = new THREE.VectorKeyframeTrack('socket.position', [0, 4], [0, 0, 0, 4, 0, 0])
      const pose = setupAttachmentAnimation(model, [new THREE.AnimationClip('move', 4, [track])])!
      const mesh = effect.roots[0].children[0] as THREE.Mesh
      const sample = (time: number) => {
        pose.update(time)
        effect.update(time, pose.sample)
        effect.prepare(camera)
        expect(joint.position.x).toBeCloseTo(time % 4, 6)
        const count = mesh.geometry.drawRange.count
        return Array.from(mesh.geometry.getAttribute('position').array.slice(0, count ? count + 6 : 0))
      }
      sample(0)
      return { sample, dispose() { pose.dispose(); disposeObject3D(model) } }
    }
    const continuous = await create()
    const seeking = await create()
    for (let i = 1; i < 150; i++) continuous.sample(i / 60)
    const expected = continuous.sample(2.5)
    expect(expected.length).toBeGreaterThan(100)
    expect(seeking.sample(2.5)).toEqual(expected)
    seeking.sample(3.7)
    expect(seeking.sample(2.5)).toEqual(expected)
    expect(seeking.sample(0.25)).toEqual([])
    seeking.dispose()
    expect(continuous.sample(2.5)).toEqual(expected)
    continuous.dispose()
  })

  it('declines malformed force payloads', async () => {
    const scene = new THREE.Scene()
    const asset = stripe()
    asset.parent.forces[0].direction = [0, 0]
    scene.userData.attachmentStripes = [asset]
    const parser = stripeParser()
    const { materials } = await buildAttachmentParticleStripes({ scene, parser })
    expect(materials).toEqual([])
  })
})

it.each([0, 3])('tracks 60 Hz head and tail steps through a seek, two cameras and restart at offset %s', async offset => {
  const scene = new THREE.Group()
  const row = { ...stripe(), offset, end: 5, duration: 6, prewarm: 0, life: .5, repeatCount: 1,
    parent: null, opacity: flat(1), parentPath: Array.from({ length: 300 }, (_, i) => [i / 10, 0, 0]) }
  scene.userData.wotbPathStripes = { schema: 1, layers: [row] }
  const parser = stripeParser()
  const effect = (await setupParticleEffects(scene, parser))!
  const mesh = effect.roots[0].children[0] as THREE.Mesh
  const camera = new THREE.PerspectiveCamera()
  const sample = (time: number, tick: number) => {
    effect.update(time)
    for (const z of [6, 9]) {
      camera.position.z = z
      effect.prepare(camera)
      const points = mesh.geometry.getAttribute('position')
      expect((points.getX(0) + points.getX(1)) / 2).toBeCloseTo(tick / 10, 5)
      expect(mesh.geometry.drawRange.count).toBe(29 * 6)
    }
  }
  effect.update(0)
  const time = offset + 2.05
  const step = 2 ** (Math.floor(Math.log2(time)) - 52)
  sample(time - step, 122)
  sample(time, 123)
  sample(time + step, 123)
  sample(offset + 247 / 60, 247)
  sample(time, 123)
  effect.restart()
  effect.update(0)
  for (let i = 1; i < 123; i++) effect.update(offset + i / 60)
  sample(time, 123)
  disposeObject3D(scene)
})

it('reports invalid legacy stripes and keeps valid siblings', async () => {
  const scene = new THREE.Group()
  const parser = stripeParser()
  scene.userData.attachmentStripes = [stripe(), { ...stripe(), life: -1 }]
  const mixed = await setupParticleEffects(scene, parser)
  expect(mixed?.partial).toBe(true)
  expect(mixed?.roots[0].children).toHaveLength(1)
  disposeObject3D(scene)
  for (const value of [null, {}, [null]]) {
    const bad = new THREE.Group()
    bad.userData.attachmentStripes = value
    expect(await setupParticleEffects(bad, parser)).toMatchObject({ partial: true, roots: [] })
  }
})

it('retains texture ownership when the other required stripe input is unavailable', async () => {
  for (const missing of [0, 1]) {
    const scene = new THREE.Group()
    const texture = new THREE.Texture()
    const dispose = vi.spyOn(texture, 'dispose')
    const parser = stripeParser(async (_, index) => {
      if (index === missing) throw new Error('absent')
      return texture
    })
    const row = { ...stripe(), end: .5, prewarm: 0, duration: 1, repeatCount: 1, parent: null,
      perspective: false, opacity: flat(1), parentPath: Array.from({ length: 30 }, () => [0, 0, 0]),
      noise: { texture: 1, strength: .25 } }
    scene.userData.wotbPathStripes = { schema: 1, layers: [row] }
    const effect = await setupParticleEffects(scene, parser)
    expect(effect).toMatchObject({ partial: true, roots: [] })
    disposeObject3D(scene)
    expect(dispose).toHaveBeenCalledOnce()
  }
})

describe('shared stripe pose sampling', () => {
  async function sockets(...rows: { side: number; offset: number; prewarm: number }[]) {
    const root = new THREE.Group()
    const joints = rows.map(({ side, offset, prewarm }) => {
      const joint = new THREE.Bone()
      const base = stripe()
      joint.userData.wotbPathStripes = { schema: 1, layers: [{
        ...base, offset, prewarm, duration: 7, end: 3, opacity: flat(1), opacityDuration: 2,
        nodeVelocity: [.1 * side, 0, 0], width: side > 0 ? .03 : .08,
        parent: { ...base.parent, end: 3, rate: side > 0 ? 6 : 9, cone: .35, radius: 0 },
      }] }
      root.add(joint)
      return joint
    })
    const effect = (await setupParticleEffects(root, stripeParser()))!
    expect(effect.partial).toBe(false)
    expect(effect.roots).toHaveLength(rows.length)
    const camera = new THREE.PerspectiveCamera()
    camera.position.z = 9

    function pose(t: number) {
      joints.forEach((joint, i) => {
        const { side } = rows[i]
        joint.position.set(side * (1 + Math.sin(t)), t, 0)
        joint.rotation.y = side * t
      })
    }
    function sample(t: number, start = 0, observe?: (time: number) => void) {
      const calls: number[] = []
      pose(t)
      effect.update(start + t, at => { calls.push(at); pose(at); observe?.(at) })
      for (const joint of joints) expect(joint.position.y).toBe(t)
      effect.prepare(camera)
      const draws = effect.roots.map(group => {
        const { attributes, index, drawRange } = (group.children[0] as THREE.Mesh).geometry
        const indices = index!.array.slice(0, drawRange.count)
        const vertices = indices.length ? Math.max(...indices) + 1 : 0
        // Include exactly the drawn edges, their random UV offsets and fading tails.
        const used = (name: string) => attributes[name].array.slice(0, vertices * attributes[name].itemSize)
        return { indices, position: used('position'), uv: used('ribbonUv'), color: used('ribbonColor') }
      })
      return { calls, draws }
    }
    return { sample, restart: effect.restart, dispose: () => disposeObject3D(root) }
  }

  it('samples synchronous siblings once per tick and preserves independent draws through seeks and restart', async () => {
    const left = { side: -1, offset: 0, prewarm: .5 }, right = { ...left, side: 1 }
    const [both, a, b] = await Promise.all([sockets(left, right), sockets(left), sockets(right)])
    try {
      const compare = (t: number) => {
        const pair = both.sample(t)
        const first = a.sample(t), second = b.sample(t)
        expect(pair.draws).toEqual([first.draws[0], second.draws[0]])
        if (t > 0) expect.soft(pair.calls.length).toBe(first.calls.length)
        return pair
      }
      const warm = compare(0)
      expect(warm.calls.every(at => at === 0)).toBe(true)
      const jump = compare(1)
      expect(jump.draws[0].position).not.toEqual(jump.draws[1].position)
      compare(2.125)
      compare(1.375)
      const tail = compare(2.75)
      for (const frame of [warm, jump, tail]) {
        for (const draw of frame.draws) expect(draw.indices.length).toBeGreaterThan(0)
      }
      expect(compare(3.5).draws.map(draw => draw.indices.length)).toEqual([0, 0])
      expect(compare(1).draws).toEqual(jump.draws)
      both.restart()
      expect(both.sample(0, 8).draws).toEqual(warm.draws)
      expect(both.sample(1, 8).draws).toEqual(jump.draws)
      expect(a.sample(1.25).calls).toHaveLength(16)
      // Ticks 31..90 follow the half-second prewarm. Restore the target even
      // when its timestamp is identical to that of the last simulated tick.
      expect(jump.calls).toEqual([...Array.from({ length: 60 }, (_, i) => (31 + i) / 60 - .5), 1])
    } finally {
      both.dispose()
      a.dispose()
      b.dispose()
    }
  })

  it('separates unequal prewarm histories until both layers have advanced to the same tick', async () => {
    const left = { side: -1, offset: 0, prewarm: 0 }
    const right = { side: 1, offset: .5, prewarm: .5 }
    const [both, a, b] = await Promise.all([sockets(left, right), sockets(left), sockets(right)])
    try {
      for (const t of [0, .25, 1, 1.25, .875]) {
        const pair = both.sample(t)
        expect(pair.draws).toEqual([a.sample(t).draws[0], b.sample(t).draws[0]])
        if (t === 1) expect(pair.calls).toHaveLength(46 + 61)
        if (t === 1.25) expect(pair.calls).toHaveLength(16)
      }
    } finally {
      both.dispose()
      a.dispose()
      b.dispose()
    }
  })

  it('restores the caller pose when an intermediate sample fails and retries the unconsumed tick', async () => {
    const rows = [-1, 1].map(side => ({ side, offset: 0, prewarm: 0 }))
    const [interrupted, uninterrupted] = await Promise.all([sockets(...rows), sockets(...rows)])
    try {
      interrupted.sample(0)
      uninterrupted.sample(0)
      const calls: number[] = []
      expect(() => interrupted.sample(1, 0, at => {
        calls.push(at)
        if (at === .25) throw new Error('interrupted')
      })).toThrow('interrupted')
      expect(calls.at(-1)).toBe(1)
      const resumed = interrupted.sample(1)
      expect(resumed.calls[0]).toBe(.25)
      expect(resumed.draws).toEqual(uninterrupted.sample(1).draws)
    } finally {
      interrupted.dispose()
      uninterrupted.dispose()
    }
  })

  it('keeps distinct start times separate even when their sub-tick difference is tiny', async () => {
    const offsets = [0, .253, .253 + 2 ** -40]
    const group = await sockets(...offsets.map((offset, side) => ({ side, offset, prewarm: 0 })))
    try {
      group.sample(0)
      const target = .375
      const { calls } = group.sample(target)
      const expected = offsets.flatMap(offset =>
        Array.from({ length: offset === 0 ? 22 : 7 }, (_, i) => offset + (i + 1) / 60))
      const increasing = (a: number, b: number) => a - b
      expect(calls.filter(at => at !== target).sort(increasing)).toEqual(expected.sort(increasing))
      expect(calls.at(-1)).toBe(target)
      expect(calls.length - expected.length).toBeLessThanOrEqual(offsets.length)
    } finally {
      group.dispose()
    }
  })
})
