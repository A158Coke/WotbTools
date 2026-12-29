import { probeOcclusion } from './particle-occlusion.js'
import * as THREE from 'three'
import { hash } from '../../src/scene/playback/attachmentParticleBirths.ts'
import { isSoftParticleActive } from '../../src/scene/particleDepth.ts'
import { comparePixels } from './particle-submission.js'

// Independent fixed-step reference, bounded to the beginning of the effect.
// The production sampler instead computes the next eligible tick directly.
function reference(row) {
  const m = row.motion ?? row.follow
  const births = []
  let origin = 0, start = row.start, end = row.end, active, windowIndex = 0
  const until = Math.min(30, m.loop?.finish ?? row.end, row.duration)
  for (let frame = 1; frame / 60 <= until; frame++) {
    if (active && (frame - active.frame) / 60 >= active.life) active = null
    const local = (frame - origin) / 60
    if (local > end && m.loop) {
      origin = frame
      const seed = m.seed + windowIndex++ * 2
      start = m.loop.gap + (m.loop.gapSpread ?? 0) * hash(seed + .1)
      end = start + (row.end - row.start) + (m.loop.activeSpread ?? 0) * hash(seed + .2)
    } else if (local > start && !active && (!m.birthTick || frame === m.birthTick)) {
      const life = row.life + m.lifeSpread * hash(m.seed + births.length * 19)
      active = { frame, life }
      births.push(active)
    }
  }
  return births
}

function samplesFor(rows) {
  const times = new Map()
  for (const [mesh, row] of rows) {
    const births = reference(row)
    // Prewarmed groups can have several complete windows before the
    // viewer is even mounted. Pick the first two observable births.
    const warm = row.prewarm ?? 0
    for (const birth of births.filter(b => b.frame / 60 + b.life > warm).slice(0, 2)) {
      const at = birth.frame / 60
      const start = Math.max(warm, at)
      const end = Math.min(at + birth.life, row.duration, 30)
      if (end <= start) continue
      const t = (row.offset ?? 0) + (start - warm) + (end - start) / 3
      times.set(t, () => mesh.getWorldPosition(new THREE.Vector3()))
      if (row.motion?.erosion) {
        for (const fraction of [.05, .5, .9]) {
          const when = (row.offset ?? 0) + (start - warm) + (end - start) * fraction
          times.set(when, () => mesh.getWorldPosition(new THREE.Vector3()))
        }
      }
    }
  }
  return times
}

function check(mesh, row, births, label) {
  const { material } = mesh
  const { uTime, uMeshTimeline, uMotionBasis, uUvMotion, uNoiseOffset, uSpriteBirth, uLife,
    uFollowOffset, uNativeBasis, uSize } = material.uniforms
  const offset = row.offset ?? 0
  const local = uTime.value - offset + (row.prewarm ?? 0)
  const phase = row.playOnce ? local : local % row.duration
  if (phase < 0 || phase > 30 || uTime.value < offset) return false
  const birth = births.findLast(b => b.frame / 60 <= phase)
  const tick = Math.round(phase * 60)
  const alive = birth && (tick / 60 === phase
    ? (tick - birth.frame) / 60 < birth.life
    : phase - birth.frame / 60 < birth.life)
  const [age, life] = uMeshTimeline ? uMeshTimeline.value.toArray() : [uSpriteBirth.value.x, uLife.value]
  const pose = uMeshTimeline ? [uMotionBasis.value, uUvMotion.value, uNoiseOffset.value]
    : [uNativeBasis.value, uFollowOffset.value, uSize.value]
  const numbers = [age, life, ...pose.flatMap(v => v.toArray())]
  if (!numbers.every(Number.isFinite) || (age >= 0) !== !!alive
    || (alive && (Math.abs(age - (phase - birth.frame / 60)) > 1e-7 || life !== birth.life))) {
    throw new Error('粒子出生时刻与逐步参考不符 ' + label + ' ' + JSON.stringify({ phase, birth, age, life }))
  }
  if (alive && row.motion?.erosion) {
    const value = rateAt(row.motion.erosion, (phase - birth.frame / 60) / birth.life)
    const packed = Math.floor(Math.fround(255 * Math.fround(THREE.MathUtils.clamp(value, 0, 1))))
    const uniform = material.uniforms.uMeshErosion?.value
    if (!material.defines.MESH_EROSION || uniform?.x !== packed / 255 || uniform.y !== row.motion.erosionAcceleration) {
      throw new Error('网格粒子的侵蚀曲线与原始采样不符 ' + label)
    }
  }
  const finished = row.repeatCount && local >= row.duration * row.repeatCount
  if (material.uniforms.uSoftDepth && isSoftParticleActive(material) !== Boolean(alive && !finished)) {
    throw new Error('粒子深度与颜色时钟不符 ' + label)
  }
  return true
}

