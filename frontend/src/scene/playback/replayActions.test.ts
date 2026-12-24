import { expect, it } from 'vitest'
import { createReplayActions } from './replayActions.js'
import { createTrailState, advanceTrail } from '../treadMarks.js'
import { createTreadHistory } from './treadHistory.js'

it('matches a full fold before, on and after simultaneous actions across checkpoint boundaries', () => {
  const rows = Array.from({ length: 2400 }, (_, index) => ({
    at: Math.floor(index / 9) / 4, key: index % 7, value: index % 4 ? index : null,
  })).reverse()
  const sample = createReplayActions([...rows, { at: NaN, key: 99, value: 0 }])
  const other = createReplayActions(rows)
  const ordered = rows.slice().sort((a, b) => a.at - b.at)
  const atStart = new Map(other(0))
  for (const time of [0, 1, 20, 60, 60, 11.9999, 12, 12.0001, 100, -1, 1, 40, 31, 0]) {
    const expected = new Map()
    for (const row of ordered) {
      if (row.at > time) break
      if (row.value === null) expected.delete(row.key)
      else expected.set(row.key, row.value)
    }
    expect([...sample(time)]).toEqual([...expected])
  }
  expect(other(0)).toEqual(atStart)
})

it('rewinds both track rings without retaining new stamps or the previous GPU write cursor', () => {
  const history = createTreadHistory()
  const layout = { start: 0, left: 1, right: 1, width: 1, spacing: 1 }
  const path = { builtT: -Infinity, L: createTrailState(), R: createTrailState() }
  history.restore(path, 5, layout)
  for (const side of [path.L, path.R]) {
    advanceTrail(side, Array.from({ length: 20 }, (_, x) => ({ x, z: 0, t: x / 4, yaw: 0 })), 1, 5)
    side.written = side.total
  }
  history.save(path, 5)
  const expected = JSON.stringify(path.L.segs)
  for (const time of [10, 15]) {
    path.builtT = time
    path.L.anchor.x = 100
    path.L.segs.splice(0)
    path.R.segs.splice(0)
    history.restore(path, 5, layout)
    expect(path.builtT).toBe(5)
    for (const side of [path.L, path.R]) {
      expect(JSON.stringify(side.segs)).toBe(expected)
      expect(side.anchor.x).toBe(19)
      expect(side.written).toBe(side.total - 5)
    }
  }
  history.restore(path, 8, { ...layout, start: 2 })
  expect(path.builtT).toBe(2)
  expect(path.L.total).toBe(0)
  expect(path.R.total).toBe(0)
})
