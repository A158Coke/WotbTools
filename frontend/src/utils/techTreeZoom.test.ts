import { describe, expect, it } from 'vitest'
import {
  TECH_TREE_MAX_SCALE,
  TECH_TREE_MIN_SCALE,
  TECH_TREE_PORTRAIT_INITIAL_SCALE,
  TECH_TREE_ZOOM_STEP,
  clampTechTreeScale,
  computeTechTreeFitScale,
  computeTechTreeInitialScale,
  computeZoomScrollOffset,
  stepTechTreeScale,
} from './techTreeZoom.ts'

describe('techTreeZoom 缩放几何纯函数', () => {
  it('常量定义符合约定边界', () => {
    expect(TECH_TREE_MIN_SCALE).toBe(0.35)
    expect(TECH_TREE_MAX_SCALE).toBe(1.4)
    expect(TECH_TREE_ZOOM_STEP).toBe(0.12)
    expect(TECH_TREE_PORTRAIT_INITIAL_SCALE).toBe(0.72)
  })

  it('clampTechTreeScale 钳制上下界并安全处理 NaN', () => {
    expect(clampTechTreeScale(0.1)).toBe(TECH_TREE_MIN_SCALE)
    expect(clampTechTreeScale(2.5)).toBe(TECH_TREE_MAX_SCALE)
    expect(clampTechTreeScale(0.72)).toBe(0.72)
    expect(clampTechTreeScale(Number.NaN)).toBe(1)
    expect(clampTechTreeScale(Number.POSITIVE_INFINITY)).toBe(TECH_TREE_MAX_SCALE)
    expect(clampTechTreeScale(Number.NEGATIVE_INFINITY)).toBe(TECH_TREE_MIN_SCALE)
  })

  it('computeTechTreeInitialScale 区分竖屏与非竖屏初始缩放', () => {
    expect(computeTechTreeInitialScale(true)).toBe(0.72)
    expect(computeTechTreeInitialScale(false)).toBe(1)
  })

  it('computeTechTreeFitScale 完整放下整树并钳制在 [MIN, 1]', () => {
    // 4x10 fixture 树 (864x960) 放入 390x640 视口（默认每侧 padding 16）
    const fit = computeTechTreeFitScale(390, 640, 864, 960)
    expect(fit).toBeCloseTo((390 - 32) / 864, 6)
    expect(fit).toBeGreaterThanOrEqual(TECH_TREE_MIN_SCALE)
    expect(fit).toBeLessThan(1)

    // 超大树下限钳制在 TECH_TREE_MIN_SCALE
    expect(computeTechTreeFitScale(360, 480, 2500, 1200)).toBe(TECH_TREE_MIN_SCALE)

    // 短树不超过 1.0
    expect(computeTechTreeFitScale(1400, 800, 216, 96)).toBe(1)

    // 自定义 padding = 0 与无效尺寸防御
    expect(computeTechTreeFitScale(400, 400, 800, 400, 0)).toBe(0.5)
    expect(computeTechTreeFitScale(0, 600, 864, 960)).toBe(1)
    expect(computeTechTreeFitScale(390, 600, 0, 960)).toBe(1)
  })

  it('computeZoomScrollOffset 以锚点为中心无跳动换算滚动偏移', () => {
    // 逻辑点在 (200 + 150) / 1.0 = 350，缩小到 0.5 后物理位置为 175，落在锚点 150 处 -> scroll = 25
    expect(computeZoomScrollOffset(200, 150, 1, 0.5)).toBeCloseTo(25, 6)

    // 反向放大回 1.0 精确还原为 200
    expect(computeZoomScrollOffset(25, 150, 0.5, 1)).toBeCloseTo(200, 6)

    // 不会返回负滚动量
    expect(computeZoomScrollOffset(10, 200, 1, 0.5)).toBe(0)

    // 非法比例安全返回非负原值
    expect(computeZoomScrollOffset(120, 100, 0, 1)).toBe(120)
    expect(computeZoomScrollOffset(-10, 100, 1, 0)).toBe(0)
  })

  it('stepTechTreeScale 按步长增减并消除浮点尾差与钳制边界', () => {
    expect(stepTechTreeScale(0.72, 1)).toBe(0.84)
    expect(stepTechTreeScale(0.72, -1)).toBe(0.6)
    expect(stepTechTreeScale(1, 1)).toBe(1.12)
    expect(stepTechTreeScale(1, -1)).toBe(0.88)
    expect(stepTechTreeScale(TECH_TREE_MAX_SCALE, 1)).toBe(TECH_TREE_MAX_SCALE)
    expect(stepTechTreeScale(1.36, 1)).toBe(TECH_TREE_MAX_SCALE)
    expect(stepTechTreeScale(TECH_TREE_MIN_SCALE, -1)).toBe(TECH_TREE_MIN_SCALE)
    expect(stepTechTreeScale(0.4, -1)).toBe(TECH_TREE_MIN_SCALE)
  })
})
