import { nextTick } from 'vue'
import { cancelVersionComparison } from '../../version-compare/compareClient.js'
import type { CompareIdentity } from '../../version-compare/protocol.js'
import type { Handle, Lab } from './lab.js'
import { observeComparison } from './compareObserver.js'
import { probe } from './canvas.js'

type Target = { id: string; kind: 'summary' | 'tank' | 'map' | 'armor'; resourceId?: number; configKey?: string }
type Task = { from: CompareIdentity; to: CompareIdentity; targets: Target[]; fixture?: 'compare-v1' }
type Pair = Pick<Task, 'from' | 'to'>
type Detail = {
  tankId?: number; mapId?: number
  changes?: { path: string; old: unknown; new: unknown }[]
  destructibles?: { healthChanges?: { old: unknown; new: unknown }[] }
}
const sides = ['from', 'to'] as const
const pause = () => new Promise(resolve => setTimeout(resolve, 50))

async function element<T extends HTMLElement>(selector: string, signal: AbortSignal) {
  for (let i = 0; i < 100; i++) {
    signal.throwIfAborted()
    const item = document.querySelector<T>(selector)
    if (item && item.getClientRects().length) return item
    await pause()
  }
  throw new Error('comparison-control')
}

function sectionOf(target: Target) {
  return '#vd-section-' + (target.kind === 'armor' ? 'armor' : target.kind + 's')
}
function cardOf(target: Target) {
  return sectionOf(target) + ' [data-tank-id="' + target.resourceId + '"]'
}

async function open(target: Target, signal: AbortSignal) {
  const section = sectionOf(target)
  if (!document.querySelector(section + '[open]')) (await element(section + ' > summary', signal)).click()
  if (target.kind === 'map') {
    (await element('.vd-map-row[data-map-id="' + target.resourceId + '"]', signal)).click()
    return
  }
  await pause()
  const search = document.querySelector<HTMLInputElement>(section + ' .vd-pages input')
  if (search) {
    search.value = String(target.resourceId)
    search.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
  }
  const card = cardOf(target)
  const toggle = await element(card + ' .vd-card-summary', signal)
  toggle.scrollIntoView({ block: 'center' })
  toggle.click()
  if (target.kind === 'armor') {
    (await element(card + ' .vd-armor-canvas', signal)).scrollIntoView({ block: 'center' })
  }
}

function close(target: Target) {
  const selector = target.kind === 'map' ? '.dialog:has(.vd-map) .dialog-close' : cardOf(target) + ' details[open] > summary'
  document.querySelector<HTMLElement>(selector)?.click()
}

