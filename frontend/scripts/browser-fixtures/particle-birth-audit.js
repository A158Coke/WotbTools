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
