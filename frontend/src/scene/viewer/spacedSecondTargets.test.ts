// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { createSpacedSecondTargets } from './spacedSecondTargets.js'

const renderer = () => ({ domElement: { width: 160, height: 96 } }) as unknown as THREE.WebGLRenderer

describe('spacedSecondTargets 层消耗目标', () => {
  it('首次 ensureLayers 创建两张 RT（否则分层 pass 永远不执行）', () => {
    const targets = createSpacedSecondTargets(renderer, () => true, () => true)
    expect(targets.getNearLayer()).toBeNull()
    expect(targets.getSecondLayer()).toBeNull()
    expect(targets.ensureLayers()).toBe(true)
    const near = targets.getNearLayer()!
    expect(near).not.toBeNull()
    expect(targets.getSecondLayer()).not.toBeNull()
    expect(near.width).toBe(160)
    expect(near.height).toBe(96)
    // 开式间隙板正/背面同板去重依赖聚合 pass 同款 stencil。
    expect((near as THREE.WebGLRenderTarget).stencilBuffer).toBe(true)
    targets.dispose()
    expect(targets.getNearLayer()).toBeNull()
    expect(targets.getSecondLayer()).toBeNull()
  })

  it('无半浮点或非 HEAT 时不创建层目标（主甲走聚合回退）', () => {
    const noFloat = createSpacedSecondTargets(renderer, () => false, () => true)
    expect(noFloat.ensureLayers()).toBe(false)
    expect(noFloat.getNearLayer()).toBeNull()
    const notHeat = createSpacedSecondTargets(renderer, () => true, () => false)
    expect(notHeat.ensureLayers()).toBe(false)
    expect(notHeat.getNearLayer()).toBeNull()
  })
})