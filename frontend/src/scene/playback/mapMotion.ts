import * as THREE from 'three'
import type { ParsedGltf } from '../sceneryAssembly.js'

interface MotionSchedule {
  clip: string
  root?: string
  delay: number
  duration: number
  playbackRate: number
  repeats: number
  rewindOnFinish: boolean
  startEvent?: 'battleStart'
  destructibleId?: number
  showAfterDestruction?: true
}

interface VisibilitySchedule {
  node: string
  at: number
  before: boolean
  after: boolean
}

const motionByRoot = new WeakMap<THREE.Object3D, (sceneSeconds: number, battleSeconds?: number) => void>()
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

function motionSchedule(raw: unknown): raw is MotionSchedule {
  if (!raw || typeof raw !== 'object') return false
  const row = raw as MotionSchedule
  return typeof row.clip === 'string' && row.clip.length > 0
    && (row.root === undefined || (typeof row.root === 'string' && row.root.length > 0))
    && finite(row.delay) && row.delay >= 0 && finite(row.duration) && row.duration > 0
    && finite(row.playbackRate) && row.playbackRate > 0
    && (row.startEvent === undefined || row.startEvent === 'battleStart')
    && (row.destructibleId === undefined || (Number.isSafeInteger(row.destructibleId) && row.destructibleId > 0))
    && (row.showAfterDestruction === undefined || (row.showAfterDestruction === true && row.destructibleId !== undefined))
    && Number.isSafeInteger(row.repeats) && row.repeats >= 0 && typeof row.rewindOnFinish === 'boolean'
}

function visibilitySchedule(raw: unknown): raw is VisibilitySchedule {
  if (!raw || typeof raw !== 'object') return false
  const row = raw as VisibilitySchedule
  return typeof row.node === 'string' && row.node.length > 0 && finite(row.at) && row.at >= 0
    && typeof row.before === 'boolean' && typeof row.after === 'boolean'
}

/** Bake the same authored atlas transform as aLm, leaving the mesh in its moving hierarchy. */
export function bakeMapMotionLightmap(mesh: THREE.Mesh) {
  const transform: unknown = mesh.userData.lm
  const baseUv = mesh.geometry.getAttribute('uv1')
  if (!baseUv || !Array.isArray(transform) || transform.length !== 4 || !transform.every(finite)) return
  const [scaleU, scaleV, offsetU, offsetV] = transform
  const uv = new Float32Array(baseUv.count * 2)
  for (let index = 0; index < baseUv.count; index++) {
    uv[index * 2] = baseUv.getX(index) * scaleU + offsetU
    uv[index * 2 + 1] = baseUv.getY(index) * scaleV + offsetV
  }
  mesh.geometry = mesh.geometry.clone()
  mesh.geometry.setAttribute('uv1', new THREE.BufferAttribute(uv, 2))
}

export function mapMotionFor(root: THREE.Object3D | null) {
  return root ? motionByRoot.get(root) : undefined
}

const motionProperty = /^(.*)\.(position|quaternion|scale)$/

function animatedJoints(root: THREE.Object3D, clip: THREE.AnimationClip) {
  const joints = new Set<THREE.Object3D>()
  for (const track of clip.tracks) {
    const target = motionProperty.exec(track.name)
    const joint = target && root.getObjectByName(target[1])
    if (!joint || joint.userData.mapMotionJoint !== true) return null
    joints.add(joint)
  }
  return joints.size ? joints : null
}

function visibilityTrack(rows: VisibilitySchedule[], initiallyHidden: boolean): boolean {
  return rows[0].before === !initiallyHidden && rows.every((row, index) => index === 0
    || (rows[index - 1].at < row.at && rows[index - 1].after === row.before))
}

export function hideInitialMapMotionBranches(root: THREE.Object3D): void {
  root.traverse(node => {
    if (node.userData.mapInitiallyHidden === true) node.visible = false
  })
}

export function installMapMotion(
  root: THREE.Object3D, gltf: ParsedGltf, destructionTimes: ReadonlyMap<string, number> = new Map(),
): void {
  const rows: unknown = gltf.scene.userData.mapMotions
  const visibilityRows: unknown = gltf.scene.userData.mapVisibility
  hideInitialMapMotionBranches(gltf.scene)
  if (!Array.isArray(rows) && !Array.isArray(visibilityRows)) return
  const visibility = new Map<THREE.Object3D, VisibilitySchedule[]>()
  for (const row of Array.isArray(visibilityRows) ? visibilityRows : []) {
    if (!visibilitySchedule(row)) continue
    const node = gltf.scene.getObjectByName(row.node)
    if (node?.userData.mapVisibilityTarget !== true) continue
    const track = visibility.get(node) ?? []
    track.push(row)
    visibility.set(node, track)
  }
  for (const [node, track] of visibility) {
    track.sort((a, b) => a.at - b.at)
    if (!visibilityTrack(track, node.userData.mapInitiallyHidden === true)) visibility.delete(node)
  }
  const mixer = new THREE.AnimationMixer(gltf.scene)
  const actions = new Map<string, {
    schedule: MotionSchedule; action: THREE.AnimationAction; target: THREE.Object3D; destroyedAt?: number
  }>()
  for (const schedule of Array.isArray(rows) ? rows : []) {
    if (!motionSchedule(schedule) || actions.has(schedule.clip)) continue
    const target = gltf.scene.getObjectByName(schedule.root ?? schedule.clip)
    const clips = gltf.animations?.filter(clip => clip.name === schedule.clip) ?? []
    if (!target || clips.length !== 1) continue
    const clip = clips[0]
    if (clip.duration > schedule.duration + 1e-4) continue
    const joints = animatedJoints(target, clip)
    if (!joints) continue
    for (const joint of joints) joint.matrixAutoUpdate = true
    const action = mixer.clipAction(clip).play()
    action.paused = true
    const destroyedAt = schedule.destructibleId === undefined ? undefined : destructionTimes.get(String(schedule.destructibleId))
    actions.set(schedule.clip, { schedule, action, target, destroyedAt: finite(destroyedAt) ? destroyedAt : undefined })
  }
  if (!actions.size && !visibility.size) return
  motionByRoot.set(root, (sceneSeconds, battleSeconds = -1) => {
    for (const [node, track] of visibility) {
      node.visible = track[0].before
      for (const row of track) {
        if (battleSeconds < row.at) break
        node.visible = row.after
      }
    }
    for (const { schedule, action, target, destroyedAt } of actions.values()) {
      if (schedule.showAfterDestruction) target.visible = destroyedAt !== undefined && sceneSeconds >= destroyedAt
      else if (destroyedAt !== undefined) target.visible = sceneSeconds < destroyedAt
      const seconds = schedule.startEvent === 'battleStart' ? battleSeconds : sceneSeconds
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
