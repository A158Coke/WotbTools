import * as THREE from 'three'
import type { Object3D } from 'three'
import { modelPartNumber, requireModelConfig, selectModelPart, type ModelPartConfig } from '../modelPartConfig.js'

type GlbTankConfig = ModelPartConfig & { gun_origin?: number[] }

export interface GlbStaticData {
  tank_id?: number
  configs?: GlbTankConfig[] | null
  model_origins?: { track?: number[]; turret?: number[] } | null
  initial_turret_rotation?: { pitch?: number; roll?: number; yaw?: number } | null
}

export interface GlbParts {
  turretNode: Object3D | null
  /** Nodes that follow the gun pitch: the barrel plus the mantlet/shield. */
  gunNodes: Object3D[]
  /** Subset of gunNodes that moves with recoil (the authored gun body only). */
  recoilNodes: Object3D[]
  tP: [number, number, number]
  gP: [number, number, number]
  hullGroup: THREE.Group | null
  poseT: THREE.Matrix4
  poseG: THREE.Matrix4
  itr: { pitch?: number; roll?: number; yaw?: number } | null
}

export function collectGlbParts(model: Object3D, sd: GlbStaticData | null, sel: GlbTankConfig | null): GlbParts | null {
  const byGroup = new Map<number, Object3D[]>(); const turrets: Object3D[] = []
  model.traverse(n => {
    const nm = n.name || ''
    const gm = nm.match(/^gun_(\d+)/)
    const tm = nm.match(/^turret_(\d+)$/)
    if (gm) { const g = parseInt(gm[1], 10); if (!byGroup.has(g)) byGroup.set(g, []); byGroup.get(g)!.push(n) }
    else if (tm) turrets.push(n)
  })
  const gunGroups = Array.from(byGroup.keys()).sort((a, b) => a - b)
    .map(k => byGroup.get(k)!.sort((a, b) => ((a.name || '') < (b.name || '') ? -1 : 1)))
  const turretNo = (n: Object3D) => parseInt(n.name.match(/\d+/)?.[0] ?? '', 10) || 0
  turrets.sort((a, b) => (turretNo(a) - turretNo(b)))
  const cfg = sel ?? requireModelConfig(sd?.configs, null, sd?.tank_id)
  const turretNode = selectModelPart(turrets, cfg, "turret", "visual", sd?.tank_id, node => modelPartNumber(node.name)) ?? null
  const grp = selectModelPart(gunGroups, cfg, "gun", "visual", sd?.tank_id, group => modelPartNumber(group[0].name)) ?? []
  gunGroups.forEach(group => group.forEach(node => { node.visible = group === grp }))
  turrets.forEach(node => { node.visible = node === turretNode })
  // The client recoils `gun_NN` itself; the mantlet (`gun_NN_mask`) only inherits
  // turret/pitch, never the recoil travel. Extra gun parts (`_nc`, `_obves`,
  // `_mask_cap`, ...) are children of one of these nodes and follow by hierarchy.
  const recoilNodes = grp.filter(n => /^gun_\d+$/.test(n.name || ''))
  const shieldNodes = grp.filter(n => /^gun_\d+_mask$/.test(n.name || ''))
  if (recoilNodes.length !== 1) throw new Error("tank " + sd?.tank_id + ": expected one gun barrel for node " + cfg.gun_node)
  const gunNodes = [...recoilNodes, ...shieldNodes]
  const mo = sd && sd.model_origins
  if (!mo?.track || !mo.turret) throw new Error("tank " + sd?.tank_id + ": missing model pivots")
  const tP: [number, number, number] = [mo.track[0] + mo.turret[0], mo.track[1] + mo.turret[1], mo.track[2] + mo.turret[2]]
  const gP: [number, number, number] = (cfg && cfg.gun_origin)
    ? [tP[0] + cfg.gun_origin[0], tP[1] + cfg.gun_origin[1], tP[2] + cfg.gun_origin[2]]
    : [tP[0], tP[1], tP[2]]
  let hullGroup: THREE.Group | null = null
  const chassisNode = (() => {
    let hit: Object3D | null = null
    model.traverse((n) => {
      if (!hit && /^chassis_(track|wheel)_/i.test(n.name || '')) hit = n
    })
    return hit as Object3D | null
  })()
  const modelRoot = chassisNode && chassisNode.parent ? chassisNode.parent : null
  if (modelRoot) {
    hullGroup = new THREE.Group()
    hullGroup.name = '__hullGroup'
    for (const child of [...modelRoot.children]) {
      if (/^chassis_(track|wheel)_/i.test(child.name || '')) continue
      hullGroup.add(child)
    }
    modelRoot.add(hullGroup)
  }
  return { turretNode, gunNodes, recoilNodes, tP, gP, hullGroup,
           poseT: new THREE.Matrix4(), poseG: new THREE.Matrix4(),
           itr: (sd && sd.initial_turret_rotation) || null }
}
