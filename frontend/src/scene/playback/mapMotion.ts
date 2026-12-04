import * as THREE from 'three'
import type { ParsedGltf } from '../sceneryAssembly.js'

interface MotionSchedule {
  clip: string
  delay: number
  duration: number
  playbackRate: number
  repeats: number
  rewindOnFinish: boolean
}

const motionByRoot = new WeakMap<THREE.Object3D, (seconds: number) => void>()
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

function motionSchedule(raw: unknown): raw is MotionSchedule {
  if (!raw || typeof raw !== 'object') return false
  const row = raw as MotionSchedule
  return typeof row.clip === 'string' && row.clip.length > 0
    && finite(row.delay) && row.delay >= 0 && finite(row.duration) && row.duration > 0
    && finite(row.playbackRate) && row.playbackRate > 0
    && Number.isSafeInteger(row.repeats) && row.repeats >= 0 && typeof row.rewindOnFinish === 'boolean'
}

export function mapMotionFor(root: THREE.Object3D | null) {
  return root ? motionByRoot.get(root) : undefined
}

export function installMapMotion(root: THREE.Object3D, gltf: ParsedGltf): void {
  const rows: unknown = gltf.scene.userData.mapMotions
  if (!Array.isArray(rows) || !gltf.animations?.length) return
  const mixer = new THREE.AnimationMixer(gltf.scene)
  const actions = new Map<string, { schedule: MotionSchedule; action: THREE.AnimationAction }>()
  for (const schedule of rows) {
    if (!motionSchedule(schedule) || actions.has(schedule.clip)) continue
    const node = gltf.scene.getObjectByName(schedule.clip)
    const clips = gltf.animations.filter(clip => clip.name === schedule.clip)
    if (node?.userData.mapMotionJoint !== true || clips.length !== 1) continue
    const clip = clips[0]
    if (!clip.tracks.length || clip.duration > schedule.duration + 1e-4
        || !clip.tracks.every(track => ['position', 'quaternion', 'scale'].some(
          channel => track.name === schedule.clip + '.' + channel,
        ))) continue
    node.matrixAutoUpdate = true
    const action = mixer.clipAction(clip).play()
    action.paused = true
    actions.set(schedule.clip, { schedule, action })
  }
  if (!actions.size) return
  motionByRoot.set(root, seconds => {
    for (const { schedule, action } of actions.values()) {
      const elapsed = (seconds - schedule.delay) * schedule.playbackRate
      action.setEffectiveWeight(elapsed < 0 ? 0 : 1)
      if (elapsed < 0) continue
      const finished = schedule.repeats > 0 && elapsed >= schedule.duration * schedule.repeats
      action.time = finished ? (schedule.rewindOnFinish ? 0 : schedule.duration)
        : elapsed % schedule.duration
    }
    mixer.update(0)
  })
}
