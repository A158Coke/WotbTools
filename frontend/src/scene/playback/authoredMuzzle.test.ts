import * as THREE from 'three'
import { expect, it, vi } from 'vitest'
import { createAuthoredMuzzle } from './authoredMuzzle.js'

const asset = vi.hoisted(() => ({ bytes: vi.fn(), parse: vi.fn(), build: vi.fn() }))
vi.mock('../assetProvider.js', () => ({ assetProvider: { bytes: asset.bytes, url: () => '/' } }))
vi.mock('./playbackGltf.js', () => ({ parsePlaybackGltf: asset.parse }))
vi.mock('./ambientParticles.js', () => ({ buildAmbientParticles: asset.build }))

function preparedScene(end = 1) {
  const scene = new THREE.Group()
  scene.userData = { gunEffectEnd: end, gunEffectComplete: true, ambientParticles: [{}] }
  const material = new THREE.ShaderMaterial({ uniforms: { uTime: { value: 0 } } })
  const group = new THREE.Group()
  group.add(new THREE.Mesh(new THREE.BufferGeometry(), material))
  asset.parse.mockResolvedValue({ scene })
  asset.build.mockResolvedValue({ group, materials: [material] })
  return { group, material }
}

it('loads a preset once and samples each active shot independently on replay time', async () => {
  asset.bytes.mockResolvedValue(new Uint8Array(1))
  preparedScene()
  const scene = new THREE.Scene()
  const ready = vi.fn()
  const fx = createAuthoredMuzzle(() => scene, () => {})
  const point = new THREE.Vector3(3, 4, 5), ahead = new THREE.Vector3(0, 0, 1)
  fx.prepare('fire.glb', ready)
  fx.prepare('fire.glb', ready)
  await vi.waitFor(() => expect(ready).toHaveBeenCalledTimes(1))
  const late = vi.fn()
  fx.prepare('fire.glb', late)
  expect(late).toHaveBeenCalledTimes(1)
  expect(fx.spawn('fire.glb', 10, 4, 4.4, point, ahead)).toBe(true)
  expect(fx.spawn('fire.glb', 20, 4.25, 4.4, point, ahead)).toBe(true)
  expect(fx.spawn('fire.glb', 20, 4.25, 4.4, point, ahead)).toBe(true)
  expect(fx.root.children).toHaveLength(2)
  expect(fx.root.children[0].position).toEqual(point)
  const direction = new THREE.Vector3(0, 1, 0).applyQuaternion(fx.root.children[0].quaternion)
  expect(direction.distanceTo(ahead)).toBeCloseTo(0)
  fx.update(5.1)
  expect(fx.root.children).toHaveLength(1)
  const activeMaterial = () => (fx.root.children[0].children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>).material
  expect(activeMaterial().uniforms.uTime.value).toBeCloseTo(.85)
  fx.clear()
  expect(fx.spawn('fire.glb', 10, 4, 4.1, point, ahead)).toBe(true)
  expect(activeMaterial().uniforms.uTime.value).toBeCloseTo(.1)
  fx.dispose()
  expect(fx.root.parent).toBeNull()
})

