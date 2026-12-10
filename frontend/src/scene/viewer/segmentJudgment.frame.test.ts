import { describe, expect, it } from 'vitest'
import { decodeB255, segmentBoxFrameOffset } from './segmentJudgment.ts'

// 20261210_1300 Pz. II J（tank 51729）实测数据；method8 hash6 =
// [0xff,0xc2,0x94,0xb1,0xc3,0x87]，服务器 method20 终点 y=36.166，目标接地 y=34.838。
const PZ2J = {
  model_origins: {
    track: [0, 0, 0.7532640099525452],
    turret: [0, 0.03950800001621246, 0.800898015499115],
  },
}
const PZ2J_HULL_BOX = {
  min: [-0.7629010081291199, -2.0404651165008545, -0.405036985874176],
  max: [0.7629010081291199, 1.9954819679260254, 0.8653990030288696],
}

describe('DecodeShotSegment 部件盒帧偏移', () => {
  it('hull 盒以 track 原点为帧 → 返回 model_origins.track', () => {
    expect(segmentBoxFrameOffset(PZ2J, 1)).toEqual([0, 0, 0.7532640099525452])
  })

  it('chassis 已在地面帧、turret/gun 用部件网格矩阵 → 不额外平移', () => {
    expect(segmentBoxFrameOffset(PZ2J, 0)).toBeNull()
    expect(segmentBoxFrameOffset(PZ2J, 2)).toBeNull()
    expect(segmentBoxFrameOffset(PZ2J, 3)).toBeNull()
  })

  it('缺 model_origins/track 时 fail-closed 不加偏移', () => {
    expect(segmentBoxFrameOffset(null, 1)).toBeNull()
    expect(segmentBoxFrameOffset({ model_origins: {} }, 1)).toBeNull()
  })

  it('Pz. II J 服务器终点只在 +track 后的 hull 盒内——漏偏移必然错位', () => {
    const z = (b: number) =>
      decodeB255(b, PZ2J_HULL_BOX.min[2], PZ2J_HULL_BOX.max[2] - PZ2J_HULL_BOX.min[2])
    // P1 高度分量 = hash6 b3（placePt 的 q[2]）
    const p1LocalZ = z(0x94)
    const trackZ = PZ2J.model_origins.track[2]
    expect(p1LocalZ).toBeCloseTo(0.3325, 3)
    expect(p1LocalZ + trackZ).toBeCloseTo(1.0856, 3)
    // 服务器 method20 终点在目标局部系的高度 = 36.166 - 34.838 = 1.328m
    const endpointLocalZ = 36.166 - 34.838
    expect(endpointLocalZ).toBeGreaterThan(PZ2J_HULL_BOX.max[2]) // 不在未平移盒内
    expect(endpointLocalZ).toBeLessThan(PZ2J_HULL_BOX.max[2] + trackZ) // 在 +track 盒内
  })
})
