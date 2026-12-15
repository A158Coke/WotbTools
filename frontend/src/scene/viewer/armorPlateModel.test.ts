import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import {
  partitionArmorMeshes, plateThickness, retagSpacedSections, tagArmorPlates,
} from './armorPlateModel.ts'
import { createJudgmentHits } from './judgmentHits.ts'
import type { TankArmorConfig, TankArmorData } from './armorPlateModel.ts'

function meshNamed(name: string): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial())
  mesh.name = name
  return mesh
}

describe('armor id -1 means no armor', () => {
  // 超测 12.0 Gravedigger 碰撞网格把未分配板号的外壳标为 hull_armor_-1；
  // 该板号按装甲不存在处理（deco / 跳过），不能当作 0mm 主装甲或参与判定。
  const tankData: TankArmorData = {
    armor_model: {
      hull: { plates: { '1': 82, '13': 15 }, spaced: ['13', '9'] },
      chassis: { left_track: 25, right_track: 25 },
    },
    hull_spaced: ['13', '9'],
  }
  const config: TankArmorConfig = {
    turret_plates: { '14': 180 },
    turret_spaced: [],
    gun_plates: { '1': 152 },
    gun_spaced: [1],
    gun_thickness: 50,
  }

  it('marks -1 as deco without resolving thickness and excludes it from armor partitions', () => {
    const model = new THREE.Group()
    const sentinel = meshNamed('hull_armor_-1')
    const spaced = meshNamed('hull_armor_13')
    const turret = meshNamed('turret_01_armor_14')
    model.add(sentinel, spaced, turret)

    const lookedUp: string[] = []
    tagArmorPlates(model, (section, plateId) => {
      lookedUp.push(`${section}:${plateId}`)
      return plateThickness(tankData, config, section, plateId)
    })
    retagSpacedSections(model, tankData, config)

    expect(lookedUp).not.toContain('hull:-1')
    expect(sentinel.userData.armorSection).toBe('deco')
    expect(sentinel.userData.armorSectionOrig).toBeUndefined()
    expect(sentinel.userData.armorPlateId).toBe('-1')
    expect(sentinel.userData.armorThickness).toBe(0)
    expect(spaced.userData.armorSection).toBe('spaced')
    expect(spaced.userData.armorThickness).toBe(15)
    expect(turret.userData.armorThickness).toBe(180)

    const { primary, spaced: spacedMeshes } = partitionArmorMeshes(model)
    expect(primary).not.toContain(sentinel)
    expect(primary).toContain(turret)
    expect(spacedMeshes).toEqual([spaced])
  })

  it('does not resolve -1 as an armor hit in either tagged or fallback classification', () => {
    const armorModel = new THREE.Group()
    const tagged = meshNamed('hull_armor_-1')
    armorModel.add(tagged)
    tagArmorPlates(armorModel, () => 100)
    const untagged = meshNamed('hull_armor_-1')
    const { classifyHit } = createJudgmentHits({
      models: { armorModel, tankModel: null },
      hm: { getGunClipPlane: () => null },
      getPlateThickness: () => 100,
    } as unknown as Parameters<typeof createJudgmentHits>[0])
    const intersection = (object: THREE.Mesh) => ({
      object,
      point: new THREE.Vector3(),
      distance: 1,
      face: { normal: new THREE.Vector3(0, 0, 1) },
    }) as unknown as THREE.Intersection
    expect(classifyHit(intersection(tagged), null)).toBeNull()
    expect(classifyHit(intersection(untagged), null)).toBeNull()
  })
})