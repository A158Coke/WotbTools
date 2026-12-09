// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { createSpacedSecondTargets } from './spacedSecondTargets.js'

const canvas = { width: 160, height: 96 }
const renderer = () => ({ domElement: canvas }) as unknown as THREE.WebGLRenderer

describe('HEAT 分层目标', () => {
  it.each([THREE.HalfFloatType, THREE.UnsignedByteType])('为两层保留深度和 stencil（颜色类型 %i）', (type) => {
    const targets = createSpacedSecondTargets(renderer, () => type === THREE.HalfFloatType, () => true)
    expect(targets.hasLayerConsumption()).toBe(false)
    const first = targets.ensure()!
    expect(targets.hasLayerConsumption()).toBe(type === THREE.HalfFloatType)
    expect(targets.ensure()).toBe(first)
    for (const rt of [first.near, first.second]) {
      expect(rt.texture.type).toBe(type)
      expect(rt.stencilBuffer).toBe(true)
      expect(rt.depthTexture?.width).toBe(160)
      expect(rt.depthTexture?.height).toBe(96)
    }

    const previousDepth = first.near.depthTexture!
    const disposePrevious = vi.spyOn(previousDepth, 'dispose')
    targets.sync(80, 48)
    expect(disposePrevious).toHaveBeenCalledOnce()
    expect(first.near.depthTexture?.width).toBe(80)
    expect(first.second.depthTexture?.height).toBe(48)

    const disposeSecond = vi.spyOn(first.second, 'dispose')
    const disposeDepth = vi.spyOn(first.second.depthTexture!, 'dispose')
    targets.dispose()
    expect(disposeSecond).toHaveBeenCalledOnce()
    expect(disposeDepth).toHaveBeenCalledOnce()
    expect(targets.hasLayerConsumption()).toBe(false)
    expect(targets.ensure()).not.toBe(first)
    targets.dispose()
  })

  it('模块首个命中目标按需创建，并随 HEAT 目标重用、缩放和释放', () => {
    const targets = createSpacedSecondTargets(renderer, () => true, () => true)
    expect(targets.ensure()!.moduleHits).toBeNull()
    const hits = targets.ensure(true)!.moduleHits!
    expect(targets.ensure(true)!.moduleHits).toBe(hits)
    expect(hits.targets).toHaveLength(2)
    targets.sync(80, 48)
    const disposals = hits.targets.flatMap(rt => {
      expect(rt.width).toBe(80)
      expect(rt.depthTexture?.height).toBe(48)
      return [vi.spyOn(rt, 'dispose'), vi.spyOn(rt.depthTexture!, 'dispose')]
    })
    const disposeComposite = vi.spyOn(hits, 'dispose')
    targets.dispose()
    for (const dispose of [...disposals, disposeComposite]) expect(dispose).toHaveBeenCalledOnce()
    expect(targets.ensure()!.moduleHits).toBeNull()
    targets.dispose()
  })

  it('非 HEAT 不创建目标', () => {
    const targets = createSpacedSecondTargets(renderer, () => true, () => false)
    expect(targets.ensure()).toBeNull()
  })
})
