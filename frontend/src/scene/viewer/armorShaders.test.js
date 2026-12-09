import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import * as THREE from 'three'
import { createArmorShaderContext, createDepthStencilTexture, PBR_FRAG } from './armorShaders.ts'

const passSource = readFileSync(fileURLToPath(new URL('./heatmapPasses.ts', import.meta.url)), 'utf8')

describe('armorShaders per-viewer context（评审 P1）', () => {
  it('两个 context 的 uniforms / 占位纹理互不共享', () => {
    const a = createArmorShaderContext()
    const b = createArmorShaderContext()
    expect(a.rcUniforms).not.toBe(b.rcUniforms)
    expect(a.resUniform).not.toBe(b.resUniform)
    expect(a.emptySpacedTexture()).not.toBe(b.emptySpacedTexture())
    a.resUniform.value.set(640, 480)
    a.rcUniforms.rcEnabled.value = true
    a.rcUniforms.rcMode.value = 2
    expect(b.resUniform.value.x).toBe(1)
    expect(b.rcUniforms.rcEnabled.value).toBe(false)
    expect(b.rcUniforms.rcMode.value).toBe(0)
  })

  it('材质绑定各自 context 的共享 uniforms：mutate A 不影响 B 的材质', () => {
    const a = createArmorShaderContext()
    const b = createArmorShaderContext()
    const ma = a.penetrationMaterial(100)
    const mb = b.penetrationMaterial(100)
    expect(ma.uniforms.rcEnabled).toBe(a.rcUniforms.rcEnabled)
    expect(mb.uniforms.rcEnabled).toBe(b.rcUniforms.rcEnabled)
    expect(ma.uniforms.rcEnabled).not.toBe(mb.uniforms.rcEnabled)
    a.rcUniforms.rcEnabled.value = true
    expect(mb.uniforms.rcEnabled.value).toBe(false)
    ma.dispose()
    mb.dispose()
  })

  it('dispose 只释放自己的占位纹理，B 的仍然可用', () => {
    const a = createArmorShaderContext()
    const b = createArmorShaderContext()
    const ta = a.emptySpacedTexture()
    const tb = b.emptySpacedTexture()
    const spy = vi.spyOn(ta, 'dispose')
    a.dispose()
    expect(spy).toHaveBeenCalledTimes(1)
    expect(tb.image).toBeTruthy()
    expect(a.emptySpacedTexture()).not.toBe(ta)
  })
})

describe('createDepthStencilTexture（厚度通道深度纹理）', () => {
  it('返回 DepthStencilFormat + UnsignedInt248Type 的 DepthTexture', () => {
    const tex = createDepthStencilTexture(320, 180)
    expect(tex.isDepthTexture).toBe(true)
    expect(tex.image.width).toBe(320)
    expect(tex.image.height).toBe(180)
    expect(tex.format).toBe(THREE.DepthStencilFormat)
    expect(tex.type).toBe(THREE.UnsignedInt248Type)
  })
  it('每次返回独立实例（resize 重建不复用已释放纹理）', () => {
    const a = createDepthStencilTexture(64, 64)
    const b = createDepthStencilTexture(64, 64)
    expect(a).not.toBe(b)
  })
})

describe('HEAT 逐 gap 衰减（第二近层深度）', () => {
  it('主甲材质带第二近层 uniform，默认无效（回放退回单 gap）', () => {
    const ctx = createArmorShaderContext()
    const mat = ctx.penetrationMaterial(100)
    expect(mat.uniforms.spacedSecondDepth).toBeTruthy()
    expect(mat.uniforms.spacedSecondValid.value).toBe(false)
    expect(mat.uniforms.spacedSecondDepth.value).toBe(ctx.emptySpacedTexture())
    mat.dispose()
  })

  it('PBR_FRAG 按「最近层→第二近层→主甲」拆成两段 0.5/m 乘积', () => {
    expect(PBR_FRAG).toContain('spacedSecondDepth')
    expect(PBR_FRAG).toContain('spacedSecondValid')
    expect(PBR_FRAG).toContain('secondLayerDist - spacedDist')
    expect(PBR_FRAG).toContain('primaryDist - secondLayerDist')
    expect(PBR_FRAG).toContain('spacedSecondValid > 0.5')
    // 无第二层时仍保留单 gap 回退（回放 / 单层）
    expect(PBR_FRAG).toContain('1.0 - 0.5 * distArmor')
  })

  it('厚度扣除在全部间隙衰减之后（保守顺序，不把卡片 BLOCKED 画成绿）', () => {
    // 逐层「扣厚→衰减」的剩余穿深 ≥ P·Πf − Σt（Σt 提前扣除会多衰减一层厚度）。
    // 着色器必须先乘 gapLoss 再扣 totalConsume，禁止回到 (P−Σt)·Πf 的旧顺序。
   expect(PBR_FRAG).toContain('pMin = pMin * gapLoss - consumed * (1.0 - gapLoss)')
    expect(PBR_FRAG).toContain('pMax = pMax * gapLoss - consumed * (1.0 - gapLoss)')
    expect(PBR_FRAG).not.toContain('pMin *= gapLoss')
    // 评审反例：200 穿 / 10+100 两层间隙甲 / 0.5m+0.5m / 50 主甲。
    const pen = 200, consumed = 10 + 100, hull = 50
    const gapLoss = (1 - 0.5 * 0.5) * (1 - 0.5 * 0.5)
    const conservative = pen * gapLoss - consumed
    const overstated = (pen - consumed) * gapLoss
    expect(conservative).toBeLessThan(hull) // 与 calculate() 的 BLOCKED 同向
    expect(overstated).toBeGreaterThan(hull) // 旧顺序会给出约 63% 的假绿
  })

  it('第二近层 pass 去掉最近层与主甲之后，用 LessEqual 取剩余入射面', () => {
    expect(passSource).toContain("const SECOND_DEPTH_FRAG")
    expect(passSource).toContain('texture2D(nearDepth')
    expect(passSource).toContain('texture2D(primaryDepth')
    expect(passSource).toContain('gl_FragCoord.z <= nd')
    expect(passSource).toContain('gl_FragCoord.z >= pd')
    expect(passSource).toContain('depthFunc: THREE.LessEqualDepth')
    expect(passSource).toContain('side: THREE.FrontSide')
    // 沿用原材质 side 会把 DoubleSide 模块的背面当成额外一层（非保守），禁止回归。
    expect(passSource).not.toContain('side: orig.side')
    expect(passSource).toContain('renderSpacedSecondPass')
    expect(passSource).toContain('spacedSecondValid')
    // 最远层（GreaterDepth）语义会把履带背面当成另一层，禁止回归。
    expect(passSource).not.toContain('GreaterDepth')
  })

  it('故障回放：1.17m + 0.76m 两 gap 的乘积可穿，单段聚合不可穿', () => {
    const pen = 1328.94, armor = 230.2 // Type 5：52mm 板 → 履带 → 145.6mm 板（等效 230.2）
    const perGap = (1 - 0.5 * 1.17) * (1 - 0.5 * 0.76)
    const aggregate = Math.max(0, 1 - 0.5 * (1.17 + 0.76))
    expect(pen * perGap).toBeGreaterThan(armor)
    expect(pen * aggregate).toBeLessThan(armor)
    // 保守顺序（先衰减后扣厚）在该实例上仍判击穿：间隙甲只有 52mm 板一层。
    expect(pen * perGap - 52).toBeGreaterThan(armor)
  })
})