it('advances independent one-shot rate clocks at spawn, on seek and when a retired muzzle is reused', async () => {
  const { buildAmbientParticles } = await vi.importActual<typeof import('./ambientParticles.js')>('./ambientParticles.js')
  const scene = new THREE.Scene()
  const row = {
    texture: 0, frames: [[0, 0, 1, 1, 0, 0, 1, 1]], shape: 'point', position: [0, 0, 0],
    color: [1, 1, 1], alpha: 1, size: [1, 1], sizeVariation: [0, 0], blend: 'additive',
    count: 12, countVariation: 0, life: .2, lifeVariation: 0, duration: 2, offset: 0,
    radius: 0, innerRadius: 0, angleBase: 0, angleVariation: 0, range: 0, speed: 0, speedVariation: 0,
    rotation: 0, rotationVariation: 0, spin: 0, alphaOverLife: [[0, 1]], sizeOverLife: [[0, 1]],
    birthWindow: [0, 1.5], repeatCount: 1,
  }
  const model = new THREE.Scene()
  model.userData = { gunEffectEnd: 2, gunEffectComplete: true, ambientParticles: [row] }
  const source = { scene: model, parser: { getDependency: async () => new THREE.Texture() } }
  const preset = await buildAmbientParticles(source)
  expect(preset.builtEntries).toBe(1)
  asset.bytes.mockReset().mockResolvedValue(new Uint8Array(1))
  asset.parse.mockReset().mockResolvedValue(source)
  asset.build.mockReset().mockResolvedValue(preset)
  const fx = createAuthoredMuzzle(() => scene, () => {})
  const ready = vi.fn()
  const origin = new THREE.Vector3(), ahead = new THREE.Vector3(0, 0, 1)
  const active = (index: number) => (fx.root.children[index].children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>).material
  try {
    fx.prepare('single.glb', ready)
    await vi.waitFor(() => expect(ready).toHaveBeenCalledOnce())
    expect(fx.spawn('single.glb', 1, 13, 13.25, origin, ahead)).toBe(true)
    expect(fx.spawn('single.glb', 2, 13.125, 13.25, origin, ahead)).toBe(true)
    const a = active(0).uniforms.uRateClock, b = active(1).uniforms.uRateClock
    expect(a.value.x).toBe(3)
    expect(b.value.x).toBe(1)
    expect(a.value).not.toBe(b.value)
    expect(a.value).not.toBe(preset.materials[0].uniforms.uRateClock.value)
    expect(preset.materials[0].uniforms.uRateClock.value.x).toBe(0)
    for (const tick of [4, 7, 16, 18, 7, 4]) {
      const time = 13 + tick / 12, before = new Float64Array([time])
      new BigUint64Array(before.buffer)[0]--
      fx.update(before[0])
      expect(a.value.x).toBe(tick - 1)
      fx.update(time)
      expect(a.value.toArray()).toEqual([tick, 0, 12, 3])
      expect(b.value.x).toBe(tick - 2)
    }
    fx.clear()
    expect(fx.spawn('single.glb', 3, 51, 51 + 1 / 12, origin, ahead)).toBe(true)
    expect(active(0).uniforms.uRateClock.value.toArray()).toEqual([1, 0, 12, 3])
    fx.update(53)
    expect(fx.root.children).toHaveLength(0)
  } finally {
    fx.dispose()
  }
})

it('discards a preset finishing after its replay session was disposed', async () => {
  asset.bytes.mockResolvedValue(new Uint8Array(1))
  const { group, material } = preparedScene()
  let finish!: () => void
  const building = new Promise(resolve => { finish = () => resolve({ group, materials: [material] }) })
  asset.build.mockReset().mockReturnValue(building)
  const ready = vi.fn()
  const dispose = vi.spyOn(material, 'dispose')
  const fx = createAuthoredMuzzle(() => new THREE.Scene(), () => {})
  fx.prepare('stale.glb', ready)
  await vi.waitFor(() => expect(asset.build).toHaveBeenCalledOnce())
  fx.dispose()
  finish()
  await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce())
  expect(ready).not.toHaveBeenCalled()
  expect(fx.canSpawn('stale.glb', 0, .5)).toBe(false)
})

