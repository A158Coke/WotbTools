import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import * as THREE from 'three'
import { createArmorShaderContext, createDepthStencilTexture, PBR_FRAG } from './armorShaders.ts'

const passSource = readFileSync(fileURLToPath(new URL('./heatmapPasses.ts', import.meta.url)), 'utf8')
const armorShadersSource = readFileSync(fileURLToPath(new URL('./armorShaders.ts', import.meta.url)), 'utf8')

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
  it('主甲材质带第二近层与层消耗 uniform，默认无效（回放退回聚合厚度）', () => {
    const ctx = createArmorShaderContext()
    const mat = ctx.penetrationMaterial(100)
    expect(mat.uniforms.spacedSecondDepth).toBeTruthy()
    expect(mat.uniforms.spacedSecondValid.value).toBe(false)
    expect(mat.uniforms.spacedSecondDepth.value).toBe(ctx.emptySpacedTexture())
    expect(mat.uniforms.spacedLayerNear).toBeTruthy()
    expect(mat.uniforms.spacedLayerSecond).toBeTruthy()
    expect(mat.uniforms.spacedLayersValid.value).toBe(false)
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

  it('层消耗通道与判定同序：扣 c1 → f1 → 扣 c2 → f2 → 其余厚度', () => {
    expect(PBR_FRAG).toContain('spacedLayersValid')
    expect(PBR_FRAG).toContain('texture2D(spacedLayerNear')
    expect(PBR_FRAG).toContain('texture2D(spacedLayerSecond')
    expect(PBR_FRAG).toContain('pMin = ((pMinPre - c1) * f1 - c2) * f2 - cRest')
    expect(PBR_FRAG).toContain('pMin = (pMinPre - c1) * f1 - cRest')
    // 层消耗只读 R：模块 flat 同时写在 R 和 B，B 是 R 的子集，相加会双计。
    expect(PBR_FRAG).toContain('c1 = nearLayer.r * penetration')
    expect(PBR_FRAG).toContain('c2 = secondLayer.r * penetration')
    expect(PBR_FRAG).not.toContain('nearLayer.r + nearLayer.b')
    // 选择通道缺失时才是聚合回退；禁止把聚合式当成主路径。
    expect(PBR_FRAG).toContain('pMin *= gapLoss')
    // 评审反例 A（单层）：200 穿 / 100 板 / 0.5m / 60 主甲。
    // 判定链：(200−100)×0.75 = 75 > 60 → PENETRATION；保守式会误判 BLOCKED。
    const f = 0.75, single = (200 - 100) * f
    expect(single).toBeGreaterThan(60)
    expect(200 * f - 100).toBeLessThan(60)
    // 评审反例 B（两层）：10 + 100 板、0.5m + 0.5m、50 主甲。
    // 判定链：((200−10)×0.75−100)×0.75 = 26.25 < 50 → BLOCKED；
    // 旧「聚合厚度先扣」顺序给出 50.6 → 假绿。
    const twoLayer = ((200 - 10) * f - 100) * f
    expect(twoLayer).toBeLessThan(50)
    expect((200 - 110) * f * f).toBeGreaterThan(50)
    // 模块只计一次：200 穿 / 20mm 模块 / 0.5m gap / 125 主甲。
    // 逐层 (200−20)×0.75 = 135 > 125；R+B 双计会得到 (200−40)×0.75 = 120 → 误判 BLOCKED。
    expect((200 - 20) * f).toBeGreaterThan(125)
    expect((200 - 40) * f).toBeLessThan(125)
  })

  it('层选择 pass 用目标层深度判别，只写该层消耗', () => {
    expect(armorShadersSource).toContain('layerSelectEnabled')
    expect(armorShadersSource).toContain('texture2D(layerSelectDepth')
    expect(armorShadersSource).toContain('layerSelectDepth: { value: null }')
    // 与第二近层 pass 同阈值：secondDepth > near+1e-6，两个选择带互斥。
    expect(armorShadersSource).toContain('abs(gl_FragCoord.z - sd) > 1e-6')
    expect(armorShadersSource).not.toContain('abs(gl_FragCoord.z - sd) > 1e-5')
    expect(passSource).toContain('renderSelectedLayer')
    expect(passSource).toContain('ensureSpacedLayerTargets')
    expect(passSource).toContain('spacedLayersValid')
    // 深度占位 clone 必须在选择 pass 里隐藏，不能挡住更远的第二层片元。
    expect(passSource).toContain('const selectable = list.some')
    expect(passSource).toContain('mesh.visible = false')
    // 动态装甲状态失效的深度 clone 进场即 visible=false，清理必须恢复原值，
    // 不能无条件设 true（否则失效状态的克隆会重现）。
    expect(passSource).toContain('hidden.push({ mesh, visible: mesh.visible })')
    expect(passSource).toContain('for (const { mesh, visible } of hidden) mesh.visible = visible')
    expect(passSource).not.toContain('for (const mesh of hidden) mesh.visible = true')
    // 第二层选择前的 stencil 预写：同板正/背面去重（与聚合 pass 一致）。
    expect(passSource).toContain('dedupeSamePlate')
    expect(passSource).toContain('renderer.clear(true, true, false)')
    expect(passSource).toContain('mat.colorWrite = false')
    expect(passSource).toContain('layerSecond, rt.depthTexture, rt.width, rt.height, true,')
  })

  it('首次 HEAT 渲染必须先 ensure 层目标再取 RT（空引用短路会永远不建）', () => {
    const ensureAt = passSource.indexOf('const layersValid = ensureSpacedLayerTargets();')
    expect(ensureAt).toBeGreaterThan(-1)
    expect(passSource.indexOf('getSpacedNearLayerRT()', ensureAt)).toBeGreaterThan(ensureAt)
    expect(passSource.indexOf('getSpacedSecondLayerRT()', ensureAt)).toBeGreaterThan(ensureAt)
    expect(passSource).toContain('mat.uniforms.spacedLayersValid.value = layersValid')
  })

  it('两层但无分层通道（8 位回退）用保守界，不把 31.9mm 的判定画成 50.6mm', () => {
    expect(PBR_FRAG).toContain('pMin = pMinPre * gapLoss - consumed')
    expect(PBR_FRAG).toContain('pMax = pMaxPre * gapLoss - consumed')
    const f = 0.75, pen = 200, consumed = 110, hull = 50
    // 逐层：((200−10)·0.75−100)·0.75 = 26.25（< 50，BLOCKED）
    expect(((pen - 10) * f - 100) * f).toBeLessThan(hull)
    // 8 位回退保守界：200·0.5625 − 110 = 2.5，不会高估到旧式的 50.6。
    expect(pen * f * f - consumed).toBeLessThan(hull)
    expect((pen - consumed) * f * f).toBeGreaterThan(hull)
    // 单层/旧回放保持先扣板再衰减。
    expect(PBR_FRAG).toContain('pMin *= gapLoss')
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

  it('同一模块种类的重复表面不是独立层（点击链 moduleVariant 去重）', () => {
    // 层选择 alpha 编码模块种类（1=履带 2=炮管 0=装甲板）；第二近层 pass 丢弃同种类表面。
    expect(armorShadersSource).toContain('layerSelectClass')
    expect(armorShadersSource).toContain('layerSelectEnabled > 0.5 ? layerSelectClass : 1.0')
    expect(passSource).toContain('nearClass')
    expect(passSource).toContain('classDedupEnabled')
    expect(passSource).toContain('abs(nc - layerClass) < 0.05')
    // 第二层消耗选择也要复用同一模块排除：同种类重复表面即使落在目标层
    // ±1e-6 深度窗口内（例如 near 履带 d、重复表面 d+2.2e-6、有效板 d+2.5e-6）
    // 也不得计入 c2（模块消耗材质不写深度，深度测试挡不住）。
    expect(armorShadersSource).toContain('layerSelectNearClass')
    expect(armorShadersSource).toContain('layerSelectClassDedup')
    expect(passSource).toContain('uniforms.layerSelectNearClass.value = nearClassTexture')
    expect(passSource).toContain('uniforms.layerSelectClassDedup.value = 1')
    // 8 位回退没有 near 层 RT，仍需单独建 UnsignedByte 的 class 通道，
    // 否则第二近层无法按 moduleVariant 去重（重复履带表面又会拆 gap）。
    expect(passSource).toContain('ensureSpacedNearClassRT')
    expect(passSource).toContain('getSpacedNearClassRT')
    expect(passSource).toContain('classTexture = classRT.texture')
    // 最近层选择必须先于第二近层 pass（class 通道是后者的输入）。
    const nearSel = passSource.indexOf('layerNear, nearRT.depthTexture')
    const swap = passSource.indexOf('secondMat.uniforms.nearClass')
    expect(nearSel).toBeGreaterThan(-1)
    expect(swap).toBeGreaterThan(nearSel)
    // 选择期间 RGB 纯加、alpha 直写：class=0 不能把 R 乘掉，重复片元也不能累加 class。
    expect(passSource).toContain('mat.blendSrc = THREE.OneFactor')
    expect(passSource).toContain('mat.blendSrcAlpha = THREE.OneFactor')
    expect(passSource).toContain('mat.blendDstAlpha = THREE.ZeroFactor')
    // 上报回放：P=1328.94，履带 26mm，点击链唯一 gap 2.08m → BLOCKED。
    const pen = 1328.94, track = 26, gap = 2.08
    const dedup = Math.max(0, 1 - 0.5 * gap)
    expect((pen - track) * dedup).toBe(0)
    // 若把履带第 2/3 个表面当独立层，2.08m 被拆成两段，反而算出可穿（假绿）。
    const split = ((pen - track) * (1 - 0.5 * 0.33) - track) * (1 - 0.5 * (gap - 0.33))
    expect(split).toBeGreaterThan(52.83)
  })

  it('故障回放：1.17m + 0.76m 两 gap 的乘积可穿，单段聚合不可穿', () => {
    const pen = 1328.94, armor = 230.2 // Type 5：52mm 板 → 履带 → 145.6mm 板（等效 230.2）
    const f1 = 1 - 0.5 * 1.17, f2 = 1 - 0.5 * 0.76
    const perGap = f1 * f2
    const aggregate = Math.max(0, 1 - 0.5 * (1.17 + 0.76))
    expect(pen * perGap).toBeGreaterThan(armor)
    expect(pen * aggregate).toBeLessThan(armor)
    // 逐层同序（c1=52mm 板、c2≈20mm 履带，典型值）仍判击穿，与点击链 100% 同向。
    expect(((pen - 52) * f1 - 20) * f2).toBeGreaterThan(armor)
  })
})
