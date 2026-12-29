import * as THREE from 'three'
import { sampleHeightBlend } from './shader-check-height-blend.js'
import { sampleParticleDepth, verifyClearedBurst, verifyPulseSteps } from './shader-check-particle-depth.js'
import { verifyMeshErosion } from './shader-check-mesh-erosion.js'
import { verifyGarageFog } from './shader-check-garage-fog.js'
import { verifyRateFlow } from './shader-check-rate-flow.js'
import { verifyWorldForces } from './shader-check-world-forces.js'
import {
  makeLightmappedMaterial, makeBlendLayerMaterial, makeSkyMaterial,
  makeBillboardMaterial, makeBlendByAngleMaterial, makeSpeedtreeStaticMaterial, makeWaterMaterial,
  makeDecalMaterial, patchTankMaterial,
} from '../src/scene/sceneryMaterials.js'
import { makeGrassMaterial } from '../src/scene/playback/mapGrass.js'
import { applyTankDestroyedVisual, prepareTankDestroyedVisual } from '../src/scene/tankDestroyedVisual.js'
import { FX_BUDGETS, createBattleFx } from '../src/scene/battleFx.js'
import { groundShaderMaterial } from '../src/scene/groundPass.js'
import { makeSpriteMaterial } from '../src/scene/playback/ambientSprites.js'
import { makeMeshParticleMaterial } from '../src/scene/tankViewer/attachmentMeshParticles.js'
import { makeParticleMaterial } from '../src/scene/playback/ambientParticleShaders.js'
import { buildAmbientParticles, buildParticleGeometry } from '../src/scene/playback/ambientParticles.js'
import { createDynamicMapFog } from '../src/scene/playback/dynamicMapFog.js'
import { createArmorShaderContext, standardDepthMaterial } from '../src/scene/viewer/armorShaders.js'
import { ANIMATION_DEFAULTS, buildPaint } from '../src/scene/tankViewer/projectedPaint.js'

window.__step = 'module-start'
const log = []
const origErr = console.error.bind(console)
console.error = (...a) => { log.push(a.map((x) => (x && x.stack) ? x.stack : String(x)).join(' ').slice(0, 6000)); origErr(...a) }

const tex = () => { const t = new THREE.DataTexture(new Uint8Array([255, 200, 150, 255]), 1, 1); t.needsUpdate = true; return t }
function geo({ uv1 = true, corner = false, color = false } = {}) {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 0, 1, 0], 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0.5, 1], 2))
  if (uv1) g.setAttribute('uv1', new THREE.Float32BufferAttribute([0.1, 0.1, 0.9, 0.1, 0.5, 0.9], 2))
  const white4 = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]
  if (corner) { g.setAttribute('_corner', new THREE.Float32BufferAttribute([0, 0, 0, 1, 1, 0, 0, 1, 1, 1, 0, 1], 4)); g.setAttribute('color', new THREE.Float32BufferAttribute(white4, 4)) }
  if (color) g.setAttribute('color', new THREE.Float32BufferAttribute(white4, 4))
  return g
}
const fakeMat = (over = {}) => Object.assign(new THREE.MeshStandardMaterial({ map: tex(), name: 'fake' }), over)

const GRASS_PARAMS = { windAmplitude: [0.3], windSpring: [8], baseColorMultiplier: 2.0 }
function grassGeometry() {
  const g = geo({ uv1: false })
  g.setAttribute('aVegColor', new THREE.InstancedBufferAttribute(
    new Float32Array([1, 1, 1, 1, 1, 1]), 3))
  return g
}
function grassMesh() {
  const mesh = new THREE.InstancedMesh(grassGeometry(), makeGrassMaterial(T, GRASS_PARAMS, 1), 2)
  mesh.setMatrixAt(0, new THREE.Matrix4())
  mesh.setMatrixAt(1, new THREE.Matrix4().makeTranslation(3, 0, 0))
  mesh.instanceMatrix.needsUpdate = true
  return mesh
}