export function verifyTimedBirths(renderer, view, camera, label, rows) {
  if (!rows.length) return
  const times = samplesFor(rows)
  const layers = rows.map(([mesh]) => mesh)
  const layerChecks = rows.map(() => 0)
  const hooks = rows.map(([mesh, row], index) => {
    const original = mesh.onAfterRender
    const births = reference(row)
    mesh.onAfterRender = (_, scene) => {
      if (!scene.overrideMaterial && check(mesh, row, births, label)) layerChecks[index]++
    }
    return original
  })
  try {
    // A later state switch can hide all selected planes. Also check the
    // initial pass, including empty pre-birth and prewarmed intervals.
    view.host.show(0)
    view.host.renderScene(renderer, camera)
    const result = comparePixels(renderer, view, camera, label, layers, times)
    return { ...result, layers: layers.length, layerChecks, checks: layerChecks.reduce((a, b) => a + b, 0) }
  } finally {
    layers.forEach((mesh, i) => { mesh.onAfterRender = hooks[i] })
    view.host.show(0)
  }
}

export function verifyEffectCues(view, label, effects) {
  if (!effects.length) return
  const boundaries = new Set()
  for (const [, keys] of effects) {
    for (const [at] of keys) {
      boundaries.add(Math.max(0, at - .001))
      boundaries.add(at)
      boundaries.add(at + .001)
    }
  }
  const ordered = [...boundaries].sort((a, b) => a - b)
  let checks = 0
  for (const time of [...ordered, ...ordered.toReversed()]) {
    view.host.show(time)
    for (const [mesh, keys] of effects) {
      const last = keys.findLast(([at]) => at <= time)
      const expected = last?.[1] ? keys[0][0] + (time - last[0]) : -1
      const actual = mesh.material.uniforms.uTime.value
      if (!Number.isFinite(actual) || Math.abs(actual - expected) > 1e-7) {
        throw new Error('粒子重启时间不符 ' + JSON.stringify({ label, time, actual, expected }))
      }
      checks++
    }
  }
  view.host.show(0)
  return { label, layers: effects.length, checks }
}

// Independent Hermite polynomial and per-step accumulation, checked against
// actual instance attributes. A submitted quad alone cannot prove a birth.
export function rateAt({ keys, hold }, time) {
  const i = keys.findIndex(key => key[0] > time)
  if (i < 0) return keys.at(-1)[1]
  if (i === 0 || hold[i - 1]) return keys[Math.max(0, i - 1)][1]
  const [a, y, out, incoming] = keys[i - 1]
  const [b, z] = keys[i]
  const t = (time - a) / (b - a)
  return y + (z - y) * t * t * (3 - 2 * t)
    + (b - a) * t * (1 - t) * ((1 - t) * out - t * incoming)
}

export function verifyRateBirths(renderer, view, camera, label, rows) {
  return rows.map(([mesh, row]) => {
    const state = mesh.geometry.getAttribute('aState')
    const born = []
    let remainder = 0
    for (let tick = 1; tick / 60 <= row.birthWindow[1]; tick++) {
      const time = tick / 60
      const rate = rateAt(row.countSegments, time) + rateAt(row.countVariationSegments, time) * hash(tick - 1)
      const exact = row.orderedWorldForces && !row.countVariation && row.countSegments.keys.length === 1
      remainder += rate / 60
      const count = exact ? Math.floor(tick * rate / 60) - born.length : Math.trunc(remainder)
      remainder -= count
      for (let i = 0; i < count; i++) born.push(tick)
    }
    if (!born.length || state.count !== born.length || mesh.geometry.instanceCount !== born.length
        || born.some((tick, i) => state.getX(i) !== Math.fround(tick / 60))) {
      throw new Error('曲线发射时刻与实例不符 ' + label)
    }
    const times = new Map()
    for (const index of [0, born.length - 1]) {
      const t = row.offset + born[index] / 60 + state.getY(index) / 3
      times.set(t, () => mesh.getWorldPosition(new THREE.Vector3()))
    }
    const size = renderer.getSize(new THREE.Vector2())
    try {
      const read = (samples = times, opposite = false) =>
        comparePixels(renderer, view, camera, label, [mesh], samples, { opposite })
      const report = { births: born.length, ...read() }
      if (report.changed !== report.samples) {
        // A thin sprite can miss every sample at the normal probe resolution.
        // Keep that result, and retest the identical pose and LOD at 4x.
        renderer.setSize(4 * size.x, 4 * size.y, false)
        report.detail = read()
        Object.assign(report, probeOcclusion(view.scene, mesh, read, times, report.detail))
        if (row.orderedWorldForces && report.isolated.unchanged?.length) {
          // Fast particles can leave the close-up even without any occluder.
          // Keep both original measurements and compare the same instants
          // from farther away. Probe the first burst separately as well.
          report.wide = comparePixels(renderer, view, camera, label, [mesh], times, { distance: 32 })
          const early = row.offset + born[0] / 60 + Math.min(1 / 60, state.getY(0) / 3)
          report.early = read(new Map([[early, () => mesh.getWorldPosition(new THREE.Vector3())]]))
        }
      }
      return report
    } finally {
      renderer.setSize(size.x, size.y, false)
      view.host.show(0)
    }
  })
}
