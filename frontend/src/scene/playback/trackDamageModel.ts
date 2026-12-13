import type { Object3D } from 'three'
import { trackSide, type VehicleDamageState } from '../../utils/shotComponentDamage.js'
import { parseTrackNodeName } from '../suspension.js'

// 客户端模型部件的 L/R 后缀与回放语义左右相反，配对前必须换算一次：
// 场景系为镜像约定（游戏系 x 取负、yaw 取负，Project src/wargaming/playback_viewer.rs
// 共享契约），GLB 挂载 qFrame = Ry(π)·Rx(−π/2) 再把模型 +x 送到场景 −x；而回放语义左
// （组件 35 = LEFT_TRACK，PROVEN：游戏 +X = 车辆左）渲染在场景 −X。因此模型 suffix R
// （线上 19537 实测：suffix R 全部节点在模型 +x）渲染在语义左、suffix L 渲染在语义右。
// 34/35 解码（shotComponentDamage）与导出器都不做翻转——本表是唯一的换算点。
const CLIENT_SUFFIX_TO_TRACK_SIDE = { L: 'R', R: 'L' } as const
const SIDES = ['L', 'R'] as const

export function attachTrackDamage(model: Object3D, alternate: Object3D) {
  // 两个桶的键是回放语义侧（trackSide 的 L/R），不是客户端后缀。
  const normal: Record<'L' | 'R', Object3D[]> = { L: [], R: [] }
  const broken: Record<'L' | 'R', Object3D[]> = { L: [], R: [] }
  model.traverse(node => {
    const track = parseTrackNodeName(node.name)
    if (track) normal[CLIENT_SUFFIX_TO_TRACK_SIDE[track.side]].push(node)
  })
  alternate.traverse(node => {
    for (const suffix of SIDES) {
      if (node.name === `chassis_track_crash_${suffix}`) {
        node.visible = false
        broken[CLIENT_SUFFIX_TO_TRACK_SIDE[suffix]].push(node)
      }
    }
  })
  const usable = SIDES.filter(side => normal[side].length > 0 && broken[side].length === 1)
  if (!usable.length) return null
  model.add(alternate)
  return (states: readonly VehicleDamageState[]) => {
    for (const side of usable) {
      const disabled = states.some(state => trackSide(state.component) === side && state.state === 'CRITICAL_DISABLED')
      const damagedNode = broken[side][0]
      if (damagedNode.visible === disabled) continue
      damagedNode.visible = disabled
      for (const node of normal[side]) node.visible = !disabled
    }
  }
}