export function install(lab: Lab<Task>) {
  const { task, signal } = lab
  const automatic = task.controlMode === 'automatic'
  const summaryTarget = task.targets[0]
  let target = summaryTarget
  let summary = lab.begin(target.id)
  let owner = summary
  let worker: Worker | undefined
  let epoch = 0
  let terminal = false
  let pair: Pair
  let viewport: { canvas: HTMLCanvasElement; owner: Handle; resourceId: number } | undefined
  const requests = new Map<string, number>()

  function failed(reason: string) {
    if (terminal || signal.aborted) return
    terminal = true
    owner.end('failed', reason)
    if (automatic) lab.fail(reason)
  }
  function identities() {
    for (const side of sides) {
      const { dataset, release, manifestSha256, contentDigest } = pair[side]
      owner.emit('compare.identity', { comparisonEpoch: epoch, dataset, release, manifestSha256, contentDigest }, side)
    }
  }

  function advance() {
    if (terminal || signal.aborted) return
    terminal = true
    owner.end('ready')
    if (automatic && target.kind !== 'summary') close(target)
    const next = task.targets[task.targets.indexOf(target) + 1]
    if (!next) {
      if (automatic) lab.finish()
      return
    }
    target = next
    owner = lab.begin(target.id)
    terminal = false
    identities()
    if (automatic) void open(target, signal).catch(() => failed('comparison-control'))
  }

  async function detail(kind: 'tank' | 'map', value: unknown) {
    const evidence = owner
    const data = value as Detail
    const resourceId = kind === 'tank' ? data.tankId : data.mapId
    if (target.kind !== kind || target.resourceId !== resourceId) return failed('comparison-resource')
    const change = kind === 'tank' ? data.changes?.find(c => c.path === 'hp') : data.destructibles?.healthChanges?.[0]
    const selector = kind === 'tank' ? cardOf(target) + ' .vd-card-content' : '.vd-map .vd-map-summary'
    await nextTick()
    const container = await element(selector, signal)
    if (evidence !== owner || terminal) return
    const visible = !task.fixture || Array.from((container.closest('.vd-map') ?? container).querySelectorAll('.vd-reading'))
      .some(row => row.getClientRects().length && row.querySelector('.vd-reading-before')?.textContent === String(change?.old)
        && row.querySelector('.vd-reading-current strong')?.textContent === String(change?.new))
    const requestId = requests.get(kind + resourceId)
    if (!visible || !requestId) return failed('comparison-ui')
    owner.emit('compare.detail', { comparisonEpoch: epoch, requestId, kind, resourceId, visible,
      before: typeof change?.old === 'number' ? change.old : null, after: typeof change?.new === 'number' ? change.new : null })
    advance()
  }

  observeComparison({
    request(active, id, request) {
      if (request.kind === 'summary') {
        if (epoch) {
          if (!terminal || target.kind !== 'summary') return lab.fail('comparison-pair-changed')
          summary = owner = lab.begin(target.id)
          terminal = false
        }
        requests.clear()
        worker = active
        epoch = id
      } else if (active === worker) requests.set(request.kind + request.resourceId, id)
    },
    stage(active, { stage, logicalFrom, logicalTo, distinctInputs }) {
      if (active === worker) summary.emit('compare.phase', { comparisonEpoch: epoch, stage,
        ...(stage === 'compute' && { logicalFrom, logicalTo, distinctInputs }) })
    },
    stopped(active, pending) {
      if (active !== worker) return
      summary.emit('compare.stopped', { comparisonEpoch: epoch, pending })
      worker = undefined
    },
    summary(data, verified) {
      if (signal.aborted || target !== summaryTarget || !worker) return
      pair = data.pair as Pair
      identities()
      if (!verified || sides.some(s => (['dataset', 'release', 'manifestSha256', 'contentDigest'] as const)
        .some(k => task[s][k] !== pair[s][k]))) return failed('comparison-identity')
      const statusOf = (id: number) => data.tanks?.find(row => row.id === id)?.status
      summary.emit('compare.summary', { comparisonEpoch: epoch, releaseVerified: verified, ...(task.fixture ? {
        added: statusOf(45) === 'added' ? 45 : null, removed: statusOf(44) === 'removed' ? 44 : null,
        stable: statusOf(43) === undefined ? 43 : null, changed: statusOf(42) === 'changed' ? 42 : null,
        mapChanged: data.maps?.find(row => row.mapId === 9001)?.mapId ?? null,
      } : {}) })
      advance()
    },
    detail(kind, value) { void detail(kind, value).catch(() => failed('comparison-detail')) },
    failed,
    frame(canvas, sources, choice, split, triangles, camera) {
      if (terminal || signal.aborted || target.kind !== 'armor' || viewport) return
      const bounds = canvas.getBoundingClientRect()
      if (!bounds.width || !bounds.height || bounds.top >= innerHeight || bounds.bottom <= 0) return
      if (choice.key !== target.configKey) {
        if (automatic) void element<HTMLSelectElement>(cardOf(target) + ' select', signal).then(select => {
          select.value = target.configKey!
          if (!select.value) return failed('comparison-config')
          select.dispatchEvent(new Event('change', { bubbles: true }))
        }).catch(() => failed('comparison-config'))
        return
      }
      const requestId = requests.get('tank' + target.resourceId)
      if (!requestId || split !== 50) return failed('comparison-viewport')
      const evidence = owner
      const position = { cameraX: camera.x, cameraY: camera.y, cameraZ: camera.z }
      viewport = { canvas, owner, resourceId: target.resourceId! }
      void Promise.all([probe(canvas, 0, 0.5), probe(canvas, 0.5, 1)]).then(frames => {
        if (viewport?.canvas !== canvas || owner !== evidence || terminal || signal.aborted) return
        for (const [index, side] of sides.entries()) {
          const { tank, collision } = sources[index]
          const dataset = /\/v\/([^/]+)\/glb\//.exec(collision)?.[1]
          if (dataset !== pair[side].dataset || Number(tank.tank_id) !== target.resourceId) return failed('comparison-model')
          owner.emit('compare.frame', { comparisonEpoch: epoch, requestId, resourceId: Number(tank.tank_id), dataset,
            turret: choice.configs[index].turret_local, gun: choice.configs[index].gun_local, ...position,
            split, triangles: triangles[index], ...frames[index] }, side)
        }
        advance()
      }).catch(() => failed('comparison-frame'))
    },
    released(canvas) {
      if (viewport?.canvas !== canvas) return
      viewport.owner.emit('compare.released', { comparisonEpoch: epoch, resourceId: viewport.resourceId })
      viewport = undefined
    },
  })
  return async () => {
    if (!terminal) owner.end('cancelled')
    if (target.kind !== 'summary') close(target)
    cancelVersionComparison()
    for (let i = 0; viewport && i < 100; i++) await pause()
    observeComparison()
    if (viewport || worker) throw new Error('comparison-dispose')
  }
}
