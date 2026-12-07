import { describe, expect, it } from 'vitest'
import {
  TECH_TREE_CELL_HEIGHT,
  TECH_TREE_CELL_WIDTH,
  TECH_TREE_MAX_SCALE,
  TECH_TREE_MIN_SCALE,
  TECH_TREE_MIN_TOUCH_TARGET,
  TECH_TREE_PORTRAIT_INITIAL_SCALE,
  TECH_TREE_ZOOM_STEP,
  clampTechTreeScale,
  computeTechTreeFitScale,
  computeTechTreeInitialScale,
  computeZoomScrollOffset,
  resolveTechTreeFitTarget,
  stepTechTreeScale,
} from './techTreeZoom.ts'

describe('techTreeZoom 缩放几何纯函数', () => {
  it('常量定义符合约定边界并守住 44×44 触控底线', () => {
    expect(TECH_TREE_CELL_WIDTH).toBe(216)
    expect(TECH_TREE_CELL_HEIGHT).toBe(96)
    expect(TECH_TREE_MIN_TOUCH_TARGET).toBe(44)
    expect(TECH_TREE_MIN_SCALE).toBe(0.46)
    expect(TECH_TREE_CELL_WIDTH * TECH_TREE_MIN_SCALE).toBeGreaterThanOrEqual(TECH_TREE_MIN_TOUCH_TARGET)
    expect(TECH_TREE_CELL_HEIGHT * TECH_TREE_MIN_SCALE).toBeGreaterThanOrEqual(TECH_TREE_MIN_TOUCH_TARGET)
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

  it('resolveTechTreeFitTarget 与 computeTechTreeFitScale 区分一屏可装下与受 44px 底线钳制的最小缩放', () => {
    // 4x10 fixture 树 (864x960) 放入平板视口 (700x800) 可完整装下
    const tabletFit = resolveTechTreeFitTarget(700, 800, 864, 960)
    expect(tabletFit.fitsEntireTree).toBe(true)
    expect(tabletFit.scale).toBeCloseTo((700 - 32) / 864, 6)
    expect(tabletFit.scale).toBeGreaterThanOrEqual(TECH_TREE_MIN_SCALE)
    expect(tabletFit.scale).toBeLessThan(1)
    expect(computeTechTreeFitScale(700, 800, 864, 960)).toBeCloseTo(tabletFit.scale, 6)

    // 窄手机视口 (360x480) 放超宽树 (2500x1200)：理想比例低于 0.46，钳制至触控底线并标记不可一屏放下
    const clampedFit = resolveTechTreeFitTarget(360, 480, 2500, 1200)
    expect(clampedFit.fitsEntireTree).toBe(false)
    expect(clampedFit.rawFitScale).toBeLessThan(TECH_TREE_MIN_SCALE)
    expect(clampedFit.scale).toBe(TECH_TREE_MIN_SCALE)
    expect(computeTechTreeFitScale(360, 480, 2500, 1200)).toBe(TECH_TREE_MIN_SCALE)

    // 短树不超过 1.0 且完整放下
    const shortTree = resolveTechTreeFitTarget(1400, 800, 216, 96)
    expect(shortTree.fitsEntireTree).toBe(true)
    expect(shortTree.scale).toBe(1)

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
    expect(stepTechTreeScale(0.5, -1)).toBe(TECH_TREE_MIN_SCALE)
  })
})
