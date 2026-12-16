const { assets } = require('./viewer-assets.cjs')
const positive = { type: 'integer', minimum: 1, maximum: 2147483647 }
const properties = {
  assets,
  camera: { const: 'default', default: 'default' },
  targets: {
    type: 'array', minItems: 1, maxItems: 100, items: {
      type: 'object', additionalProperties: false,
      required: ['id', 'tankId', 'config', 'turretNode', 'gunNode'],
      properties: {
        id: { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$' },
        tankId: positive, config: { type: 'integer', minimum: 0, maximum: 999 },
        turretNode: positive, gunNode: positive,
        mode: { const: 'model', default: 'model' },
        upgrade: { const: 'top', default: 'top' },
      },
    },
  },
}

function validate({ targets }) {
  if (targets.some((t, i) => t.tankId === targets[i - 1]?.tankId && t.config === targets[i - 1].config)) {
    throw new Error('unchanged-armor-target')
  }
}

const fields = {
  'armor.assets': Object.keys(assets.properties),
  'armor.degraded': ['reason'],
  'armor.data': ['tankId', 'tier', 'targetLoadGen'],
  'armor.model': ['tankId', 'loadGen', 'kind', 'vertices', 'reused'],
  'armor.config': ['tankId', 'loadGen', 'revision', 'config', 'turretNode', 'gunNode', 'mode', 'upgrade'],
  'armor.submitted': ['loadGen', 'revision', 'visibleMeshes', 'geometries', 'textures', 'cameraX', 'cameraY', 'cameraZ'],
  'armor.frame': ['loadGen', 'revision', 'fingerprint', 'colors', 'probeMs', 'width', 'height', 'renderer'],
  'armor.window': ['loadGen', 'revision', 'elapsedMs', 'pending', 'visibility'],
  'armor.released': ['pending', 'aborted', 'scope'],
  'armor.settled': ['pending', 'disposed', 'scope'],
}

const valid = value => Number.isSafeInteger(value) && value > 0
function problem(task, target, rows) {
  const evidence = new Map()
  for (const row of rows) {
    if (!Object.hasOwn(fields, row.event)) continue
    const key = row.event === 'armor.model' ? row.payload.kind : row.event.slice(6)
    if (row.side || evidence.has(key) || (row.event === 'armor.model' && !['collision', 'visual'].includes(key))) {
      return 'armor-event-conflict'
    }
    evidence.set(key, row)
  }
  const get = key => evidence.get(key)?.payload
  const assets = get('assets'), data = get('data'), config = get('config')
  if (!assets || fields['armor.assets'].some(key => assets[key] !== task.assets[key])) return 'armor-dataset'
  if (data?.tankId !== target.tankId || !valid(data.targetLoadGen) || !valid(data.tier) || data.tier > 10 ||
      !valid(config?.loadGen) || !valid(config.revision) ||
      ['tankId', 'config', 'turretNode', 'gunNode', 'mode', 'upgrade'].some(key => config[key] !== target[key])) {
    return 'armor-identity'
  }
  for (const key of ['collision', 'visual']) {
    const model = get(key)
    if (model?.tankId !== target.tankId || model.loadGen !== config.loadGen || !valid(model.vertices) ||
        evidence.get(key).producerMonoMs > evidence.get('config').producerMonoMs) return 'armor-model'
  }
  const stages = ['config', 'submitted', 'frame', 'window'].map(key => evidence.get(key))
  if (stages.some((r, i) => r?.payload.loadGen !== config.loadGen || r.payload.revision !== config.revision ||
      (i && r.producerMonoMs < stages[i - 1].producerMonoMs))) return 'armor-revision'
  const frame = get('frame'), window = get('window')
  if (!valid(get('submitted').visibleMeshes) || !valid(frame.width) || !valid(frame.height) ||
      !(frame.colors > 1) || !/^[a-f0-9]{64}$/.test(frame.fingerprint)) return 'armor-visual'
  if (window.pending !== 0 || !(window.elapsedMs >= task.staticMs) ||
      stages[3].producerMonoMs - stages[2].producerMonoMs < task.staticMs) return 'armor-window'
}

function cleanup(task, target, rows) {
  const releases = rows.filter(row => row.event === 'armor.released')
  const settled = rows.filter(row => row.event === 'armor.settled')
  const release = releases[0]?.payload, last = settled[0]?.payload
  if (releases.length !== 1 || settled.length !== 1 || release.scope !== last.scope ||
      !['viewer', 'tank', 'config'].includes(last.scope) || last.pending !== 0 || last.disposed !== true ||
      (release.scope !== 'config' && !release.aborted) ||
      (target.id === task.targets.at(-1).id && last.scope !== 'viewer') ||
      settled[0].producerMonoMs < releases[0].producerMonoMs) return 'armor-unsettled'
}

module.exports = { properties, required: ['assets', 'targets'], validate, fields, problem, cleanup }
