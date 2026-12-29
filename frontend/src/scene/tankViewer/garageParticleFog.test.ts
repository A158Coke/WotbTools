import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { createAppearanceScene } from './appearanceScene.js'
import { bindGarageParticleFog, garageParticleFog } from './garageParticleFog.js'
import { disposeObject3D } from '../materialDispose.js'
import type { GarageChoice } from './appearance.js'

const assets = vi.hoisted(() => new Map<string, unknown>())
vi.mock('../assetProvider.js', () => ({ assetProvider: { datasetKey: () => 'a', url: (s: string) => s } }))
vi.mock('three/addons/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class {
    async loadAsync(url: string) {
      if (!assets.has(url)) throw new Error('missing garage')
      return assets.get(url)
    }
  },
}))

const linear = { mode: 'linear', start: 12, end: 60, limit: .7, color: [.1, .3, .5] }
const exponential = { mode: 'exponential', density: .002, limit: 1, color: [1.1, .7, .1] }

function garage(id: string, particleFog?: unknown, scale = 1): GarageChoice {
  const model = new THREE.Group().add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()))
  const wotbGarageLighting = { version: 1, direction: [0, 1, 0], color: [1, 1, 1], intensity: 1, shadowRange: 1, particleFog }
  assets.set('/garage/' + id + '.glb', { scene: model, parser: { json: { asset: { extras: { wotbGarageLighting } } } } })
  return { id, file: id + '.glb', names: {}, anchor: { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [scale, 1, 1] } }
}

function preview() {
  const model = new THREE.Group()
  const entry = {
    texture: 0, frames: [[0, 0, 1, 1, 0, 0, 1, 1]], shape: 'point', position: [0, 0, 0],
    radius: 0, innerRadius: 0, angleBase: 0, angleVariation: 0, range: 0, speed: 0, speedVariation: 0,
    size: [1, 1], sizeVariation: [0, 0], rotation: 0, rotationVariation: 0, spin: 0, duration: 5, offset: 0,
    count: 1, countVariation: 0, life: 1, lifeVariation: 0, alpha: 1, color: [1, 1, 1], blend: 'alpha',
    alphaOverLife: [[0, 1]], sizeOverLife: [[0, 1]],
  }
  model.userData.ambientParticles = [{ ...entry, environmentFog: true }, entry]
  return { scene: model, parser: { getDependency: async () => new THREE.Texture() } }
}

describe('garage particle fog', () => {
  it('rejects unknown profiles and invalid ranges without disabling explicit off', () => {
    expect(garageParticleFog({ mode: 'off' })).toEqual({ mode: 'off' })
    for (const invalid of [null, {}, { ...linear, mode: 'atmosphere' }, { ...linear, end: 12 + 1e-9 },
      { ...linear, limit: -1 }, { ...linear, color: [NaN, 1, 1] }, { ...exponential, density: -1 }]) {
      expect(garageParticleFog(invalid)).toBeUndefined()
    }
    const material = new THREE.ShaderMaterial()
    expect(bindGarageParticleFog([material])).toBeUndefined()
    material.userData.environmentFog = true
    expect(bindGarageParticleFog([material])?.partial).toBe(true)
    material.dispose()
  })

  it('reads the selected host each frame without leaking to a reused mount, paint or legacy layer', async () => {
    const scene = new THREE.Scene(), tank = new THREE.Group()
    const camera = new THREE.PerspectiveCamera()
    scene.add(tank)
    let allowed = true
    const host = createAppearanceScene({
      getScene: () => scene, getTank: () => tank, getTankId: () => 1, paintAllowed: () => true,
      garageAllowed: () => allowed, disposeDetachedModel: disposeObject3D,
    })
    const parts = [{ file: 'attachment.glb', anchor: null, states: { hit: { scene: 0 } }, matrix: new THREE.Matrix4().toArray() }]
    assets.set('/attachments/attachment.glb', preview())
    assets.set('/camouflage/skin.glb', preview())
    const select = (room: GarageChoice | null) => host.select({
      tankId: 1, garage: room, attachmentState: 'hit', attachment: { key: 'sample', names: {}, placements: { 1: { parts } } },
      paint: { key: 'skin', names: {}, kind: [], presets: { 1: { preview: { file: 'skin.glb' } } } },
    })
    const draw = (expected: number[], color = [0, 0, 0]) => {
      host.show(0)
      const render = vi.fn()
      host.renderScene({ render } as unknown as THREE.WebGLRenderer, camera)
      expect(render).toHaveBeenCalledWith(scene, camera)
      let affected = 0, ignored = 0
      scene.traverse(node => {
        if (node.parent?.name !== 'AmbientParticles') return
        const material = (node as THREE.Mesh).material as THREE.ShaderMaterial
        if (!material.userData.environmentFog) {
          ignored++
          expect(material.uniforms.uGarageFog).toBeUndefined()
          return
        }
        affected++
        expect(material.uniforms.uGarageFog.value.toArray()).toEqual(expected)
        expect(material.uniforms.uGarageFogColor.value.toArray()).toEqual(color)
      })
      expect([affected, ignored]).toEqual([2, 2])
    }
    try {
      expect(await select(null)).toEqual({})
      draw([0, 1, -1, 0])
      expect(await select(garage('classic', linear))).toEqual({})
      draw([12, 60, -1, .7], linear.color)
      allowed = false
      draw([0, 1, -1, 0])
      allowed = true
      expect(await select(garage('winter', exponential))).toEqual({})
      draw([0, 1, .002, 1], exponential.color)
      for (const room of [garage('old'), garage('unsupported', { mode: 'cloud' }), garage('scaled', linear, 2)]) {
        expect(await select(room)).toMatchObject({ paint: 'unsupported', attachment: 'unsupported' })
        draw([0, 1, -1, 0])
      }
      expect(await select(garage('disabled', { mode: 'off' }))).toEqual({})
      draw([0, 1, -1, 0])
      expect(await select(null)).toEqual({})
      draw([0, 1, -1, 0])
    } finally {
      host.dispose()
      assets.clear()
    }
  })
})
