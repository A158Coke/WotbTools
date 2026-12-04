import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { attachTrackDamage } from './trackDamageModel.js'

const namedGroup = (name: string) => {
  const node = new THREE.Group()
  node.name = name
  return node
}

const trackModel = () => {
  const root = new THREE.Group()
  root.add(namedGroup('hull'))
  for (const suffix of ['L', 'R'] as const) {
    const track = namedGroup(`chassis_track_${suffix}`)
    track.add(namedGroup('0000'))
    root.add(track)
  }
  return root
}

const crashModel = (suffixes: Array<'L' | 'R'> = ['L', 'R']) => {
  const root = new THREE.Group()
  for (const suffix of suffixes) root.add(namedGroup(`chassis_track_crash_${suffix}`))
  return root
}

describe('attachTrackDamage：客户端后缀 → 回放语义侧配对（场景镜像换算）', () => {
  it('语义左断（35）→ suffix R 承担：crash_R 显示、track_R 隐藏，suffix L 不动', () => {
    const model = trackModel()
    const apply = attachTrackDamage(model, crashModel())
    expect(apply).toBeTypeOf('function')
    if (!apply) throw new Error('expected usable track pairing')
    apply([{ component: 'LEFT_TRACK', state: 'CRITICAL_DISABLED' }])
    expect(model.getObjectByName('chassis_track_crash_R')?.visible).toBe(true)
    expect(model.getObjectByName('chassis_track_R')?.visible).toBe(false)
    expect(model.getObjectByName('chassis_track_crash_L')?.visible).toBe(false)
    expect(model.getObjectByName('chassis_track_L')?.visible).toBe(true)
    expect(model.getObjectByName('hull')?.visible).toBe(true)
  })

  it('语义右断（34）→ suffix L 承担（镜像）', () => {
    const model = trackModel()
    const apply = attachTrackDamage(model, crashModel())
    if (!apply) throw new Error('expected usable track pairing')
    apply([{ component: 'RIGHT_TRACK', state: 'CRITICAL_DISABLED' }])
    expect(model.getObjectByName('chassis_track_crash_L')?.visible).toBe(true)
    expect(model.getObjectByName('chassis_track_L')?.visible).toBe(false)
    expect(model.getObjectByName('chassis_track_crash_R')?.visible).toBe(false)
    expect(model.getObjectByName('chassis_track_R')?.visible).toBe(true)
  })

  it('两侧同断 → 两侧都切换；状态清空 → 恢复完整履带', () => {
    const model = trackModel()
    const apply = attachTrackDamage(model, crashModel())
    if (!apply) throw new Error('expected usable track pairing')
    const both = [
      { component: 'LEFT_TRACK', state: 'CRITICAL_DISABLED' },
      { component: 'RIGHT_TRACK', state: 'CRITICAL_DISABLED' },
    ] as const
    apply(both)
    expect(model.getObjectByName('chassis_track_crash_L')?.visible).toBe(true)
    expect(model.getObjectByName('chassis_track_crash_R')?.visible).toBe(true)
    expect(model.getObjectByName('chassis_track_L')?.visible).toBe(false)
    expect(model.getObjectByName('chassis_track_R')?.visible).toBe(false)
    apply([])
    expect(model.getObjectByName('chassis_track_crash_L')?.visible).toBe(false)
    expect(model.getObjectByName('chassis_track_crash_R')?.visible).toBe(false)
    expect(model.getObjectByName('chassis_track_L')?.visible).toBe(true)
    expect(model.getObjectByName('chassis_track_R')?.visible).toBe(true)
  })

  it('fail-closed：一侧缺 crash 节点时该语义侧不切换，不得错拿另一侧', () => {
    const model = trackModel()
    const apply = attachTrackDamage(model, crashModel(['L'])) // 仅 suffix L → 可用侧 = 语义右
    if (!apply) throw new Error('expected the suffix-L pairing to be usable')
    apply([{ component: 'LEFT_TRACK', state: 'CRITICAL_DISABLED' }])
    expect(model.getObjectByName('chassis_track_crash_L')?.visible).toBe(false)
    expect(model.getObjectByName('chassis_track_R')?.visible).toBe(true)
    expect(model.getObjectByName('chassis_track_L')?.visible).toBe(true)
    apply([{ component: 'RIGHT_TRACK', state: 'CRITICAL_DISABLED' }])
    expect(model.getObjectByName('chassis_track_crash_L')?.visible).toBe(true)
    expect(model.getObjectByName('chassis_track_L')?.visible).toBe(false)
    expect(model.getObjectByName('chassis_track_R')?.visible).toBe(true)
  })

  it('无可用配对 → 返回 null 且不挂载 alternate', () => {
    const model = new THREE.Group()
    const alternate = crashModel()
    expect(attachTrackDamage(model, alternate)).toBeNull()
    expect(model.children).not.toContain(alternate)
  })

  it('段编号履带节点（chassis_track_L_0000 形）同样按表换算', () => {
    const root = new THREE.Group()
    for (const suffix of ['L', 'R'] as const) {
      for (const segment of [0, 1]) {
        const track = namedGroup(`chassis_track_${suffix}_${segment}`)
        track.add(namedGroup('0000'))
        root.add(track)
      }
    }
    const apply = attachTrackDamage(root, crashModel())
    if (!apply) throw new Error('expected usable track pairing')
    apply([{ component: 'LEFT_TRACK', state: 'CRITICAL_DISABLED' }])
    expect(root.getObjectByName('chassis_track_R_0')?.visible).toBe(false)
    expect(root.getObjectByName('chassis_track_R_1')?.visible).toBe(false)
    expect(root.getObjectByName('chassis_track_crash_R')?.visible).toBe(true)
    expect(root.getObjectByName('chassis_track_L_0')?.visible).toBe(true)
    expect(root.getObjectByName('chassis_track_L_1')?.visible).toBe(true)
  })
})
