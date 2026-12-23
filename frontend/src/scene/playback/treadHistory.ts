import { createTrailState, type TrailState } from '../treadMarks.js'

interface TreadPath { L: TrailState; R: TrailState; builtT: number }
type Layout = { start: number; left: number; right: number; spacing: number; width: number }

// A stamp is immutable once committed. The ring, open cross section and
// anchor are mutable and must not alias a snapshot or another vehicle.
function copy(side: TrailState): TrailState {
  return { ...side, anchor: { ...side.anchor }, open: side.open && { ...side.open },
    segs: side.segs.slice(), written: Math.max(0, side.total - side.segs.length) }
}

export function createTreadHistory() {
  const cache = new WeakMap<TreadPath, { layout: Layout; saved: TreadPath[] }>()
  function restore(path: TreadPath, time: number, layout: Layout) {
    const previous = cache.get(path)
    if (!previous || path.builtT === -Infinity || !sameLayout(previous.layout, layout)) {
      cache.set(path, { layout, saved: [] })
      Object.assign(path, { L: createTrailState(), R: createTrailState(), builtT: layout.start })
      return
    }
    if (time >= path.builtT) return
    const { saved } = previous
    while (saved.length && saved.at(-1)!.builtT > time) saved.pop()
    const point = saved.at(-1)
    path.L = point ? copy(point.L) : createTrailState()
    path.R = point ? copy(point.R) : createTrailState()
    path.builtT = point?.builtT ?? layout.start
  }

  function save(path: TreadPath, builtT: number) {
    const { saved } = cache.get(path)!
    if (saved.length === 12) saved.shift()
    saved.push({ builtT, L: copy(path.L), R: copy(path.R) })
  }

  return { restore, save }
}

function sameLayout(a: Layout, b: Layout) {
  return a.start === b.start && a.left === b.left && a.right === b.right && a.spacing === b.spacing && a.width === b.width
}