const T = tex()
const envObj = {
  maskTex: T, cubeTex: T,
  props: { reflectionSpecParamGloss: 0.6, reflectionMetalFresnelReflectance: [0.4, 0.4, 0.4], reflectionBrightenEnvMap: 2.0 },
}
const groundMat = groundShaderMaterial(
  { flatcolor: false, separate_lm: false, scaled_tiles: false, height_blend: false,
    tiling: [1, 1], tile_scale: [1, 1, 1, 1],
    tile_colors: [[1, 1, 1], [1, 1, 1], [1, 1, 1], [1, 1, 1]],
    flat_color: [1, 1, 1], lm_adjust: [0, 1, 1], tilemask_weight: 1,
    hb_scale: [1, 1, 1, 1], hb_offset: [0, 0, 0, 0], hb_softness: [1, 1, 1, 1] },
  { cm: T, lm: T, tile0: T, tile1: T, mask0: T, mask1: T, hmap0: T, hmap1: T },
  600, 0, 0,
)

function destroyedTankMaterial(material) {
  const root = new THREE.Group()
  const mesh = new THREE.Mesh(geo(), material)
  root.add(mesh)
  applyTankDestroyedVisual(prepareTankDestroyedVisual(root), 1)
  return mesh.material
}

async function verifyStretchedMuzzleFlash(renderer, burst, texture) {
  const fixture = new THREE.Group()
  fixture.userData.ambientParticles = [{
    ...burst, orientation: 6, fresnel: [0, 1], blend: 'additive',
    frames: [[0, 0, 1, 1, 0, 0, 1, 1]], shape: 'point', position: [0, 0, 0],
    stopAt: undefined, offset: 2.19, stretchVelocity: [1, 2], lod: undefined,
    birthWindow: [0, 0.04], count: 35, life: 0.15, lifeVariation: 0,
    speed: 0.15, speedVariation: 0, range: 0,
    size: [1.2, 1.2], sizeVariation: [0, 0], alpha: 0.45, alphaOverLife: [[0, 1]],
    sizeOverLife: [[0, 1]], rotation: 0, rotationVariation: 0, spin: 0,
    emissionBasis: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2).toArray(),
  }]
  const particles = await buildAmbientParticles({ scene: fixture, parser: { getDependency: async () => texture } })
  if (particles.group.children.length !== 2) throw new Error('Expected both native orientation entries')
  for (const material of particles.materials) material.uniforms.uTime.value = 2.24
  const targetSize = 16
  const target = new THREE.WebGLRenderTarget(targetSize, targetSize)
  const previous = renderer.getRenderTarget()
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10)
  camera.position.z = 4
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0)
  scene.add(particles.group)
  function draw(a, b) {
    particles.group.children[0].visible = a
    particles.group.children[1].visible = b
    renderer.render(scene, camera)
    const pixels = new Uint8Array(targetSize * targetSize * 4)
    renderer.readRenderTargetPixels(target, 0, 0, targetSize, targetSize, pixels)
    return pixels
  }
  try {
    renderer.setRenderTarget(target)
    const first = draw(true, false)
    const second = draw(false, true)
    const both = draw(true, true)
    if (!first.some((channel, i) => i % 4 !== 3 && channel > 0 && channel < 127)) {
      throw new Error('The Fresnel fixture must draw an unsaturated flash')
    }
    for (let i = 0; i < first.length; i++) {
      if (i % 4 === 3) continue
      if (first[i] !== second[i] || Math.abs(both[i] - Math.min(255, first[i] + second[i])) > 1) {
        throw new Error('Each orientation must draw the same stretched quad and add its own contribution')
      }
    }
  } finally {
    renderer.setRenderTarget(previous)
    target.dispose()
  }
}

