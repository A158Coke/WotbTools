import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { buildReplaySceneryGlb, FIXTURE_TANK_DATA, FIXTURE_VISUAL_GLB, startFixtureAssetPack } from './fixture-asset-pack.mjs'

// Official onboarding replay revision 2 uses map 12 and these six vehicle types.
export async function startOnboardingReplayAssets() {
  // Mounted module locals decoded from common/assets/onboarding/replay-2.wotbreplay.
  const mounted = [
    [6225, 52, 29],
    [4481, 27, 26],
    [29985, 1050, 1066],
    [6929, 45, 1041],
    [19537, 1020, 1036],
    [20097, 112, 131],
  ]
  const terrain = Buffer.alloc(32 * 32 * 2)
  const ground = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#83946d' } }).webp().toBuffer()
  const json = value => ({ type: 'application/json', body: JSON.stringify(value) })
  const scenery = buildReplaySceneryGlb(await sharp(ground).png().toBuffer())
  const model = { type: 'model/gltf-binary', body: FIXTURE_VISUAL_GLB }
  return startFixtureAssetPack({
    tankCache: Object.fromEntries(mounted.map(([id]) => [id, { name: String(id) }])),
    extraRoutes: {
      '/index.json': json({ maps: { 12: { key: 'plant' } } }),
      '/map/plant/ground.webp': { type: 'image/webp', body: ground },
      '/map/plant/scenery.glb': { type: 'model/gltf-binary', body: scenery },
      '/map/plant/lighting.json': json({}),
      '/map/plant/ibl.webp': { type: 'image/webp', body: ground },
      '/map/plant/ground.layers.json': json({ height_blend: false, tiling: [1, 1],
        tile_scale: [1, 1, 1, 1], tile_colors: Array(4).fill([1, 1, 1]), flat_color: [1, 1, 1],
        lm_adjust: [1, 1, 1], tilemask_weight: 1, hb_scale: [1, 1, 1, 1],
        hb_offset: [0, 0, 0, 0], hb_softness: [1, 1, 1, 1] }),
      ...Object.fromEntries(['tile0', 'tile1', 'lm', 'cm', 'mask0', 'mask1'].map(key =>
        ['/map/plant/ground/' + key + '.webp', { type: 'image/webp', body: ground }])),
      '/map/plant/terrain.json': json({ size: 32, span: 1024, terrainLayout: 2, zmin: 0, zmax: 1,
        worldBounds: { min: [-512, -512, 0], max: [512, 512, 1] },
        terrainBinSha256: createHash('sha256').update(terrain).digest('hex') }),
      '/map/plant/terrain.u16.bin': { type: 'application/octet-stream', body: terrain },
      ...Object.fromEntries(mounted.flatMap(([id, turretLocal, gunLocal]) => [
        ['/glb/' + id + '/model.glb', model],
        ['/tank/' + id + '.json', json({
          ...FIXTURE_TANK_DATA,
          tank_id: id,
          model_url: '/glb/' + id + '/armor.glb',
          visual_model_url: '/glb/' + id + '/visual.glb',
          configs: [{ ...FIXTURE_TANK_DATA.configs[0], turret_local: turretLocal, gun_local: gunLocal }],
        })],
      ])),
    },
  })
}
