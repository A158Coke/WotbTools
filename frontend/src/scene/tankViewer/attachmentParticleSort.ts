import * as THREE from 'three'

type RenderItem = {
  object: THREE.Object3D
  groupOrder: number
  renderOrder: number
  z: number
  id: number
}

export function attachmentParticleSort(camera: THREE.Camera) {
  const point = new THREE.Vector3()
  function depth(item: RenderItem) {
    const { parent, userData } = item.object
    const origin: unknown = userData.attachmentParticleSortOrigin
    if (!parent || !(origin instanceof THREE.Vector3)) return item.z

    // DAVA sorts transparent particle batches by the distance to the
    // emitter's transform translation. The sprite trim and mesh pivot only
    // move the vertices. Keep Three's projected depth scale for other items.
    point.copy(origin).applyMatrix4(parent.matrixWorld).applyMatrix4(camera.matrixWorldInverse)
    const distance = point.z > 0 ? 0 : Math.floor(point.length() * 1000) / 1000
    return distance > 0 ? point.set(0, 0, -distance).applyMatrix4(camera.projectionMatrix).z : -Infinity
  }

  return (a: RenderItem, b: RenderItem) => {
    if (a.groupOrder !== b.groupOrder) return a.groupOrder - b.groupOrder
    if (a.renderOrder !== b.renderOrder) return a.renderOrder - b.renderOrder
    const zA = depth(a)
    const zB = depth(b)
    return zA === zB ? a.id - b.id : zB - zA
  }
}
