import * as THREE from 'three'
import { disposeObject3D } from '../../src/scene/materialDispose.ts'
import { createAppearanceScene } from '../../src/scene/tankViewer/appearanceScene.ts'

// Each sample isolates one exported part on a synthetic mount, including parts
// normally restricted to the garage. Do not depend on a random variant roll.
function isolate({ part, file, scene }) {
  const mount = { ...part, hangarOnly: false }
  if (part.variants) mount.variants = [file]
  if (part.variantScenes) mount.variantScenes = [scene]
  return mount
}

async function renderPart(renderer, sample) {
  const scene = new THREE.Scene()
  const tank = new THREE.Group()
  const anchor = new THREE.Group()
  anchor.name = sample.part.anchor ?? ''
  tank.add(anchor)
  scene.add(tank, new THREE.HemisphereLight(0xffffff, 0xffffff, 1))
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 150)
  const host = createAppearanceScene({
    getScene: () => scene, getTank: () => tank, getTankId: () => 1,
    paintAllowed: () => true, garageAllowed: () => false, disposeDetachedModel: root => disposeObject3D(root),
  })
  const { file, state, clips } = sample
  const label = file + '#' + (sample.scene ?? 'default')
  try {
    const result = await host.select({
      tankId: 1, garage: null, paint: null, attachmentState: state,
      attachment: { key: 'probe', names: {}, placements: { 1: { parts: [isolate(sample)] } } },
    })
    host.show()
    scene.updateMatrixWorld(true)
    const layer = scene.children[2]
    const model = layer?.children[0]?.children[0]
    if (result.attachment === 'error' || !model || scene.children.length !== 3 || layer.children.length !== 1) {
      throw new Error('挂载失败或出现多个挂件 ' + label)
    }
    if (JSON.stringify(model.userData.wotbPreviewAnimations) !== JSON.stringify(clips)) {
      throw new Error('动画归属不一致 ' + label)
    }
    const bounds = new THREE.Box3().setFromObject(model)
    const center = bounds.getCenter(new THREE.Vector3())
    const span = Math.max(0.5, bounds.getSize(new THREE.Vector3()).length())
    camera.position.copy(center).addScaledVector(new THREE.Vector3(1, 0.5, 1), span * 1.3)
    camera.lookAt(center)
    host.renderScene(renderer, camera)
    if (renderer.getContext().getError() !== 0) throw new Error('WebGL 错误 ' + label)
    return { file, state, scene: sample.scene, partial: result.attachment === 'unsupported', draws: renderer.info.render.calls }
  } finally {
    host.dispose()
    if (scene.children.length !== 2) throw new Error('卸载后仍有残留 ' + label)
  }
}

export async function renderPreviews(samples) {
  const renderer = new THREE.WebGLRenderer({ antialias: false })
  renderer.setSize(128, 128)
  const results = []
  try {
    for (const sample of samples) results.push(await renderPart(renderer, sample))
    return results
  } finally {
    renderer.dispose()
    renderer.forceContextLoss()
  }
}
