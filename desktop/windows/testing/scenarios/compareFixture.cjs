// Fixed synthetic input packs. No path supplied by the renderer reaches the filesystem.
const { createHash } = require('node:crypto')
const sha = data => createHash('sha256').update(data).digest('hex')
const json = value => Buffer.from(JSON.stringify(value))

// Two coloured strips per half, a transparent border and a gap. The GLTF loader,
// assembly, scissor and readback all run as they do for remote model bytes.
function model() {
  const vertices = []
  for (const [a, b] of [[-1, -0.15], [0.15, 1]]) {
    vertices.push(a, 0, -0.6, a, 0, 0.6, b, 0, -0.6, b, 0, -0.6, a, 0, 0.6, b, 0, 0.6)
  }
  const data = Buffer.from(new Float32Array(vertices).buffer)
  const doc = json({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1, 2, 3] }],
    nodes: [
      ...[1, 2].map(i => ({ mesh: 0, name: 'hull_armor_' + i, scale: [1, 1, 0.5], translation: [0, 0, i - 1.5] })),
      { mesh: 0, name: 'turret_01_armor_3', scale: [0.3, 1, 0.1], translation: [0, 0, 0.05] },
      { mesh: 0, name: 'gun_01_armor_4', scale: [0.3, 1, 0.1], translation: [0, 0, -0.08] },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], buffers: [{ byteLength: data.length }],
    bufferViews: [{ buffer: 0, byteLength: data.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count: vertices.length / 3, type: 'VEC3',
      min: [-1, 0, -0.6], max: [1, 0, 0.6] }],
  })
  const padded = Buffer.concat([doc, Buffer.alloc((4 - doc.length % 4) % 4, 32)])
  const words = (...values) => Buffer.from(new Uint32Array(values).buffer)
  return Buffer.concat([words(0x46546c67, 2, 28 + padded.length + data.length, padded.length, 0x4e4f534a),
    padded, words(data.length, 0x004e4942), data])
}

const assets = new Map()
function pack(id, gameVersion, hp, thickness, unique) {
  const common = { name: 'Lab', tier: 1, type: 'lightTank', nation: 'usa' }
  const tank = { ...common, tank_id: 42, hp,
    configs: [{ turret_local: 1, gun_local: 2, label: 'Lab', turret_node: 1, gun_node: 1,
      turret_plates: { 3: 55 }, gun_plates: { 4: 30 } }],
    model_url: '/glb/42/collision.glb', model_origins: { track: [0, 0, 0], turret: [0, 0, 0] },
    armor_model: { hull: { plates: { 1: thickness, 2: thickness + 80 } } } }
  const files = []
  const base = '/v/' + id + '/'
  function add(path, bytes) {
    assets.set(base + path, bytes)
    files.push({ path, bytes: bytes.length, sha256: sha(bytes) })
  }
  add('data/tank_cache.json', json({ 42: { ...common, hp }, 43: { ...common, name: 'Stable' },
    [unique]: { ...common, name: 'Unique' + unique } }))
  add('glb/42/collision.glb', model())
  add('index.json', json({ maps: { 9001: { key: 'lab', display: 'Lab Square' } } }))
  add('map/lab/destructibles.json', json({ instances: [{ id: 1, collision: { health: hp } }] }))
  add('tank/42.json', json(tank))
  const generated = '2026-12-16T00:00:00+00:00'
  const data_version = { game_version: gameVersion, tank_count: 3 }
  const manifest = json({ version: 1, generated, data_version, files })
  const version = {
    schema: 1, label: id, release: id + '-1', generated, status: 'active', ...data_version,
    manifest_sha256: sha(manifest),
    content_digest: 'sha256:' + sha(json({ contract: { layout: 'asset-pack-v1', manifest_schema: 1 },
      data_version, files: files.map(({ path, sha256 }) => ({ path, sha256 })) })),
  }
  assets.set(base + 'manifest.json', manifest)
  assets.set(base + 'version.json', json({ dataset_id: id, ...version }))
  return { id, ...version }
}

const datasets = [pack('lab-a', '1.0.0', 100, 20, 44), pack('lab-b', '2.0.0', 120, 40, 45)]
assets.set('/versions.json', json({ schema: 1, default: 'lab-b', datasets }))
exports.compareFixture = path => assets.get(path) ?? null
