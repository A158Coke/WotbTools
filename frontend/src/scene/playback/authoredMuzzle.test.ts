import * as THREE from 'three'
import { expect, it, vi } from 'vitest'
import { createAuthoredMuzzle } from './authoredMuzzle.js'

const asset = vi.hoisted(() => ({ bytes: vi.fn(), parse: vi.fn(), build: vi.fn() }))
vi.mock('../assetProvider.js', () => ({ assetProvider: { bytes: asset.bytes, url: () => '/' } }))
vi.mock('./playbackGltf.js', () => ({ parsePlaybackGltf: asset.parse }))
vi.mock('./ambientParticles.js', () => ({ buildAmbientParticles: asset.build }))

function preparedScene() {
  const scene = new THREE.Group()
  scene.userData = { gunEffectEnd: 1, gunEffectComplete: true, ambientParticles: [{}] }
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
  expect(fx.softMaterials()[0].uniforms.uTime.value).toBeCloseTo(.85)
  fx.clear()
  expect(fx.spawn('fire.glb', 10, 4, 4.1, point, ahead)).toBe(true)
  expect(fx.softMaterials()[0].uniforms.uTime.value).toBeCloseTo(.1)
  fx.dispose()
  expect(fx.root.parent).toBeNull()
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
  expect(fx.canSpawn('stale.glb', .5)).toBe(false)
})
