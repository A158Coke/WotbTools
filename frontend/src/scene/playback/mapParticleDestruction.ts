import type { ShaderMaterial } from 'three'

export function registerMapDestructionParticle(material: ShaderMaterial, id: number, delay: number) {
  material.userData.mapDestruction = { id, delay }
  material.uniforms.uOffset.value = Infinity
}

export function bindMapDestructionParticles(
  materials: readonly ShaderMaterial[], destructionTimes: ReadonlyMap<string, number>,
) {
  for (const material of materials) {
    const effect = material.userData.mapDestruction
    if (!effect) continue
    const time = destructionTimes.get(String(effect.id))
    material.uniforms.uOffset.value = time === undefined ? Infinity : time + effect.delay
  }
}
