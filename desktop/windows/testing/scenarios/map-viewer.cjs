const { assets } = require('./viewer-assets.cjs')
const digest = { type: 'string', pattern: '^[a-f0-9]{64}$' }
const number = { type: 'integer', minimum: 1, maximum: 2147483647 }
const key = { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$' }
const properties = {
  assets,
  camera: { const: 'top', default: 'top' },
  targets: {
    type: 'array', minItems: 1, maxItems: 100, items: {
      type: 'object', additionalProperties: false, required: ['id', 'mapKey', 'mapId', 'requiredLayers'],
      properties: {
        id: key, mapKey: key, mapId: number, variantId: number, terrainSha256: digest,
        requiredLayers: {
          type: 'array', uniqueItems: true, minItems: 1, maxItems: 3,
          items: { enum: ['terrain', 'scenery', 'groundLayers'] }, contains: { const: 'terrain' },
        },
      },
    },
  },
}

function validate({ targets, quality }) {
  const unique = new Set()
  for (const target of targets) {
    const pair = target.mapKey + ':' + (target.variantId ?? target.mapId)
    if (unique.has(pair)) throw new Error('ambiguous-map')
    unique.add(pair)
    if (target.requiredLayers.includes('groundLayers') && !['high', 'ultra'].includes(quality)) {
      throw new Error('ground-layers-disabled')
    }
  }
}

const fields = {
  'map.assets': Object.keys(properties.assets.properties),
  'map.catalog': ['mapId', 'mapKey', 'variantId', 'mode'],
  'map.terrain': ['sceneEpoch', 'mapKey', 'mapId', 'terrainSha256', 'size', 'samples', 'declaredMeshes'],
  'map.scenery': ['sceneEpoch', 'meshes', 'groundLayers', 'mounted'],
  'map.degraded': ['variantIncomplete', 'issues', 'degraded'],
  'map.frame': ['sceneEpoch', 'mapKey', 'variantId', 'camera', 'quality', 'effectiveQuality', 'terrainVertices',
    'triangles', 'textures', 'geometries', 'visibility'],
  'map.visual': ['sceneEpoch', 'fingerprint', 'colors', 'probeMs', 'width', 'height', 'renderer'],
  'map.window': ['sceneEpoch', 'elapsedMs', 'active', 'waiting', 'draining', 'paused', 'visibility'],
  'map.released': ['active', 'waiting', 'draining', 'aborted'],
  'map.settled': ['active', 'waiting', 'draining', 'aborted', 'disposed'],
}

const empty = p => p && p.active === 0 && p.waiting === 0 && p.draining === 0
const positive = n => Number.isSafeInteger(n) && n > 0

function problem(task, target, rows) {
  const proof = new Map()
  for (const row of rows) {
    if (!Object.hasOwn(fields, row.event)) continue
    if (row.side || proof.has(row.event)) return 'map-event-conflict'
    proof.set(row.event, row)
  }
  const get = event => proof.get('map.' + event)?.payload
  const assets = get('assets'), catalog = get('catalog')
  if (!assets || fields['map.assets'].some(k => assets[k] !== task.assets[k])) return 'map-dataset'
  if (catalog?.mapId !== target.mapId || catalog.mapKey !== target.mapKey || catalog.mode !== '3d' ||
      catalog.variantId !== (target.variantId ?? target.mapId)) return 'map-catalog'
  const terrain = get('terrain'), scenery = get('scenery'), frame = get('frame')
  const picture = get('visual'), window = get('window')
  const stages = ['terrain', 'scenery', 'frame', 'visual', 'window'].map(name => proof.get('map.' + name))
  if (!positive(terrain?.sceneEpoch) || stages.some((r, i) => r?.payload.sceneEpoch !== terrain.sceneEpoch ||
      (i && r.producerMonoMs < stages[i - 1].producerMonoMs))) return 'map-stages'
  if (terrain.mapId !== target.mapId || terrain.mapKey !== target.mapKey || !positive(terrain.size) ||
      terrain.samples !== terrain.size ** 2 || !positive(frame.terrainVertices) ||
      (target.terrainSha256 && target.terrainSha256 !== terrain.terrainSha256)) return 'map-terrain'
  // All current product presets enable scenery. Only an explicitly empty dataset can omit its meshes.
  if (!scenery.mounted || !(positive(scenery.meshes) || (scenery.meshes === 0 && terrain.declaredMeshes === 0)) ||
      (target.requiredLayers.includes('groundLayers') && scenery.groundLayers !== 'ready') ||
      (['low', 'mid'].includes(task.quality) && scenery.groundLayers !== 'skipped')) return 'map-scenery'
  if (frame.mapKey !== catalog.mapKey || frame.variantId !== catalog.variantId || frame.camera !== task.camera ||
      frame.quality !== task.quality || frame.effectiveQuality !== task.quality || !positive(frame.triangles) ||
      !positive(picture.width) || !positive(picture.height) || !(picture.colors >= 2) ||
      !/^[a-f0-9]{64}$/.test(picture.fingerprint)) return 'map-frame'
  if (!empty(window) || window.paused !== false || !(window.elapsedMs >= task.staticMs) ||
      stages[4].producerMonoMs - stages[3].producerMonoMs < task.staticMs) return 'map-window'
}

function cleanup(_task, _target, rows) {
  const releases = rows.filter(r => r.event === 'map.released')
  const settlements = rows.filter(r => r.event === 'map.settled')
  const last = settlements[0]?.payload
  if (releases.length !== 1 || settlements.length !== 1 || !empty(last) || !last.aborted || !last.disposed ||
      settlements[0].producerMonoMs < releases[0].producerMonoMs) return 'map-unsettled'
}

module.exports = { properties, required: ['assets', 'targets'], validate, fields, problem, cleanup }
