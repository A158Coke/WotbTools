const { assets } = require('./viewer-assets.cjs')
const id = { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$' }
const resourceId = { type: 'integer', minimum: 1, maximum: 2147483647 }
const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false })
const identity = object({
  dataset: assets.properties.datasetId,
  release: { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$' },
  manifestSha256: assets.properties.manifestSha256,
  contentDigest: assets.properties.contentDigest,
})
const properties = {
  fixture: { const: 'compare-v1' }, from: identity, to: identity,
  targets: { type: 'array', minItems: 1, maxItems: 100, items: { oneOf: [
    object({ id, kind: { const: 'summary' } }),
    object({ id, kind: { enum: ['tank', 'map'] }, resourceId }),
    object({ id, kind: { const: 'armor' }, resourceId, configKey: { type: 'string', pattern: '^[0-9]{1,9}/[0-9]{1,9}$' } }),
  ] } },
}
const required = ['from', 'to', 'targets']
function validate(task) {
  const keys = task.targets.map(t => t.kind + '-' + t.resourceId)
  if (task.from.dataset === task.to.dataset || task.targets[0].kind !== 'summary' ||
      new Set(keys).size !== keys.length || new Set(task.targets.map(t => t.id)).size !== keys.length ||
      (task.fixture && (task.from.dataset !== 'lab-a' || task.to.dataset !== 'lab-b'))) throw new Error('invalid-comparison')
}

const fields = {
  'compare.phase': ['comparisonEpoch', 'stage', 'logicalFrom', 'logicalTo', 'distinctInputs'],
  'compare.identity': ['comparisonEpoch', ...identity.required],
  'compare.summary': ['comparisonEpoch', 'releaseVerified', 'added', 'removed', 'stable', 'changed', 'mapChanged'],
  'compare.detail': ['comparisonEpoch', 'requestId', 'kind', 'resourceId', 'before', 'after', 'visible'],
  'compare.frame': ['comparisonEpoch', 'requestId', 'resourceId', 'dataset', 'turret', 'gun', 'split', 'triangles',
    'cameraX', 'cameraY', 'cameraZ', 'fingerprint', 'colors', 'probeMs', 'width', 'height', 'renderer'],
  'compare.released': ['comparisonEpoch', 'resourceId'],
  'compare.stopped': ['comparisonEpoch', 'pending'],
}

function problem(task, target, rows, latest) {
  const events = name => rows.filter(row => row.event === 'compare.' + name)
  const identities = events('identity')
  const epoch = identities[0]?.payload.comparisonEpoch
  const sequence = rows.filter(row => row.event.startsWith('compare.')).map(row => row.event.slice(8)).join()
  const expected = target.kind === 'summary' ? 'phase,phase,phase,identity,identity,summary'
    : target.kind === 'armor' ? 'identity,identity,frame,frame' : 'identity,identity,detail'
  if (sequence !== expected || rows.some(row => row.side && !['compare.identity', 'compare.frame'].includes(row.event))) {
    return 'comparison-sequence'
  }
  if (!Number.isSafeInteger(epoch) || epoch <= 0 || identities.length !== 2 ||
      rows.some(row => row.event.startsWith('compare.') && row.payload.comparisonEpoch !== epoch)) return 'comparison-epoch'
  for (const side of ['from', 'to']) {
    const observed = identities.find(row => row.side === side)?.payload
    if (!observed || identity.required.some(field => observed[field] !== task[side][field])) return 'comparison-identity'
  }
  if (latest && target.kind !== 'summary') {
    const base = latest.get(task.targets[0].id)
    if (base?.terminal !== 'ready' || base.rows.some(row => row.event === 'compare.stopped') ||
        base.rows.find(row => row.event === 'compare.summary')?.payload.comparisonEpoch !== epoch) return 'comparison-stale'
  }
  if (target.kind === 'summary') {
    const summary = events('summary')
    if (events('phase').map(row => row.payload.stage).join() !== 'runtime,inputs,compute' ||
        summary.length !== 1 || summary[0].payload.releaseVerified !== true) return 'comparison-unverified'
    const { logicalFrom, logicalTo, distinctInputs } = events('phase')[2].payload
    if (![logicalFrom, logicalTo, distinctInputs].every(n => Number.isSafeInteger(n) && n > 0) ||
        distinctInputs > logicalFrom + logicalTo) return 'comparison-inputs'
    if (task.fixture) {
      if (logicalFrom !== 3 || logicalTo !== 3 || distinctInputs !== 5) return 'comparison-inputs'
      const { added, removed, stable, changed, mapChanged } = summary[0].payload
      if (added !== 45 || removed !== 44 || stable !== 43 || changed !== 42 || mapChanged !== 9001) return 'comparison-difference'
    }
  } else if (target.kind === 'armor') {
    const frames = events('frame')
    if (frames.length !== 2 || new Set(frames.map(row => row.side)).size !== 2) return 'comparison-frames'
    for (const { payload: p, side } of frames) {
      if (!task[side] || p.dataset !== task[side].dataset || p.resourceId !== target.resourceId ||
          !Number.isSafeInteger(p.requestId) || p.requestId <= epoch ||
          p.turret + '/' + p.gun !== target.configKey || p.split !== 50 || !(p.triangles > 0) ||
          !/^[a-f0-9]{64}$/.test(p.fingerprint) || !(p.width > 0 && p.height > 0 && p.colors >= 2) ||
          ![p.cameraX, p.cameraY, p.cameraZ].every(Number.isFinite)) return 'comparison-frame'
    }
    if (['requestId', 'width', 'height', 'cameraX', 'cameraY', 'cameraZ'].some(k =>
      frames[0].payload[k] !== frames[1].payload[k])) return 'comparison-viewport'
  } else {
    const details = events('detail')
    const p = details[0]?.payload
    if (details.length !== 1 || !p || p.visible !== true || p.resourceId !== target.resourceId ||
        p.kind !== target.kind || !Number.isSafeInteger(p.requestId) || p.requestId <= epoch) return 'comparison-detail'
    if (task.fixture && (p.before !== 100 || p.after !== 120)) return 'comparison-field'
  }
}

function cleanup(task, target, rows) {
  const epoch = rows.find(r => r.event === 'compare.phase' || r.event === 'compare.identity')?.payload.comparisonEpoch
  const stops = rows.filter(r => r.event === 'compare.stopped')
  const releases = rows.filter(r => r.event === 'compare.released')
  if (stops.length && target.kind !== 'summary' || releases.length && target.kind !== 'armor') return 'comparison-owner'
  if (target.kind === 'summary' && epoch && (stops.length !== 1 || stops[0].side ||
      stops[0].payload.comparisonEpoch !== epoch || stops[0].payload.pending !== 0)) return 'comparison-worker-pending'
  if (target.kind === 'armor' && rows.some(r => r.event === 'compare.frame') &&
      (releases.length !== 1 || releases[0].side || releases[0].payload.comparisonEpoch !== epoch ||
      releases[0].payload.resourceId !== target.resourceId)) return 'comparison-viewport-pending'
}

module.exports = { properties, required, validate, fields, problem, cleanup }
