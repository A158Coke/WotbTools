import { describe, it, expect, vi } from 'vitest'
import * as THREE from 'three'
import {
  collectMaterialTextures,
  disposeObject3D,
  disposeOnce,
  disposeTexture,
  isSharedResource,
  markSharedResource,
} from './materialDispose.ts'
import { patchSceneryDetail } from './scenerySurfaceMaterials.ts'

const tex = (id) => ({ isTexture: true, id, dispose: vi.fn() })

describe('collectMaterialTextures', () => {
  it('两个材质通过 shader 回调共享一份 detail 纹理，释放整场时只释放一次', () => {
    const texture = new THREE.Texture()
    const dispose = vi.spyOn(texture, 'dispose')
    const scene = new THREE.Group()
    for (let i = 0; i < 2; i++) {
      const material = patchSceneryDetail(new THREE.MeshLambertMaterial(), texture)
      expect(collectMaterialTextures(material).has(texture)).toBe(true)
      scene.add(new THREE.Mesh(new THREE.BufferGeometry(), material))
    }
    disposeObject3D(scene)
    expect(dispose).toHaveBeenCalledTimes(1)
  })
  it('收集直接属性与 uniforms 中的纹理，Set 去重共享纹理', () => {
    const t1 = tex(1), t2 = tex(2), t3 = tex(3)
    const m = {
      map: t1,
      alphaMap: t2,
      uniforms: { map: { value: t1 }, occl: { value: t3 }, nothing: { value: 42 } },
    }
    const out = collectMaterialTextures(m)
    expect(out.size).toBe(3)
    expect(out.has(t1) && out.has(t2) && out.has(t3)).toBe(true)
  })
  it('普通材质无 uniforms 不抛错；空材质返回空集合', () => {
    expect(collectMaterialTextures({}).size).toBe(0)
    expect(collectMaterialTextures({ uniforms: {} }).size).toBe(0)
  })
})

describe('disposeTexture / markSharedResource / SkinnedMesh', () => {
  it('释放纹理时关闭 ImageBitmap 并置空 source.data；clone 共享 Source 只 close 一次', () => {
    const bitmap = { close: vi.fn() }
    const orig = new THREE.Texture(bitmap)
    const clone = orig.clone()
    expect(clone.source).toBe(orig.source)
    const d1 = vi.spyOn(orig, 'dispose')
    const d2 = vi.spyOn(clone, 'dispose')
    const released = new Set()
    disposeTexture(orig, released)
    disposeTexture(clone, released)
    expect(d1).toHaveBeenCalledTimes(1)
    expect(d2).toHaveBeenCalledTimes(1)
    expect(bitmap.close).toHaveBeenCalledTimes(1)
    expect(orig.source.data).toBeNull()
  })

  it('markSharedResource 保护纹理、Source、材质、几何体与只读冻结对象不被 disposeObject3D 销毁', () => {
    const frozen = Object.freeze({ tag: 'ro' })
    expect(markSharedResource(frozen)).toBe(frozen)
    expect(isSharedResource(frozen)).toBe(true)
    expect(isSharedResource(null)).toBe(false)

    const bitmap = { close: vi.fn() }
    const sharedTex = markSharedResource(new THREE.Texture(bitmap))
    const clonedTex = sharedTex.clone()
    const sharedMat = markSharedResource(new THREE.MeshBasicMaterial({ map: sharedTex }))
    const sharedGeo = markSharedResource(new THREE.BoxGeometry(1, 1, 1))
    const ownedMat = new THREE.MeshBasicMaterial({ map: clonedTex })
    const ownedGeo = new THREE.BoxGeometry(1, 1, 1)

    const spies = {
      sharedTex: vi.spyOn(sharedTex, 'dispose'),
      clonedTex: vi.spyOn(clonedTex, 'dispose'),
      sharedMat: vi.spyOn(sharedMat, 'dispose'),
      sharedGeo: vi.spyOn(sharedGeo, 'dispose'),
      ownedMat: vi.spyOn(ownedMat, 'dispose'),
      ownedGeo: vi.spyOn(ownedGeo, 'dispose'),
    }

    const root = new THREE.Group()
    root.add(new THREE.Mesh(sharedGeo, sharedMat), new THREE.Mesh(ownedGeo, ownedMat))
    disposeObject3D(root)

    expect(spies.sharedTex).not.toHaveBeenCalled()
    expect(spies.sharedMat).not.toHaveBeenCalled()
    expect(spies.sharedGeo).not.toHaveBeenCalled()
    expect(spies.clonedTex).toHaveBeenCalledTimes(1)
    expect(spies.ownedMat).toHaveBeenCalledTimes(1)
    expect(spies.ownedGeo).toHaveBeenCalledTimes(1)
    expect(bitmap.close).not.toHaveBeenCalled()
    expect(sharedTex.source.data).toBe(bitmap)
  })

  it('disposeObject3D 释放 SkinnedMesh 的 skeleton（共享 skeleton 去重只释一次）', () => {
    const bone = new THREE.Bone()
    const skeleton = new THREE.Skeleton([bone])
    const skelDispose = vi.spyOn(skeleton, 'dispose')
    const s1 = new THREE.SkinnedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial())
    const s2 = new THREE.SkinnedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial())
    s1.bind(skeleton)
    s2.bind(skeleton)
    const root = new THREE.Group()
    root.add(s1, s2)
    disposeObject3D(root)
    expect(skelDispose).toHaveBeenCalledTimes(1)
  })

  it('keep 集合中的保留纹理与同源克隆绝不误关 ImageBitmap，disposeOnce 对 Texture 同步关闭 ImageBitmap', () => {
    const keepBmp = { close: vi.fn() }
    const keptTex = new THREE.Texture(keepBmp)
    const clonedOfKept = keptTex.clone()
    const freeBmp = { close: vi.fn() }
    const freeTex = new THREE.Texture(freeBmp)

    const root = new THREE.Group()
    root.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ map: keptTex })))
    root.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ map: clonedOfKept })))

    const keptDispose = vi.spyOn(keptTex, 'dispose')
    const clonedDispose = vi.spyOn(clonedOfKept, 'dispose')
    const keep = new Set([keptTex])
    disposeObject3D(root, keep)

    expect(keptDispose).not.toHaveBeenCalled()
    expect(clonedDispose).toHaveBeenCalledTimes(1)
    expect(keepBmp.close).not.toHaveBeenCalled()
    expect(keptTex.source.data).toBe(keepBmp)

    const released = new Set()
    disposeOnce(freeTex, released)
    expect(freeBmp.close).toHaveBeenCalledTimes(1)
    expect(freeTex.source.data).toBeNull()
  })
})
