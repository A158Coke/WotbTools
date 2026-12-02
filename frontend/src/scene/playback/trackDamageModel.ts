import type { Object3D } from 'three'
import type { ModuleCrewResult } from '../../types/playback-v2.js'
import { parseTrackNodeName } from '../suspension.js'

const SIDES = ['L', 'R'] as const
const TRACK_COMPONENT = { L: 'LEFT_TRACK', R: 'RIGHT_TRACK' } as const

export function attachTrackDamage(model: Object3D, alternate: Object3D) {
  const normal: Record<'L' | 'R', Object3D[]> = { L: [], R: [] }
  const broken: Record<'L' | 'R', Object3D[]> = { L: [], R: [] }
  model.traverse(node => {
    const track = parseTrackNodeName(node.name)
    if (track) normal[track.side].push(node)
  })
  alternate.traverse(node => {
    for (const side of SIDES) {
      if (node.name === `chassis_track_crash_${side}`) {
        node.visible = false
        broken[side].push(node)
      }
    }
  })
  const usable = SIDES.filter(side => normal[side].length > 0 && broken[side].length === 1)
  if (!usable.length) return null
  model.add(alternate)
  return (states: readonly ModuleCrewResult[]) => {
    for (const side of usable) {
      const disabled = states.some(state => state.component === TRACK_COMPONENT[side] && state.state === 'CRITICAL_DISABLED')
      const damagedNode = broken[side][0]
      if (damagedNode.visible === disabled) continue
      damagedNode.visible = disabled
      for (const node of normal[side]) node.visible = !disabled
    }
  }
}
