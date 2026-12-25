import { createPlaybackStore } from '../../src/scene/playbackStore.ts'
import { createPlaybackHost } from '../../src/scene/playbackScene.ts'
import { createPlaybackApi } from '../../src/scene/playback/publicApi.ts'
import { feedbackPrefs } from '../../src/composables/useFeedbackPrefs.ts'

const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
const container = document.querySelector('main')
feedbackPrefs.value.battleSound = false
const store = createPlaybackStore()
const host = createPlaybackHost({ container, store })
const api = createPlaybackApi(host)
host.animate()
host.applyGlbGate()

function check(ok, label) {
  if (!ok) throw new Error(label + ' @ ' + host.T)
}

function checkGL(stage) {
  const gl = host.renderer.getContext()
  const error = gl.getError()
  check(!gl.isContextLost() && error === gl.NO_ERROR, 'WebGL ' + error + ' ' + stage)
}

function state() {
  host.scene.updateMatrixWorld(true)
  const vehicles = host.vehicles.getVehicles().map(v => [
    v.def.eid, v.group.visible, host.hpAt(v, host.T),
    ...(v.group.visible ? [...v.group.matrixWorld.elements, ...v.turretG.matrixWorld.elements,
      ...v.gunPivot.matrixWorld.elements] : []),
  ])
  const joints = []
  host.mapWorld.mapScenery()?.traverse(node => {
    if (node.userData.mapMotionJoint) joints.push(...node.matrix.elements)
  })
  return { time: store.time, hud: [store.scoreFriend, store.scoreEnemy, store.hpFriend, store.hpEnemy], vehicles, joints }
}

function same(before, label) {
  const after = state()
  for (const key of Object.keys(before)) {
    const a = [before[key]].flat(2), b = [after[key]].flat(2)
    check(a.length === b.length, label + ' count ' + key)
    const i = a.findIndex((x, index) => x !== b[index] || (typeof x === 'number' && !Number.isFinite(x)))
    if (i >= 0) throw new Error(`${label} ${key}[${i}] ${a[i]} != ${b[i]} @ ${host.T}`)
  }
}

async function seek(t) {
  api.seekTime(t)
  check(host.T === t && store.time === t, 'Seek and HUD clock')
  // Multiple scrubs in one task coalesce before the next renderer frame.
  await frame()
  return state()
}

async function checkPlayback() {
  const { START, END, DATA } = host
  const times = new Set([START, END, (START + END) / 2])
  for (const t of [DATA.shots[0]?.t_fire, DATA.shots.at(-1)?.t_fire, DATA.kills[0]?.t,
    DATA.destructible_events?.find(row => row.clock > START)?.clock]) {
    if (t > START && t < END) for (const delta of [-.001, 0, .001]) times.add(Math.min(END, Math.max(START, t + delta)))
  }
  const ordered = [...times].sort((a, b) => a - b)
  const reference = []
  for (const time of ordered) reference.push(await seek(time))
  checkGL('forward seek')
  const jumps = []
  for (const snapshot of reference.toReversed()) {
    const start = performance.now()
    api.seekTime(snapshot.time)
    jumps.push(performance.now() - start)
    await frame()
    same(snapshot, 'Rewind')
  }
  for (let i = 0; i < 24; i++) api.seekFraction((i * 7 % 23) / 23)
  const middle = reference[Math.floor(reference.length / 2)]
  await seek(middle.time)
  same(middle, 'Latest drag')
  const initial = host.camera.position.clone()
  host.camera.position.x += 1
  api.invalidate()
  await frame()
  check(initial.distanceTo(host.camera.position) > 0, 'Paused camera')
  same(middle, 'Camera')
  checkGL('rewind and camera')

  const speeds = []
  for (const speed of [.5, 1, 2, 4]) {
    await seek(START + (END - START) / 3)
    api.setSpeed(speed)
    api.setPlaying(true)
    const t = host.T
    for (let step = 0; step < 4; step++) await frame()
    api.setPlaying(false)
    check(store.speed === speed && host.T > t, 'Speed')
    const played = state()
    await frame()
    same(played, 'Pause')
    await seek(START)
    await seek(played.time)
    same(played, 'Resume')
    speeds.push({ speed, advanced: played.time - t })
  }
  api.setSpeed(1)
  return { boundaries: ordered.length, joints: middle.joints.length / 16, speeds, jumps }
}

// Balanced quality starts with proxies. Exercise the actual optional model
// switch and wait for its background work without advancing replay time.
async function enableOptionalModels() {
  if (!store.glbAllowed) return
  const before = state()
  const vehicles = host.vehicles.getVehicles()
  check(!store.glbOn && vehicles.every(v => !v.glb), 'Expected initial proxy models')
  const start = performance.now()
  api.setGlb(true)
  check(store.glbOn, 'Detailed models not enabled')
  while (vehicles.some(v => !v.glb && !store.assetIssues.some(row => row.key === 'vehicle-' + v.def.tank_id))) {
    check(performance.now() - start < 45000, 'Detailed model loading timed out')
    await frame()
  }
  await frame()
  same(before, 'Model toggle')
  checkGL('model toggle')
  return performance.now() - start
}

export async function exercise(index) {
  if (index === -1) {
    api.reset()
    check(!store.hasData && !host.vehicles.getVehicles().length, 'Retained replay')
    const renderer = host.renderer
    const memory = { ...renderer.info.memory }
    api.destroy()
    check(!container.querySelector('canvas'), 'Retained canvas')
    return { reset: memory, destroy: { ...renderer.info.memory } }
  }
  if (store.glbAllowed) api.setGlb(false)
  const bytes = await (await fetch('/example/' + index)).arrayBuffer()
  const source = { kind: 'local', file: new File([bytes], 'example.wotbreplay') }
  const start = performance.now()
  await api.loadData(source)
  api.setPlaying(false)
  check(store.hasData && !store.err, 'Replay load ' + store.loadStage + ' ' + store.err)
  await frame()
  if (store.loadStage === 'first-frame') await frame()
  check(store.loadStage === 'ready' || store.loadStage === 'degraded', 'No committed first frame ' + store.loadStage)
  checkGL('after load')
  const loadingMs = performance.now() - start
  const optionalModelsMs = await enableOptionalModels()
  const result = await checkPlayback()
  const vehicles = host.vehicles.getVehicles()
  check(vehicles.length === host.DATA.vehicles.length, 'Missing vehicles')
  const gl = host.renderer.getContext()
  checkGL('after playback')
  const debug = gl.getExtension('WEBGL_debug_renderer_info')
  return { loadingMs, optionalModelsMs, ...result, vehicles: vehicles.length, models: vehicles.filter(v => v.glb).length,
    issues: store.assetIssues.map(row => ({ ...row })), degraded: store.assetDegraded,
    memory: { ...host.renderer.info.memory }, map: host.DATA.meta.map_id,
    renderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) }
}

export function pausedReplay() {
  const snapshot = state()
  const camera = host.camera.position.clone()
  const actors = new Map(host.vehicles.getVehicles().map(v => [v.def.eid, v]))
  const transforms = () => Array.from(actors.values(), v => v.glb?.matrixWorld.toArray())
  const glbs = JSON.stringify(transforms())
  return {
    actors,
    verify() {
      same(snapshot, 'Other view changed the replay')
      check(camera.equals(host.camera.position), 'Other view changed camera')
      check(glbs === JSON.stringify(transforms()), 'Other view changed vehicle model')
      checkGL('concurrent views')
    },
    async move() {
      await seek(host.START)
      await seek(host.END)
      await seek(snapshot.time)
      same(snapshot, 'Cross-view rewind')
    },
  }
}