function verifyLoopingGlow(renderer, burst, texture) {
  const p = { ...burst, duration: .2, offset: 0, mapSingleCycle: undefined,
    stopAt: undefined, stretchVelocity: undefined, shape: 'point', lod: undefined,
    frames: [[0, 0, 1, 1, 0, 0, 1, 1]], birthWindow: [0, 2 / 60],
    layerLoop: { finish: 10 / 60, gap: 2 / 60, gapVariation: 0, activeVariation: 0 },
    count: 60, countVariation: 0, life: .04, lifeVariation: 0,
    speed: 0, speedVariation: 0, size: [1, 1], sizeVariation: [0, 0],
    alphaOverLife: [[0, 1]], sizeOverLife: [[0, 1]], alpha: .5,
  }
  const { geometry } = buildParticleGeometry(p)
  const material = makeParticleMaterial(p, texture, p.duration)
  const mesh = new THREE.Mesh(geometry, material)
  mesh.frustumCulled = false
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10)
  camera.position.z = 4
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0)
  scene.add(mesh)
  const target = new THREE.WebGLRenderTarget(8, 8)
  const previous = renderer.getRenderTarget()
  const pixel = new Uint8Array(4)
  function draw(time) {
    material.uniforms.uTime.value = time
    renderer.render(scene, camera)
    renderer.readRenderTargetPixels(target, 4, 4, 1, 1, pixel)
    return pixel[0]
  }
  try {
    renderer.setRenderTarget(target)
    const first = draw(.024)
    if (first === 0 || draw(.08) !== 0 || draw(.105) === 0 || draw(.18) !== 0 ||
        draw(13 / 60 + .024) !== first || draw(.024) !== first) {
      throw new Error('A native layer loop must preserve both emission windows and restart the same effect cycle')
    }
  } finally {
    renderer.setRenderTarget(previous)
    target.dispose()
  }
}

const cases = [
  ['lightmapped', () => makeLightmappedMaterial(fakeMat(), T), geo()],
  ['lightmapped(scroll)', () => makeLightmappedMaterial(fakeMat({ userData: { tex0ShiftPerSecond: [0.03, -0.1] } }), T), geo()],
  ['lightmapped+detail(B1)', () => makeLightmappedMaterial(fakeMat(), T, null, { tex: T, scale: [3.6, 2.4] }), geo()],
  ['lightmapped+env', () => makeLightmappedMaterial(fakeMat(), T, envObj), geo()],
  ['lightmapped+alphaTest', () => makeLightmappedMaterial(fakeMat({ alphaTest: 0.33 }), T), geo()],
  ['lightmapped+alphaBlend', () => makeLightmappedMaterial(fakeMat({ opacity: 0.5, userData: { alphaBlend: true } }), T), geo()],
  ['blend-layer', () => makeBlendLayerMaterial(fakeMat({ userData: { blendLayer: true, tex0ShiftPerSecond: [0.02, 0] } }), T), geo()],
  ['surface-flow(masked)', () => makeBlendLayerMaterial(fakeMat({ transparent: true }), T, { texture: T, speed: 0.2, offset: 0.5 }), geo()],
  ['surface-flow(opaque)', () => makeBlendLayerMaterial(fakeMat(), null, { texture: T, speed: -0.2, offset: 0.5 }), geo({ uv1: false })],
  ['water', () => makeWaterMaterial(fakeMat(), { normalTex: T, cubeTex: T, props: {
    normal0Scale: 7.7, normal1Scale: 7.0, normal0ShiftPerSecond: [0, 0.015],
    normal1ShiftPerSecond: [-0.01, 0.01], fresnelBias: 0.72, fresnelPow: 0.71,
    reflectionTintColor: [0.7, 0.7, 0.72],
  } }), geo({ uv1: false })],
  ['water(ULTRA WRO)', () => {
    const material = makeWaterMaterial(fakeMat(), {
      normalTex: T, cubeTex: T,
      props: { refractionDistortion: 0.04, refractionTintColor: [0.6, 0.8, 0.9] },
      wro: { texCoordTransform0: [1, 0, 0, 1], inputTangent: [1, 0, 0] },
    })
    material.transparent = false
    material.uniforms.uUseRefraction.value = 1
    material.uniforms.uRefractionTex.value = T
    material.uniforms.uRefractionDepth.value = T
    return material
  }, geo({ uv1: false })],
  ['grass(pixel-alpha)', () => makeGrassMaterial(T, GRASS_PARAMS, 1), grassGeometry()],
  ['tank-pbr(ambient-isolated)', () => patchTankMaterial(fakeMat()), geo({ uv1: false })],
  ['tank-pbr(destroyed-charcoal)', () => destroyedTankMaterial(fakeMat()), geo({ uv1: false })],
  ['tank-proxy(destroyed-charcoal)', () => destroyedTankMaterial(new THREE.MeshLambertMaterial()), geo({ uv1: false })],
  ['tank-camo(pbr:rm+normal)', () => buildPaint(fakeMat(), T, T, 'R', [0.62, 0.64], 1, null, true,
    { value: 0 }, { normal: T, normalBlend: 1, rm: T }), geo({ uv1: false })],
  ['tank-camo(pbr-pulse:rm+normal)', () => buildPaint(fakeMat(), T, T, 'R', [0.62, 0.64], 1,
    { params: { ...ANIMATION_DEFAULTS, isAnimated: true }, phase: [0, 1, 0, -1.855] }, true,
    { value: 0 }, { normal: T, normalBlend: 0.7, rm: T }), geo({ uv1: false })],
  ['blend-by-angle', () => makeBlendByAngleMaterial(fakeMat(), { bounds: [0, 1], power: 1, inversion: 0 }), geo({ uv1: false })],
  ['sky', () => makeSkyMaterial(fakeMat()), geo({ uv1: false })],
  ['sky(flowmap)', () => makeSkyMaterial(fakeMat(), { texture: T, speed: 0.05, offset: 0.2 }), geo({ uv1: false })],
  ['billboard', () => makeBillboardMaterial(fakeMat({ color: new THREE.Color(1.77, 1.77, 1.77) })), geo({ corner: true })],
  ['ST|static', () => makeSpeedtreeStaticMaterial(fakeMat({ name: 'ST|x' }), true), geo({ color: true })],
  ['ST|static+alphaBlend', () => makeSpeedtreeStaticMaterial(fakeMat({ name: 'ST|x', opacity: 0.5, userData: { alphaBlend: true } }), true), geo({ color: true })],
  ['decal(贴花, UV1×colormap)', () => makeDecalMaterial(fakeMat(), T, T, { separateLm: true, lmAdjust: [0.1, 1.1, 0.9], globalTint: true }), geo()],
  ['decal+alphaBlend', () => makeDecalMaterial(fakeMat({ opacity: 0.5, userData: { alphaBlend: true } }), T, null, {}), geo()],
  ['decal+alphaTest', () => makeDecalMaterial(fakeMat({ alphaTest: 0.33 }), T, null, {}), geo()],
  ['ground(分层地表 shader)', () => groundMat, geo({ uv1: false })],
]

