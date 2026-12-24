import type { Material, Object3D, Texture } from 'three'
import { closeDecodedImage } from './textureDecode.js'

interface TexturedValue {
  isTexture?: unknown
}

function duckProps(src: unknown): Record<string, TexturedValue | undefined> {
  return src as Record<string, TexturedValue | undefined>
}

// 标记进程级/共享单例资源（如风噪纹理、空反射占位纹理），防止切场释放误销毁。
const sharedResources = new WeakSet<object>()

export function markSharedResource<T extends object>(obj: T): T {
  sharedResources.add(obj)
  const tex = obj as { isTexture?: unknown; source?: unknown }
  if (tex.isTexture && tex.source && typeof tex.source === 'object') {
    sharedResources.add(tex.source)
  }
  return obj
}

export function isSharedResource(obj: unknown): boolean {
  return !!obj && typeof obj === 'object' && sharedResources.has(obj)
}

// shader 回调和 GLTF extras 的纹理可能不在最终网格的材质属性中。
const textureDependencies = new WeakMap<Material | Object3D, Set<Texture>>()

export function registerTextureDependency(owner: Material | Object3D, texture: Texture): void {
  const textures = textureDependencies.get(owner) ?? new Set<Texture>()
  textures.add(texture)
  textureDependencies.set(owner, textures)
}

export function collectMaterialTextures(m: Material, out: Set<Texture> = new Set()): Set<Texture> {
  for (const texture of textureDependencies.get(m) ?? []) out.add(texture)
  const props = duckProps(m)
  for (const k in props) {
    const v = props[k]
    if (v && v.isTexture) out.add(v as Texture)
  }
  const uniforms = (m as { uniforms?: Record<string, { value?: unknown }> }).uniforms
  if (uniforms) {
    for (const k in uniforms) {
      const v = uniforms[k]?.value as TexturedValue | undefined
      if (v && v.isTexture) out.add(v as Texture)
    }
  }
  return out
}

interface DisposableObject extends Object3D {
  isInstancedMesh?: boolean
  isSkinnedMesh?: boolean
  skeleton?: { dispose(): void } | null
  dispose?(): void
  geometry?: { dispose(): void } | null
  material?: Material | Material[] | null
}

interface TextureSourceLike {
  data?: unknown
}

export function disposeOnce(resource: { dispose(): void } | null | undefined, released: Set<object>): void {
  if (!resource || released.has(resource) || isSharedResource(resource)) return
  if ((resource as TexturedValue).isTexture) {
    disposeTexture(resource as Texture, released)
    return
  }
  released.add(resource)
  resource.dispose()
}

export function disposeTexture(tex: Texture | null | undefined, released: Set<object> = new Set()): void {
  if (!tex || released.has(tex) || isSharedResource(tex)) return
  released.add(tex)
  tex.dispose()
  const source = (tex as { source?: TextureSourceLike | null }).source
  const img = source ? source.data : (tex as { image?: unknown }).image
  if (source && typeof source === 'object') {
    if (!released.has(source) && !isSharedResource(source) && !isSharedResource(img)) {
      released.add(source)
      closeDecodedImage(img)
      if (isClosableOrHtmlImage(img)) {
        try { source.data = null } catch { /* ignore readonly source */ }
      }
    }
  } else if (img && typeof img === 'object') {
    if (!released.has(img) && !isSharedResource(img)) {
      released.add(img)
      closeDecodedImage(img)
      if (isClosableOrHtmlImage(img)) {
        try { (tex as { image?: unknown }).image = null } catch { /* ignore readonly image */ }
      }
    }
  }
}

function isClosableOrHtmlImage(img: unknown): boolean {
  if (!img || typeof img !== 'object') return false
  if (typeof (img as { close?: unknown }).close === 'function') return true
  return typeof HTMLImageElement !== 'undefined' && img instanceof HTMLImageElement
}

function protectRetainedTextureSources(released: Set<object>): void {
  for (const item of [...released]) {
    if (!(item as TexturedValue)?.isTexture) continue
    const source = (item as { source?: TextureSourceLike | null }).source
    if (source && typeof source === 'object') released.add(source)
    const img = source ? source.data : (item as { image?: unknown }).image
    if (img && typeof img === 'object') released.add(img)
  }
}

export type DisposeModel = (root: Object3D, released?: Set<object>) => void

// GLTF scenes can share GPU buffers, skeletons and decoded texture sources.
// Release every scene of one asset in a single ownership scope.
export function disposeModelScenes(scenes: readonly Object3D[], dispose: DisposeModel) {
  if (scenes.length === 1) return dispose(scenes[0])
  const released = new Set<object>()
  for (const scene of scenes) dispose(scene, released)
}

export function disposeObject3D(root: Object3D, released = new Set<object>()): void {
  if (released.size > 0) protectRetainedTextureSources(released)
  const geos = new Set<{ dispose(): void }>()
  const mats = new Set<Material>()
  const texs = new Set<Texture>()
  const skeletons = new Set<{ dispose(): void }>()
  root.traverse((o) => {
    for (const texture of textureDependencies.get(o) ?? []) texs.add(texture)
    const obj = o as DisposableObject
    if (obj.isInstancedMesh && typeof obj.dispose === 'function') {
      disposeOnce(obj as { dispose(): void }, released)
    }
    if (obj.isSkinnedMesh && obj.skeleton) skeletons.add(obj.skeleton)
    if (obj.geometry) geos.add(obj.geometry)
    const ms: Material[] = Array.isArray(obj.material) ? obj.material : (obj.material ? [obj.material] : [])
    for (const m of ms) {
      mats.add(m)
      collectMaterialTextures(m, texs)
    }
  })
  for (const t of texs) disposeTexture(t, released)
  for (const m of mats) disposeOnce(m, released)
  for (const g of geos) disposeOnce(g, released)
  for (const s of skeletons) disposeOnce(s, released)
}
