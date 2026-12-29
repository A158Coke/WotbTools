import { Texture, NoColorSpace, LinearFilter, type Wrapping } from 'three'
import { registerTextureDependency } from '../materialDispose.js'
import type { ParsedGltf } from '../sceneryAssembly.js'

export function linearParticleSampler(texture: Texture, wrap: Wrapping) {
  return texture.wrapS === wrap && texture.wrapT === wrap && texture.colorSpace === NoColorSpace
    && texture.minFilter === LinearFilter && texture.magFilter === LinearFilter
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
