import type { Material, Object3D, Texture } from 'three'

interface TexturedValue {
  isTexture?: unknown
}

function duckProps(src: unknown): Record<string, TexturedValue | undefined> {
  return src as Record<string, TexturedValue | undefined>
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
  dispose?(): void
  geometry?: { dispose(): void } | null
  material?: Material | Material[] | null
}

export function disposeOnce(resource: { dispose(): void } | null | undefined, released: Set<object>): void {
  if (!resource || released.has(resource)) return
  released.add(resource)
  resource.dispose()
}

export function disposeObject3D(root: Object3D, released = new Set<object>()): void {
  const geos = new Set<{ dispose(): void }>(), mats = new Set<Material>(), texs = new Set<Texture>();
  root.traverse((o) => {
    for (const texture of textureDependencies.get(o) ?? []) texs.add(texture)
    const obj = o as DisposableObject;
    if (obj.isInstancedMesh) obj.dispose?.();
    if (obj.geometry) geos.add(obj.geometry);
    const ms: Material[] = Array.isArray(obj.material) ? obj.material : (obj.material ? [obj.material] : []);
    for (const m of ms) {
      mats.add(m);
      collectMaterialTextures(m, texs);
    }
  });
  for (const t of texs) disposeOnce(t, released);
  for (const m of mats) disposeOnce(m, released);
  for (const g of geos) disposeOnce(g, released);
}
