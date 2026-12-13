import { describe, it, expect, vi, afterEach } from 'vitest'
import * as THREE from 'three'
import { collectGlbParts } from './glbParts.ts'


const namedMesh = (name) => {
  const m = new THREE.Mesh(new THREE.BufferGeometry())
  m.name = name
  return m
}

function normalTank() {
  const root = new THREE.Group()
  const gun01 = new THREE.Group(); gun01.name = 'gun_01'
  gun01.add(namedMesh('m_barrel'))
  const gunMask = new THREE.Group(); gunMask.name = 'gun_01_mask'
  gunMask.add(namedMesh('m_mask'))
  const gun02 = new THREE.Group(); gun02.name = 'gun_02'
  gun02.add(namedMesh('m_barrel2'))
  const t1 = new THREE.Group(); t1.name = 'turret_01'; t1.add(gun01, gunMask)
  const t2 = new THREE.Group(); t2.name = 'turret_02'; t2.add(gun02)
  root.add(namedMesh('hull'), t1, t2)
  root.add(namedMesh('chassis_track_L'), namedMesh('chassis_track_R'))
  root.add(namedMesh('chassis_wheel_L_01'), namedMesh('chassis_wheel_R_01'))
  return root
}

function tdTank() {
  const root = new THREE.Group()
  const gun = new THREE.Group(); gun.name = 'gun_01'
  gun.add(namedMesh('m_barrel'))
  root.add(namedMesh('hull'), gun)
  root.add(namedMesh('chassis_track_L'), namedMesh('chassis_track_R'))
  return root
}

const origins = { track: [1, 2, 3], turret: [10, 20, 30] }
const defaultConfig = { turret_node: 1, gun_node: 1 }
const fixedGunConfig = { ...defaultConfig, model_has_turret: false }
const sdOf = (extra = {}) => ({ model_origins: origins, configs: [defaultConfig], ...extra })

afterEach(() => vi.restoreAllMocks())