it('disposes gltf.scene on invalid gunEffectEnd and allows retrying later', async () => {
  asset.bytes.mockReset().mockResolvedValue(new Uint8Array(1))
  const placeholderGeo = new THREE.BufferGeometry()
  const placeholderMat = new THREE.MeshBasicMaterial({ map: new THREE.Texture() })
  const geoDispose = vi.spyOn(placeholderGeo, 'dispose')
  const matDispose = vi.spyOn(placeholderMat, 'dispose')
  const texDispose = vi.spyOn(placeholderMat.map!, 'dispose')
  const badScene = new THREE.Group()
  badScene.userData = { gunEffectEnd: 0 }
  badScene.add(new THREE.Mesh(placeholderGeo, placeholderMat))
  asset.parse.mockReset().mockResolvedValueOnce({ scene: badScene })

  const fx = createAuthoredMuzzle(() => new THREE.Scene(), () => {})
  const ready1 = vi.fn()
  fx.prepare('retry.glb', ready1)
  await vi.waitFor(() => expect(geoDispose).toHaveBeenCalledOnce())
  expect(matDispose).toHaveBeenCalledOnce()
  expect(texDispose).toHaveBeenCalledOnce()
  expect(ready1).not.toHaveBeenCalled()

  preparedScene()
  const ready2 = vi.fn()
  fx.prepare('retry.glb', ready2)
  await vi.waitFor(() => expect(ready2).toHaveBeenCalledOnce())
  expect(fx.canSpawn('retry.glb', 0, 0.2)).toBe(true)
  fx.dispose()
})

it('disposes unused gltf.scene resources while keeping textures retained by effects.group', async () => {
  asset.bytes.mockReset().mockResolvedValue(new Uint8Array(1))
  const sharedTex = new THREE.Texture()
  const unusedTex = new THREE.Texture()
  const unusedGeo = new THREE.BufferGeometry()
  const unusedMat = new THREE.MeshBasicMaterial({ map: unusedTex })
  const sharedHolderMat = new THREE.MeshBasicMaterial({ map: sharedTex })
  const sharedTexDispose = vi.spyOn(sharedTex, 'dispose')
  const unusedTexDispose = vi.spyOn(unusedTex, 'dispose')
  const unusedGeoDispose = vi.spyOn(unusedGeo, 'dispose')
  const unusedMatDispose = vi.spyOn(unusedMat, 'dispose')
  const holderMatDispose = vi.spyOn(sharedHolderMat, 'dispose')

  const gltfScene = new THREE.Group()
  gltfScene.userData = { gunEffectEnd: 1, gunEffectComplete: true, ambientParticles: [{}] }
  gltfScene.add(new THREE.Mesh(unusedGeo, unusedMat), new THREE.Mesh(new THREE.BufferGeometry(), sharedHolderMat))
  const particleMat = new THREE.ShaderMaterial({ uniforms: { uTime: { value: 0 }, uMap: { value: sharedTex } } })
  const group = new THREE.Group()
  group.add(new THREE.Mesh(new THREE.BufferGeometry(), particleMat))
  asset.parse.mockReset().mockResolvedValue({ scene: gltfScene })
  asset.build.mockReset().mockResolvedValue({ group, materials: [particleMat] })

  const fx = createAuthoredMuzzle(() => new THREE.Scene(), () => {})
  const ready = vi.fn()
  fx.prepare('shared.glb', ready)
  await vi.waitFor(() => expect(ready).toHaveBeenCalledOnce())
  expect(unusedGeoDispose).toHaveBeenCalledOnce()
  expect(unusedMatDispose).toHaveBeenCalledOnce()
  expect(unusedTexDispose).toHaveBeenCalledOnce()
  expect(holderMatDispose).toHaveBeenCalledOnce()
  expect(sharedTexDispose).not.toHaveBeenCalled()

  fx.dispose()
  expect(sharedTexDispose).toHaveBeenCalledOnce()
})

