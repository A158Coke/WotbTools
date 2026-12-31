import { Texture, NoColorSpace, LinearFilter, DataTexture, NearestFilter, ClampToEdgeWrapping, RGBAFormat, FloatType,
  type Wrapping, type ShaderMaterial, type Group, type BufferGeometry, type Mesh } from 'three'
import { registerTextureDependency, disposeTexture } from '../materialDispose.js'
import type { AmbientParticles } from './ambientParticles.js'
import type { ParsedGltf } from '../sceneryAssembly.js'

export function linearParticleSampler(texture: Texture, wrap: Wrapping) {
  return texture.wrapS === wrap && texture.wrapT === wrap && texture.colorSpace === NoColorSpace
    && texture.minFilter === LinearFilter && texture.magFilter === LinearFilter
}

export function disposeParticleMaterial(material: ShaderMaterial, released: Set<object>) {
  for (const key of ['uFrameRects', 'uWindNoise', 'uNestedPaths', 'uSocketForces'] as const) {
    const tex = material.uniforms[key]?.value
    if (tex instanceof Texture) disposeTexture(tex, released)
  }
  material.dispose()
}

export function disposeBuiltGroup(group: Group, materials: ShaderMaterial[]) {
  const geometries = new Set<BufferGeometry>()
  for (const child of group.children) {
    const mesh = child as Mesh
    if (mesh.geometry) geometries.add(mesh.geometry)
  }
  const released = new Set<object>()
  for (const material of materials) disposeParticleMaterial(material, released)
  for (const geometry of geometries) geometry.dispose()
  group.clear()
  materials.length = 0
}

export function socketForceTexture(values: number[][]) {
  const data = new Float32Array(values.length * 4)
  values.forEach((value, i) => data.set(value, i * 4))
  const texture = new DataTexture(data, values.length, 1, RGBAFormat, FloatType)
  texture.needsUpdate = true
  return texture
}

export function frameTexture(frames: AmbientParticles['frames']) {
  const rowLength = frames.length * 4
  const data = new Float32Array(rowLength * 2)
  frames.forEach((frame, i) => {
    data.set(frame.slice(0, 4), i * 4)
    data.set(frame.slice(4, 8), rowLength + i * 4)
  })
  const texture = new DataTexture(data, frames.length, 2, RGBAFormat, FloatType)
  texture.minFilter = NearestFilter
  texture.magFilter = NearestFilter
  texture.wrapS = ClampToEdgeWrapping
  texture.wrapT = ClampToEdgeWrapping
  texture.colorSpace = NoColorSpace
  texture.needsUpdate = true
  return texture
}

// GLTFLoader can return one atlas to concurrent builders or later scenes.
// Validate the original sampler before requesting a data view. Never change
// the parser's color space, even when a legacy layer needs raw channels.
export function particleAtlasViews(scene?: ParsedGltf['scene']) {
  const views = new Map<Texture, Texture>()
  return (texture: Texture) => {
    if (!(texture instanceof Texture) || texture.colorSpace === NoColorSpace) return texture
    let view = views.get(texture)
    if (!view) {
      view = texture.clone()
      view.colorSpace = NoColorSpace
      if (scene) registerTextureDependency(scene, view)
      views.set(texture, view)
    }
    return view
  }
}

// Keep the cache local to this build. A prefetched texture belongs to its
// source scene even if a sibling texture fails and no mesh is created.
export function particleTextureLoader(scene: ParsedGltf['scene'], parser: NonNullable<ParsedGltf['parser']>) {
  const textures = new Map<number, Promise<Texture | null>>()
  return (index: number) => {
    let loading = textures.get(index)
    if (!loading) {
      loading = Promise.resolve()
        .then(() => parser.getDependency('texture', index))
        .then((texture) => {
          if (texture instanceof Texture) registerTextureDependency(scene, texture)
          return texture
        })
        .catch(() => null)
      textures.set(index, loading)
    }
    return loading
  }
}
