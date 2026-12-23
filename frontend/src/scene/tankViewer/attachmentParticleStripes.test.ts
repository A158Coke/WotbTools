import * as THREE from 'three'
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { describe, expect, it } from 'vitest'
import { setupParticleEffects } from './cosmeticParticles.js'
import { setupAttachmentAnimation } from './cosmeticMotion.js'
import { buildAttachmentParticleStripes, stripeAtlasUv } from './attachmentParticleStripes.js'

const flat = (value: number) => ({ keys: [[0, value, 0, 0]], hold: [0] })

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

describe('attachment particle stripes', () => {
  it('applies U scroll after the atlas rectangle and repeats V scroll with a distance offset', () => {
    const rect: [number, number, number, number] = [0.125, 0, 0.625, 1]
    expect(stripeAtlasUv(rect, 0, 2, 0.5, 0.125, -0.25, 0)).toEqual([0.25, 0.75])
    expect(stripeAtlasUv(rect, 1, 2, 0.5, 0.125, -0.25, 0)).toEqual([0.875, 0.75])
    expect(stripeAtlasUv(rect, 0, 2, 0.5, 0.125, -0.25, 0.75)).toEqual([0.25, 0.875])
  })
  it('prewarms a moving soft trail and honors the authored near LOD', async () => {
    const scene = new THREE.Scene()
    scene.userData.attachmentStripes = [stripe()]
    const parser = { getDependency: async () => new THREE.Texture() } as unknown as GLTF['parser']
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
    const parser = { getDependency: async () => new THREE.Texture() } as unknown as GLTF['parser']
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
    effect.dispose()
  })

  it('restores the emitter remainder, parent motion and drifting points at a checkpoint', async () => {
    const scene = new THREE.Scene()
    scene.userData.attachmentStripes = [{ ...stripe(), nodeVelocity: [0.1, 0.3, 0], prewarm: 0 }]
    const parser = { getDependency: async () => new THREE.Texture() } as unknown as GLTF['parser']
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
    effect.dispose()
  })

  it('replays a moving socket at each birth tick and restores the sampled skeleton', async () => {
    const camera = new THREE.PerspectiveCamera()
    camera.position.z = 7
    camera.updateMatrixWorld()
    const create = async () => {
      const model = new THREE.Group()
      const joint = new THREE.Group()
      joint.name = 'socket'
      model.add(joint)
      joint.userData.attachmentStripes = [{ ...stripe(), prewarm: 0, parent: null, offset: 0.25 }]
      const parser = { getDependency: async () => new THREE.Texture() } as unknown as GLTF['parser']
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
      return { sample, dispose() { effect.dispose(); pose.dispose() } }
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
    const parser = { getDependency: async () => new THREE.Texture() } as unknown as GLTF['parser']
    const { materials } = await buildAttachmentParticleStripes({ scene, parser })
    expect(materials).toEqual([])
  })
})
