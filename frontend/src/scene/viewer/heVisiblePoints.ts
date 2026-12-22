import { Matrix4, Vector3 } from 'three'

// A small software depth buffer schedules surface vertices. It never supplies
// armor, coverage or damage to the shader. All blast rays use the full 3D grid.
export function visiblePoints(points: Float32Array, triangles: Uint32Array, sides: Uint8Array,
  projection: Matrix4, clip: number[] | null, size: number, deferred?: number[]) {
  const projected = new Float64Array(points.length)
  const v = new Vector3()
  const depth = new Float64Array(size * size).fill(Infinity)
  const face = new Int32Array(depth.length).fill(-1)
  const priority = new Float32Array(points.length / 3).fill(Infinity)
  const candidate = new Uint8Array(priority.length)
  for (let i = 0; i < points.length; i += 3) {
    v.fromArray(points, i).applyMatrix4(projection)
    projected[i] = (1 + v.x) * size / 2
    projected[i+1] = (1 + v.y) * size / 2
    projected[i+2] = v.z
  }
  const outside = (i: number) => clip && points[i]*clip[0] + points[i+1]*clip[1] + points[i+2]*clip[2] + clip[3] < 0
  for (let i = 0; i < triangles.length; i += 3) {
    const a = triangles[i]*3, b = triangles[i+1]*3, c = triangles[i+2]*3
    const flags = sides[i/3]
    if ((flags & 2) && outside(a) && outside(b) && outside(c)) continue
    const x = projected[a], y = projected[a+1], z = projected[a+2]
    const bx = projected[b], by = projected[b+1], cx = projected[c], cy = projected[c+1]
    const area = (bx-x)*(cy-y) - (by-y)*(cx-x)
    if (!area || (area < 0 && !(flags & 1))) continue
    const top = Math.max(0, Math.floor(Math.min(y,by,cy)))
    const bottom = Math.min(size-1, Math.floor(Math.max(y,by,cy)))
    const left = Math.max(0, Math.floor(Math.min(x,bx,cx)))
    const right = Math.min(size-1, Math.floor(Math.max(x,bx,cx)))
    if (left > right || top > bottom) continue
    candidate[triangles[i]] = candidate[triangles[i+1]] = candidate[triangles[i+2]] = 1
    for (let row = top; row <= bottom; row++) {
      for (let col = left; col <= right; col++) {
        const dx = col+.5-x, dy = row+.5-y
        const u = (dx*(cy-y) - dy*(cx-x))/area
        const w = (dy*(bx-x) - dx*(by-y))/area
        if (u < 0 || w < 0 || u+w > 1) continue
        const d = z + u*(projected[b+2]-z) + w*(projected[c+2]-z)
        const px = row*size + col
        if (d >= -1 && d <= 1 && d < depth[px]) {
          depth[px] = d
          face[px] = i
        }
      }
    }
  }
  const order: number[] = []
  for (let px = 0; px < face.length; px++) {
    const i = face[px]
    if (i < 0) continue
    const dist = (px%size-size/2)**2 + (Math.floor(px/size)-size/2)**2
    for (let j = i; j < i+3; j++) {
      const id = triangles[j]
      if (priority[id] === Infinity) order.push(id)
      priority[id] = Math.min(priority[id], dist)
    }
  }
  // A thin triangle can fall between depth samples. Always give the other
  // in-view front faces a fallback pass using their own physical vertices.
  if (deferred) {
    for (let i = 0; i < candidate.length; i++) {
      if (candidate[i] && priority[i] === Infinity) deferred.push(i)
    }
  }
  return Uint32Array.from(order.sort((a,b) => priority[a]-priority[b]))
}
