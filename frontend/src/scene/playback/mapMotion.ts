import * as THREE from 'three'
import { bindMotionClip, visibilityActions } from '../motionTimeline.js'
import type { ReplayAction } from './replayActions.js'
import { createDestructionTrack } from './mapDestruction.js'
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

interface MapMotion {
  sample(sceneSeconds: number, battleSeconds?: number): void
  dispose(): void
}
const motionByRoot = new WeakMap<THREE.Object3D, MapMotion>()
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

function validTrigger(row: MotionSchedule) {
  return (row.startEvent === undefined || row.startEvent === 'battleStart')
    && (row.destructibleId === undefined || (Number.isSafeInteger(row.destructibleId) && row.destructibleId > 0))
    && (row.showAfterDestruction === undefined || (row.showAfterDestruction === true && row.destructibleId !== undefined))
}

function motionSchedule(raw: unknown): raw is MotionSchedule {
  if (!raw || typeof raw !== 'object') return false
  const row = raw as MotionSchedule
  return typeof row.clip === 'string' && row.clip.length > 0
    && (row.root === undefined || (typeof row.root === 'string' && row.root.length > 0))
    && finite(row.delay) && row.delay >= 0 && finite(row.duration) && row.duration > 0
    && finite(row.playbackRate) && row.playbackRate > 0
    && validTrigger(row)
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
  return root ? motionByRoot.get(root)?.sample : undefined
}

export function releaseMapMotion(root: THREE.Object3D | null) {
  if (!root) return
  motionByRoot.get(root)?.dispose()
  motionByRoot.delete(root)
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

function visibilityBranches(scene: THREE.Object3D, visibilityRows: unknown) {
  const visibility = new Map<THREE.Object3D, VisibilitySchedule[]>()
  for (const row of Array.isArray(visibilityRows) ? visibilityRows : []) {
    if (!visibilitySchedule(row)) continue
    const node = scene.getObjectByName(row.node)
    if (node?.userData.mapVisibilityTarget !== true) continue
    const track = visibility.get(node) ?? []
    track.push(row)
    visibility.set(node, track)
  }
  const branches = new Map<THREE.Object3D, boolean>()
  const events: ReplayAction<THREE.Object3D, boolean>[] = []
  for (const [node, track] of visibility) {
    track.sort((a, b) => a.at - b.at)
    if (!visibilityTrack(track, node.userData.mapInitiallyHidden === true)) continue
    branches.set(node, track[0].before)
    for (const row of track) events.push({ at: row.at, key: node, value: row.after })
  }
  return { size: branches.size, apply: visibilityActions(branches, events) }
}

function destructionMount(schedule: MotionSchedule, target: THREE.Object3D, scene: THREE.Object3D) {
  // Rigid exports mark the single-joint mount. Skinned clips identify it through root.
  const parent = target.parent
  if (schedule.root || !schedule.showAfterDestruction || !parent || parent === scene) return target
  return parent.userData.mapInitiallyHidden === true && parent.children.length === 1 ? parent : target
}

function resolveMapClip(gltf: ParsedGltf, schedule: MotionSchedule) {
  const target = gltf.scene.getObjectByName(schedule.root ?? schedule.clip)
  const clips = gltf.animations?.filter(clip => clip.name === schedule.clip)
  if (!target || clips?.length !== 1) return null
  const [clip] = clips
  if (!finite(clip.duration) || clip.duration > schedule.duration + 1e-4) return null
  const joints = animatedJoints(target, clip)
  return joints && { target, clip, joints }
}

function bindMapClips(
  gltf: ParsedGltf, rows: unknown, mixer: THREE.AnimationMixer, destruction: ReturnType<typeof createDestructionTrack>,
) {
  const actions = new Map<string, {
    clip: THREE.AnimationClip; battle: boolean; sample: (seconds: number) => void
  }>()
  for (const schedule of Array.isArray(rows) ? rows : []) {
    if (!motionSchedule(schedule) || actions.has(schedule.clip)) continue
    const binding = resolveMapClip(gltf, schedule)
    if (!binding) continue
    const { target, clip, joints } = binding
    for (const joint of joints) joint.matrixAutoUpdate = true
    // Map extras encode unlimited playback as zero. In attachment cues zero means stop.
    const sample = bindMotionClip(mixer, clip, [{ at: schedule.delay, repeats: schedule.repeats || -1 }], schedule, target)
    if (schedule.destructibleId !== undefined) {
      const mount = destructionMount(schedule, target, gltf.scene)
      destruction.bind(schedule.destructibleId, mount, !!schedule.showAfterDestruction)
    }
    actions.set(schedule.clip, { clip, battle: schedule.startEvent === 'battleStart', sample })
  }
  return actions
}

export function installMapMotion(
  root: THREE.Object3D, gltf: ParsedGltf, destructionTimes: ReadonlyMap<string, number> = new Map(),
  particles: readonly THREE.ShaderMaterial[] = [],
): void {
  releaseMapMotion(root)
  const rows: unknown = gltf.scene.userData.mapMotions
  const visibilityRows: unknown = gltf.scene.userData.mapVisibility
  hideInitialMapMotionBranches(gltf.scene)
  const destruction = createDestructionTrack(destructionTimes, particles)
  if (!Array.isArray(rows) && !Array.isArray(visibilityRows) && !destruction.size) return
  const branches = visibilityBranches(gltf.scene, visibilityRows)
  const mixer = new THREE.AnimationMixer(gltf.scene)
  const actions = bindMapClips(gltf, rows, mixer, destruction)
  if (!actions.size && !branches.size && !destruction.size) return
  let released = false
  motionByRoot.set(root, {
    sample(sceneSeconds, battleSeconds = -1) {
      if (released) return
      branches.apply(battleSeconds)
      destruction.sample(sceneSeconds)
      // Hidden branches retain their local phase and keep their sockets current.
      for (const { battle, sample } of actions.values()) sample(battle ? battleSeconds : sceneSeconds)
      mixer.update(0)
    },
    dispose() {
      released = true
      mixer.stopAllAction()
      for (const { clip } of actions.values()) mixer.uncacheClip(clip)
      actions.clear()
    },
  })
}