it('notifies all queued callbacks for concurrent prepares and retries after fetch failure', async () => {
  let resolveBytes!: (v: Uint8Array) => void
  asset.bytes.mockReset()
    .mockRejectedValueOnce(new Error('HTTP 503'))
    .mockImplementationOnce(() => new Promise<Uint8Array>(r => { resolveBytes = r }))
  preparedScene()

  const fx = createAuthoredMuzzle(() => new THREE.Scene(), () => {})
  const firstFail = vi.fn()
  fx.prepare('flaky.glb', firstFail)
  await new Promise(r => setTimeout(r, 10))
  expect(firstFail).not.toHaveBeenCalled()

  const cbA = vi.fn()
  const cbB = vi.fn()
  fx.prepare('flaky.glb', cbA)
  fx.prepare('flaky.glb', cbB)
  resolveBytes(new Uint8Array(1))
  await vi.waitFor(() => {
    expect(cbA).toHaveBeenCalledOnce()
    expect(cbB).toHaveBeenCalledOnce()
  })
  fx.dispose()
})

it('keeps the new session preset when the old parse of the same path rejects late', async () => {
  asset.bytes.mockReset().mockResolvedValue(new Uint8Array(1))
  let reject!: (error: Error) => void
  asset.parse.mockReset().mockReturnValueOnce(new Promise((_, fail) => { reject = fail }))
  const fx = createAuthoredMuzzle(() => new THREE.Scene(), vi.fn())
  const stale = vi.fn()
  fx.prepare('shared.glb', stale)
  await vi.waitFor(() => expect(asset.parse).toHaveBeenCalledOnce())
  fx.dispose()
  const { material } = preparedScene()
  const dispose = vi.spyOn(material, 'dispose')
  const ready = vi.fn()
  fx.prepare('shared.glb', ready)
  await vi.waitFor(() => expect(ready).toHaveBeenCalledOnce())
  reject(new Error('late cancellation'))
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(stale).not.toHaveBeenCalled()
  expect(fx.maxDuration()).toBe(1)
  expect(fx.canSpawn('shared.glb', 0, .2)).toBe(true)
  fx.prepare('shared.glb', ready)
  expect(ready).toHaveBeenCalledTimes(2)
  expect(asset.bytes).toHaveBeenCalledTimes(2)
  expect(dispose).not.toHaveBeenCalled()
  fx.dispose()
  expect(dispose).toHaveBeenCalledOnce()
})

it('keeps a committed preset and notifies other owners when a restore callback throws', async () => {
  asset.bytes.mockReset().mockResolvedValue(new Uint8Array(1))
  const { material } = preparedScene()
  const dispose = vi.spyOn(material, 'dispose')
  const invalidate = vi.fn()
  const fx = createAuthoredMuzzle(() => new THREE.Scene(), invalidate)
  const ready = vi.fn()
  fx.prepare('restore.glb', () => { throw new Error('detached owner') })
  fx.prepare('restore.glb', ready)
  await vi.waitFor(() => expect(asset.bytes).toHaveBeenCalledOnce())
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(ready).toHaveBeenCalledOnce()
  expect(invalidate).toHaveBeenCalledOnce()
  expect(fx.canSpawn('restore.glb', 0, .1)).toBe(true)
  fx.dispose()
  expect(dispose).toHaveBeenCalledOnce()
})

it('retires a short preset at the same absolute deadline on playback and restore', async () => {
  asset.bytes.mockReset().mockResolvedValue(new Uint8Array(1))
  preparedScene(.15)
  const fx = createAuthoredMuzzle(() => new THREE.Scene(), vi.fn())
  const ready = vi.fn()
  fx.prepare('short.glb', ready)
  await vi.waitFor(() => expect(ready).toHaveBeenCalledOnce())
  const start = 3, end = start + .15
  const spawn = (time: number) => fx.spawn('short.glb', 1, start, time, new THREE.Vector3(), new THREE.Vector3(0, 0, 1))
  expect(spawn(end - 2 ** -51)).toBe(true)
  fx.update(end)
  expect(fx.root.children).toHaveLength(0)
  expect(fx.canSpawn('short.glb', start, end)).toBe(false)
  expect(spawn(end)).toBe(false)
  expect(spawn(start)).toBe(true)
  fx.dispose()
})