describe('collectGlbParts（普通坦克）', () => {
  it('没有选择时使用唯一的客户端配置', () => {
    const model = normalTank()
    const p = collectGlbParts(model, sdOf(), null)
    expect(p).not.toBeNull()
    expect(p.turretNode.name).toBe('turret_01')
    expect(p.gunNodes.map(n => n.name)).toEqual(['gun_01', 'gun_01_mask'])
    expect(p.recoilNodes.map(n => n.name)).toEqual(['gun_01'])
    expect(model.getObjectByName('turret_01').visible).toBe(true)
    expect(model.getObjectByName('turret_02').visible).toBe(false)
    expect(model.getObjectByName('gun_02').visible).toBe(false)
    expect(p.tP).toEqual([11, 22, 33])
    expect(p.gP).toEqual([11, 22, 33])
    expect(p.gP).not.toBe(p.tP)
    expect(p.itr).toBeNull()
    expect(p.poseT).toEqual(new THREE.Matrix4())
    expect(p.poseG).toEqual(new THREE.Matrix4())
  })

  it('按明确配置的节点号选组并使用该配置的炮位', () => {
    const sd = {
      model_origins: origins,
      configs: [
        { turret_node: 1, gun_node: 1, gun_origin: [0, 1, 2] },
        { turret_node: 2, gun_node: 2, gun_origin: [0.5, 1.5, 2.5] },
      ],
    }
    const model = normalTank()
    const p = collectGlbParts(model, sd, sd.configs[1])
    expect(p.turretNode.name).toBe('turret_02')
    expect(p.gunNodes.map(n => n.name)).toEqual(['gun_02'])
    expect(model.getObjectByName('gun_01').visible).toBe(false)
    expect(model.getObjectByName('gun_02').visible).toBe(true)
    expect(p.gP).toEqual([11.5, 23.5, 35.5])
  })

  it('ambiguous replay loadout and index-only data report an error', () => {
    const sd = sdOf({ configs: [defaultConfig, { turret_node: 2, gun_node: 2 }] })
    expect(() => collectGlbParts(normalTank(), sd, null)).toThrow(/unresolved configuration/)
    expect(() => collectGlbParts(normalTank(), sdOf({ configs: [{ gun_index: 0, turret_index: 0 }] }), null))
      .toThrow(/missing authoritative turret_node/)
  })

  it('uses the mounted client loadout and its pivot when legacy indices agree', () => {
    const legacy = { turret_index: 0, gun_index: 0 }
    const stock = { ...legacy, turret_node: 1, gun_node: 1, gun_origin: [0, 1, 2] }
    const top = { ...legacy, turret_node: 2, gun_node: 2, gun_origin: [3, 4, 5] }
    const parts = collectGlbParts(normalTank(), sdOf({ configs: [stock, top] }), top)
    expect(parts.turretNode.name).toBe('turret_02')
    expect(parts.recoilNodes.map(n => n.name)).toEqual(['gun_02'])
    expect(parts.gP).toEqual([14, 26, 38])
  })

  it('炮盾子树：摆位只取 gun_NN(+_mask)，其余 gun_XX_* 不进 gunNodes（避免双重旋转）', () => {
    const model = normalTank()
    const nc = new THREE.Group(); nc.name = 'gun_01_mask_nc'
    model.getObjectByName('gun_01').add(nc)
    const p = collectGlbParts(model, sdOf(), null)
    const names = p.gunNodes.map(n => n.name)
    expect(names).toEqual(['gun_01', 'gun_01_mask'])
    expect(names).not.toContain('gun_01_mask_nc')
  })

  it('后坐只作用于火炮本体：炮盾及盾上挂件不进 recoilNodes', () => {
    const model = normalTank()
    const cap = new THREE.Group(); cap.name = 'gun_01_mask_cap'
    model.getObjectByName('gun_01_mask').add(cap)
    const p = collectGlbParts(model, sdOf(), null)
    expect(p.gunNodes.map(n => n.name)).toEqual(['gun_01', 'gun_01_mask'])
    expect(p.recoilNodes.map(n => n.name)).toEqual(['gun_01'])
    expect(p.recoilNodes).not.toContain(cap)
  })

  it('无炮盾时整组即火炮本体，后坐仍只落在精确 gun_NN', () => {
    const model = tdTank()
    const p = collectGlbParts(model, sdOf(), fixedGunConfig)
    expect(p.gunNodes.map(n => n.name)).toEqual(['gun_01'])
    expect(p.recoilNodes.map(n => n.name)).toEqual(['gun_01'])
  })

  it('只剩附件时报告炮管几何缺失', () => {
    const root = new THREE.Group()
    const gun = new THREE.Group(); gun.name = 'gun_01_weird'
    gun.add(namedMesh('m_barrel'))
    root.add(gun, namedMesh('hull'))
    expect(() => collectGlbParts(root, sdOf(), fixedGunConfig)).toThrow(/expected one gun barrel/)
  })

  it('__hullGroup：非底盘子树移入 hullGroup，底盘留根上，hullGroup 挂回根', () => {
    const model = normalTank()
    const p = collectGlbParts(model, sdOf(), null)
    const hg = model.getObjectByName('__hullGroup')
    expect(hg).not.toBeNull()
    expect(p.hullGroup).toBe(hg)
    const childNames = hg.children.map(c => c.name).sort()
    expect(childNames).toEqual(['hull', 'turret_01', 'turret_02'])
    expect(model.children.map(c => c.name)).toContain('chassis_track_L')
    expect(model.children.map(c => c.name)).toContain('chassis_wheel_R_01')
  })

  it('底盘命名不符（未知模型）→ hullGroup=null（fail-safe 回落刚体）', () => {
    const root = new THREE.Group()
    const gun = new THREE.Group(); gun.name = 'gun_01'
    gun.add(namedMesh('m_barrel'))
    root.add(namedMesh('hull'), gun, namedMesh('bogey_left'))
    const p = collectGlbParts(root, sdOf(), fixedGunConfig)
    expect(p).not.toBeNull()
    expect(p.hullGroup).toBeNull()
  })

  it('initial_turret_rotation 透传为 itr', () => {
    const sd = sdOf({ initial_turret_rotation: { pitch: 1 } })
    expect(collectGlbParts(normalTank(), sd, null).itr).toEqual({ pitch: 1 })
  })
})

describe('collectGlbParts（固定战斗室 TD）', () => {
  it('无 turret_N 实体但炮管组在 → 正常装配，turretNode=null（fallback 而非退代理车）', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const model = tdTank()
    const p = collectGlbParts(model, sdOf(), fixedGunConfig)
    expect(warn).not.toHaveBeenCalled()
    expect(p).not.toBeNull()
    expect(p.turretNode).toBeNull()
    expect(p.gunNodes.map(n => n.name)).toEqual(['gun_01'])
    expect(p.tP).toEqual([11, 22, 33])
  })

  it('缺少炮管组时报告视觉部件错误', () => {
    const root = new THREE.Group()
    root.add(namedMesh('hull'))
    expect(() => collectGlbParts(root, sdOf(), fixedGunConfig)).toThrow(/missing visual gun_01/)
  })
})

describe('collectGlbParts（数据不全）', () => {
  it('缺失模式数据或原点时报告错误', () => {
    expect(() => collectGlbParts(normalTank(), null, null)).toThrow(/unresolved configuration/)
    expect(() => collectGlbParts(normalTank(), { model_origins: { track: [1, 2, 3] } }, defaultConfig))
      .toThrow(/missing model pivots/)
  })
})

describe('collectGlbParts（节点顺序契约）', () => {
  it('炮塔按客户端节点号匹配，与出现顺序无关', () => {
    const root = new THREE.Group()
    const gun = new THREE.Group(); gun.name = 'gun_01'
    gun.add(namedMesh('m_barrel'))
    const t3 = new THREE.Group(); t3.name = 'turret_03'; t3.add(namedMesh('m_t3'))
    const t1 = new THREE.Group(); t1.name = 'turret_01'; t1.add(gun)
    root.add(t3, t1)
    const p = collectGlbParts(root, sdOf(), { turret_node: 3, gun_node: 1 })
    expect(p.turretNode.name).toBe('turret_03')
  })
})