try {
  const renderer = new THREE.WebGLRenderer({ antialias: false })
  renderer.setSize(64, 64)
  document.body.appendChild(renderer.domElement)
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(55, 1, 0.5, 4000)
  camera.position.set(0, 0, 5)
  camera.lookAt(0, 0, 0)
  scene.add(new THREE.HemisphereLight(0xffffff, 0x222222, 2.0))
  const sun = new THREE.DirectionalLight(0xffffff, 3.0)
  sun.position.set(60, 120, 40)
  scene.add(sun); scene.add(sun.target)
  const built = []
  for (const [name, make, geometry] of cases) {
    const mat = make()
    const mesh = new THREE.InstancedMesh(geometry, mat, 2)
    mesh.setMatrixAt(0, new THREE.Matrix4())
    mesh.setMatrixAt(1, new THREE.Matrix4().makeTranslation(3, 0, 0))
    mesh.instanceMatrix.needsUpdate = true
    if (geometry.attributes.uv1 && !geometry.attributes.aLm) {
      geometry.setAttribute('aLm', new THREE.InstancedBufferAttribute(new Float32Array([0.0625, 0.0625, 0, 0, 0.0625, 0.0625, 0.5, 0.5]), 4))
    }
    scene.add(mesh)
    built.push(name)
  }
  function battleFxScene() {
    const fx = createBattleFx(FX_BUDGETS.ultra)
    const at = (x, y, z) => new THREE.Vector3(x, y, z)
    fx.spawnBurst(at(0, -1, 0), 0, 1)
    fx.spawnMuzzle(at(-2, 0, 0), at(1, 0, 0), 0, 2)
    fx.spawnImpact('pen', at(2, 0, 0), at(1, 0, 0), null, 0, 3)
    fx.setTracer(fx.takeRibbon('tracer'), at(-3, 0.5, 0), at(3, 0.5, 0), 0x3ee08a)
    fx.setTrail(fx.takeRibbon('trail'), at(-3, -0.5, 0), at(3, -0.5, 0), 0xff5a45, 1)
    fx.frame(100, camera, 64, (emit) => { emit.wreck(0, -1, -2, 0, 5, 1, 4); emit.headGlow(at(3, 0.5, 0), 0x3ee08a) })
    return fx
  }
  scene.add(battleFxScene().root)
  built.push('battle-fx(glow/smoke/sparks/tracer/trail)')
  function armorScene() {
    const ctx = createArmorShaderContext()
    const clip = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)
    const penetration = ctx.penetrationMaterial(100)
    penetration.uniforms.inverseProjectionMatrix.value = camera.projectionMatrixInverse
    const group = new THREE.Scene()
    for (const material of [
      penetration, ctx.spacedMaterial(50, 200, THREE.DoubleSide), ctx.spacedStateMaterial(50, 200),
      ctx.externalMaterial(20, 200, clip), ctx.moduleStateMaterial(clip), standardDepthMaterial(),
    ]) group.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material))
    return group
  }
  renderer.localClippingEnabled = true
  renderer.render(armorScene(), camera)
  built.push('armor-penetration(primary/spaced/external)')
  const logRenderer = new THREE.WebGLRenderer({ antialias: false, logarithmicDepthBuffer: true })
  logRenderer.setSize(64, 64)
  document.body.appendChild(logRenderer.domElement)
  const dynamicFog = createDynamicMapFog({
    countdownStart: 420, fogStart: [[0, -400], [120, -250]], fogEnd: [[0, 700], [120, 250]],
  }, {
    VERTEX_FOG: true, FOG_LINEAR: true, fogStart: -250, fogEnd: 700, fogLimit: 0.97,
    raw: { fogColor: [1.006211, 0.869946, 0.597432, 1] },
  })
  if (!dynamicFog) throw new Error('Invalid dynamic fog fixture')
  dynamicFog.update({ sceneSeconds: 105, battleSeconds: 105 })
  function verifyFogPrograms(webgl, root) {
    for (const mesh of root.children) {
      const program = webgl.properties.get(mesh.material).currentProgram
      if (!program?.getUniforms().map.uMapFogRange) throw new Error('Dynamic fog uniform missing from compiled program')
    }
  }
  // Exercise the skin and lightmap attribute combination used by moving scenery.
  {
    const geometry = geo()
    const count = geometry.getAttribute('position').count
    const weights = new Float32Array(count * 4)
    for (let i = 0; i < count; i++) weights[i * 4] = 1
    geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(count * 4), 4))
    geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4))
    const material = makeLightmappedMaterial(fakeMat(), T, envObj)
    const mesh = new THREE.SkinnedMesh(geometry, material)
    const bone = new THREE.Bone()
    const testScene = new THREE.Scene()
    mesh.add(bone)
    mesh.bind(new THREE.Skeleton([bone]))
    mesh.frustumCulled = false
    testScene.add(mesh)
    for (const webgl of [renderer, logRenderer]) {
      webgl.render(testScene, camera)
      if (!webgl.properties.get(material).currentProgram?.getUniforms().map.boneTexture) {
        throw new Error('Skinned scenery bone texture missing from compiled program')
      }
    }
    built.push('lightmapped skinned scenery')
  }
  // 地图环境层（Normandy 火焰图集 + 烟雾粒子）：真实编译两条 shader 路径。
  {
    const spriteEntry = {
      texture: 0, frames: [[0.1, 0.2, 0.3, 0.4, 0, 0, 1, 1], [0.5, 0.2, 0.3, 0.4, 0, 0, 1, 1]],
      position: [0, 0, 0], size: [20, 11], axes: 'x', blend: 'additive', color: [1, 0.8, 0.5],
      duration: 100, life: 2, start: 0, end: 100, fps: 15, loopFrames: true, blendFrames: true,
      alpha: 0.4, softDepthSlope: 0.15, lod: { distances: [50, 100, 200, 3.4e38], active: [false, true, true, true] },
    }
    const particleEntry = {
      texture: 0, shape: 'disc', position: [0, 0, 0], frames: [[0.1, 0.2, 0.3, 0.4, 0, 0, 1, 1]],
      count: 60, countVariation: 3, life: 0.5, lifeVariation: 1, radius: 4, innerRadius: 0,
      angleBase: 0, angleVariation: 2.6, range: 6.1, speed: 0.8, speedVariation: 0.4,
      size: [1, 1], sizeVariation: [1, 1], rotation: 0, rotationVariation: 6.2, spin: -0.14,
      wind: { direction: [1, 0, 1], power: 1, scale: 100, window: 15, step: 1 / 60 },
      blend: 'alpha', color: [0.9, 0.85, 0.8], alpha: 0.6,
      alphaOverLife: [[0, 0], [0.3, 0.4], [1, 0]], sizeOverLife: [[0, 0.5], [0.99, 1.5]],
      duration: 1000, offset: 0, lod: { distances: [5, 80, 200, 3.4e38], active: [false, true, true, false] },
    }
    const texture = tex()
    const spriteMesh = new THREE.Mesh(new THREE.PlaneGeometry(),
      makeSpriteMaterial(spriteEntry, texture))
    const flowSpriteMesh = new THREE.Mesh(new THREE.PlaneGeometry(), makeSpriteMaterial({
      ...spriteEntry,
      flow: { texture: 0, rect: [0, 0, 1, 1], speed: 1, strength: .5, uvScale: [2, 2], uvSpeed: [.1, .1] },
      noise: { texture: 0, rect: [0, 0, 1, 1], speed: [1, 1], strength: .2 },
      mask: { texture: 0, rect: [0, 0, 1, 1] },
    }, texture, texture, texture, texture))
    // Curve tables are sized to the authored key counts; compile the generated
    // functions for unequal size ramps and an eight-key segmented alpha ramp.
    const curveSpriteMesh = new THREE.Mesh(new THREE.PlaneGeometry(), makeSpriteMaterial({
      ...spriteEntry,
      sizeRamp: [
        [[0, 1, 0, 0], [0.5, 2, 0, 0], [1, .5, 0, 0]],
        [[0, 1, 0, 0], [1, 3, 0, 0]],
      ],
      alphaRamp: Array.from({ length: 8 }, (_, i) => [i / 7, 1 - i / 8, 0, 0]),
      alphaSteps: 0,
    }, texture))
    const particleMesh = new THREE.Mesh(buildParticleGeometry(particleEntry).geometry,
      makeParticleMaterial(particleEntry, texture, 90 / 60))
    const flowMesh = new THREE.Mesh(new THREE.PlaneGeometry(), makeMeshParticleMaterial({
      alphaRamp: [[0, 1, 0, 0]], alphaSteps: 0, blend: 'alpha', color: [1, 1, 1],
      rect: [0, 0, 1, 1], life: 1, start: 0, end: 1, duration: 1, rate: 1,
      single: true, offset: 0, playOnce: true, softDepthSlope: 2,
      nativeAtlas: {
        flowTexture: 1, flowFrames: [[0, 0, 0.5, 1], [0.5, 0, 0.5, 1]], flowOffset: 0.3,
        maskTexture: 2, maskFrames: [[0, 0, 1, 1]], step: 1,
        keys: [[0, 1, 1, 0, 0, 1, 1, 0, 0], [1, 1, 1, 0, 0, 1, 1, 0, 0]],
      },
    }, texture, texture, texture))
    const ambientScene = new THREE.Scene()
ambientScene.add(spriteMesh, flowSpriteMesh, curveSpriteMesh, particleMesh)
    built.push('appearance particle sprites, flow/noise/mask sprites, sized curve tables, rate emitters and animated flow')
    const softParticleMesh = new THREE.Mesh(particleMesh.geometry,
      makeParticleMaterial({ ...particleEntry, softDepthSlope: 0.15 }, texture, 90 / 60))
    ambientScene.add(spriteMesh, particleMesh, softParticleMesh)
    renderer.render(ambientScene, camera)
    logRenderer.render(ambientScene, camera)
    const burst = { ...particleEntry, duration: 1, mapSingleCycle: true, birthWindow: [0.05, 0.25],
      wind: undefined, stopAt: 12.25, offset: 12.125, stretchVelocity: [1, 0.8] }
    const burstGeometry = buildParticleGeometry(burst).geometry
    const burstMaterial = makeParticleMaterial(burst, texture, 1)
    ambientScene.add(new THREE.Mesh(burstGeometry, burstMaterial))
    await verifyStretchedMuzzleFlash(renderer, burst, texture)
    await verifyStretchedMuzzleFlash(logRenderer, burst, texture)
    built.push('both stretched cannon-flash entries add overlapping native contributions')
    verifyLoopingGlow(renderer, burst, texture)
    verifyLoopingGlow(logRenderer, burst, texture)
    built.push('looping glow emission, inactivity, restart and rewind')
    const spark = { ...burst, life: 0.2, lifeVariation: 0.2, birthWindow: [0, 0.1],
      count: 2000, frequencyWinds: [{ window: [0, 15], direction: [0, 0, 0.3], power: 15, frequency: 5, bias: 1 }],
      birthTint: [[[0, 1]], [[0, 0.3], [1, 0.8]], [[0, 0.1]], [[0, 1]]],
    }
    const sparkMaterial = makeParticleMaterial(spark, texture, 1)
    sparkMaterial.uniforms.uTime.value = 12.2
    const sparkMesh = new THREE.Mesh(buildParticleGeometry(spark).geometry, sparkMaterial)
    sparkMesh.frustumCulled = false
    ambientScene.add(sparkMesh)
    built.push('frequency wind and birth tint sparks')
    const nestedRow = { ...burst, count: 30, countVariation: 0, life: 0.2, lifeVariation: 0,
      nestedSource: { inheritPosition: true, source: {
        shape: 'disc', count: 120, life: 0.5, birthWindow: [0, 0.12], size: [0, 0], sizeVariation: [0.5, 0.5],
        radius: 2, innerRadius: 0, angleBase: 0, angleVariation: Math.PI * 2, range: 1, speed: 18, speedVariation: 22,
        velocity: [[0, 120], [0.05, 6], [1, 1]], forces: [],
      } },
      overLifeForce: { vector: [0.1, 0.1, 0.1], curve: [[0, 0], [1, 1]], world: false },
      simpleForce: { axes: [[[0, 16]], [[0, 0]], [[0, 1]]], world: false, overLife: [[0, 1], [0.02, 0]] },
    }
    const nestedGeometry = buildParticleGeometry(nestedRow)
    const nestedMaterial = makeParticleMaterial(nestedRow, texture, 1, nestedGeometry.nestedPaths)
    const nestedMesh = new THREE.Mesh(nestedGeometry.geometry, nestedMaterial)
    nestedMesh.frustumCulled = false
    ambientScene.add(nestedMesh)
    built.push('nested finite sources with relative birth and live attachment')
    const flowRow = {
      name: 'map flow mesh', mesh: 0, texture: 0, matrix: new THREE.Matrix4().toArray(),
      rect: [0, 0, 1, 1], color: [1, 0.5, 0.25], blend: 'additive', alphaRamp: [[0, 1, 0, 0]],
      alphaSteps: 0, single: false, life: 10000, lifeVariation: 0, rate: 20, start: 0, end: 0.1,
      duration: 10000, offset: 0, playOnce: false,
      flow: { texture: 0, rect: [0, 0, 1, 1], speed: 0.1, strength: -71, uvScale: [1, 1], uvSpeed: [0, 0] },
    }
    const flowScene = new THREE.Scene()
    flowScene.add(new THREE.Mesh(new THREE.PlaneGeometry(),
      makeMeshParticleMaterial(flowRow, texture, null, texture)))
    // Mesh-particle shaders have no dynamic-fog markers, so compile the native
    // atlas mesh in the same unfogged scene as the map flow mesh.
    flowScene.add(flowMesh)
    renderer.render(flowScene, camera)
    logRenderer.render(flowScene, camera)
    built.push('map flow mesh (native atlas and finite births)')
    built.push('ambient-sprites/particles(fire/soft-smoke)')
    dynamicFog.bind(ambientScene)
    renderer.render(ambientScene, camera)
    logRenderer.render(ambientScene, camera)
    verifyFogPrograms(renderer, ambientScene)
    verifyFogPrograms(logRenderer, ambientScene)
    built.push('dynamic-fog(particles, soft depth, logdepth)')
  }
  const fogScene = new THREE.Scene()
  fogScene.add(
    new THREE.Mesh(geo(), groundMat.clone()),
    new THREE.Mesh(geo(), new THREE.MeshLambertMaterial()),
    new THREE.Mesh(geo(), makeLightmappedMaterial(fakeMat({ opacity: 0.5, userData: { alphaBlend: true } }), T)),
    grassMesh(),
  )
  dynamicFog.bind(fogScene)
  renderer.render(fogScene, camera)
  logRenderer.render(fogScene, camera)
  verifyFogPrograms(renderer, fogScene)
  verifyFogPrograms(logRenderer, fogScene)
  built.push('dynamic-fog(terrain, scenery, grass, logdepth)')
  renderer.render(scene, camera)
  const fxScene = new THREE.Scene()
  fxScene.add(battleFxScene().root)
  logRenderer.render(fxScene, camera)
  built.push('battle-fx(logdepth)')
  logRenderer.localClippingEnabled = true
  logRenderer.render(armorScene(), camera)
  built.push('armor-penetration(logdepth)')
  const grassLogScene = new THREE.Scene()
  grassLogScene.add(grassMesh())
  logRenderer.render(grassLogScene, camera)
  built.push('grass(logdepth)')
  const [, makeUltraWater, ultraWaterGeometry] = cases.find(([name]) => name === 'water(ULTRA WRO)')
  const waterLogScene = new THREE.Scene()
  waterLogScene.add(new THREE.Mesh(ultraWaterGeometry, makeUltraWater()))
  logRenderer.render(waterLogScene, camera)
  built.push('water(ULTRA WRO, logdepth)')
  const particleDepth = [sampleParticleDepth(renderer), sampleParticleDepth(logRenderer)]
  const pulseChecks = verifyPulseSteps(renderer) + verifyPulseSteps(logRenderer)
  built.push('single-pulse depth and pixels (' + pulseChecks + ')')
  verifyClearedBurst(renderer)
  verifyClearedBurst(logRenderer)
  built.push('clear-on-restart', 'clear-on-restart(logdepth)')
  const erosionChecks = verifyMeshErosion(renderer) + verifyMeshErosion(logRenderer)
  built.push('mesh alpha erosion (normal + logdepth, ' + erosionChecks + ' samples)')
  const garageSamples = verifyGarageFog(renderer) + verifyGarageFog(logRenderer)
  built.push('garage fog (normal + logdepth, ' + garageSamples + ' samples)')
  built.push('rate flow, noise, point gravity and detached bursts (normal + logdepth, ' + (await verifyRateFlow(renderer) + await verifyRateFlow(logRenderer)) + ' samples)')
  const worldChecks = verifyWorldForces(renderer) + verifyWorldForces(logRenderer)
  built.push('ordered world forces (normal + logdepth, ' + worldChecks + ' samples)')
  const heightBlend = [
    { scenario: 'height-blend', samples: sampleHeightBlend(renderer) },
    { scenario: 'height-blend-scaled-logdepth', samples: sampleHeightBlend(logRenderer, true) },
  ]
  const gl = renderer.getContext()
  const debugRenderer = gl.getExtension('WEBGL_debug_renderer_info')
  const platform = {
    renderer: gl.getParameter(debugRenderer?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER),
    version: gl.getParameter(gl.VERSION),
    browser: navigator.userAgent,
  }
  const programs = [...(renderer.info.programs || []), ...(logRenderer.info.programs || [])].map((p) => ({
    name: p.name,
    diag: p.diagnostics ? {
      runnable: p.diagnostics.runnable,
      programLog: String(p.diagnostics.programLog || '').slice(0, 4000),
      vertexLog: String((p.diagnostics.vertexShader && p.diagnostics.vertexShader.log) || '').slice(0, 3000),
      fragmentLog: String((p.diagnostics.fragmentShader && p.diagnostics.fragmentShader.log) || '').slice(0, 3000),
    } : null,
  }))
  window.__shaderCheck = { cases: built, programs, log, heightBlend, particleDepth, platform }
} catch (e) {
  window.__shaderCheck = { error: (e && e.stack) ? e.stack : String(e), log }
}
window.__shaderCheckDone = true
