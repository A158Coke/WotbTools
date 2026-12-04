import * as THREE from 'three'

/** Armor-viewer sun shadow without the garage scene geometry. */
export function configureTankSunShadow(sun: THREE.DirectionalLight, range: number): void {
  if (!(range > 0) || !Number.isFinite(range)) throw new Error('Invalid tank shadow range')
  sun.castShadow = true
  const shadow = sun.shadow
  shadow.mapSize.set(2048, 2048)
  shadow.camera.left = shadow.camera.bottom = -range
  shadow.camera.right = shadow.camera.top = range
  shadow.camera.near = 0.1
  shadow.camera.far = 4 * range
  shadow.camera.updateProjectionMatrix()
  shadow.bias = -0.0001
  shadow.normalBias = 0.015
}

/** Transparent receiver for the tank's projected sun shadow. */
export function createTankShadowFloor(range: number): THREE.Mesh<THREE.PlaneGeometry, THREE.ShadowMaterial> {
  if (!(range > 0) || !Number.isFinite(range)) throw new Error('Invalid tank shadow range')
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(range * 2.5, range * 2.5),
    new THREE.ShadowMaterial({ color: 0x000000, opacity: 0.52, side: THREE.DoubleSide }),
  )
  floor.name = 'Tank shadow floor'
  floor.rotation.x = -Math.PI / 2
  floor.position.y = -0.02
  floor.raycast = () => undefined
  floor.receiveShadow = true
  floor.castShadow = false
  return floor
}

export function alignTankShadowFloor(floor: THREE.Object3D, tank: THREE.Object3D): void {
  const tracks = new THREE.Box3()
  const bounds = new THREE.Box3()
  tank.updateWorldMatrix(true, true)
  tank.traverse(node => {
    if (/^chassis_track_[LR](?:_|$)/u.test(node.name)) tracks.union(bounds.setFromObject(node))
  })
  const ground = tracks.isEmpty() ? bounds.setFromObject(tank).min.y : tracks.min.y
  floor.position.y = (Number.isFinite(ground) ? ground : tank.matrixWorld.elements[13]) - 0.02
}
