import * as THREE from 'three'
import type { ParsedGltf } from '../sceneryAssembly.js'

interface MotionSchedule {
  clip: string
  delay: number
  duration: number
  playbackRate: number
  repeats: number
  rewindOnFinish: boolean
  startEvent?: 'battleStart'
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
    && finite(row.delay) && row.delay >= 0 && finite(row.duration) && row.duration > 0
    && finite(row.playbackRate) && row.playbackRate > 0
    && (row.startEvent === undefined || row.startEvent === 'battleStart')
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

export function installMapMotion(root: THREE.Object3D, gltf: ParsedGltf): void {
  const rows: unknown = gltf.scene.userData.mapMotions
  const visibilityRows: unknown = gltf.scene.userData.mapVisibility
  gltf.scene.traverse(node => {
    if (node.userData.mapInitiallyHidden === true) node.visible = false
  })
  if (!Array.isArray(rows) && !Array.isArray(visibilityRows)) return
  const visibility = new Map<string, { node: THREE.Object3D; row: VisibilitySchedule }>()
  for (const row of Array.isArray(visibilityRows) ? visibilityRows : []) {
    if (!visibilitySchedule(row) || visibility.has(row.node)) continue
    const node = gltf.scene.getObjectByName(row.node)
    if (node?.userData.mapVisibilityTarget === true) visibility.set(row.node, { node, row })
  }
  const mixer = new THREE.AnimationMixer(gltf.scene)
  const actions = new Map<string, { schedule: MotionSchedule; action: THREE.AnimationAction }>()
  for (const schedule of Array.isArray(rows) ? rows : []) {
    if (!motionSchedule(schedule) || actions.has(schedule.clip)) continue
    const node = gltf.scene.getObjectByName(schedule.clip)
    const clips = gltf.animations?.filter(clip => clip.name === schedule.clip) ?? []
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
  if (!actions.size && !visibility.size) return
  motionByRoot.set(root, (sceneSeconds, battleSeconds = -1) => {
    for (const { node, row } of visibility.values()) {
      node.visible = battleSeconds >= row.at ? row.after : row.before
    }
    for (const { schedule, action } of actions.values()) {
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
