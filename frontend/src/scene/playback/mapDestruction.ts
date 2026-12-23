import type { Object3D, ShaderMaterial } from 'three'

interface DestructionTrack {
  at: number | undefined
  branches: { node: Object3D; damaged: boolean }[]
  particles: ShaderMaterial[]
}

// A state change has one identity even when it owns several meshes and emitters.
// The replay fold supplies the first confirmed destruction in raw scene seconds.
export function createDestructionTrack(times: ReadonlyMap<string, number>, particles: readonly ShaderMaterial[]) {
  const tracks = new Map<number, DestructionTrack>()
  function trackFor(id: number) {
    let track = tracks.get(id)
    if (!track) {
      const at = times.get(String(id))
      track = { at: Number.isFinite(at) ? at : undefined, branches: [], particles: [] }
      tracks.set(id, track)
    }
    return track
  }
  for (const material of particles) {
    const id = material.userData.destructibleId
    if (id !== undefined) trackFor(id).particles.push(material)
  }
  return {
    get size() { return tracks.size },
    bind(id: number, node: Object3D, damaged: boolean) {
      trackFor(id).branches.push({ node, damaged })
    },
    sample(seconds: number) {
      for (const { at, branches, particles } of tracks.values()) {
        const elapsed = at !== undefined && seconds >= at ? seconds - at : -1
        for (const { node, damaged } of branches) node.visible = damaged === (elapsed >= 0)
        // Keep authored delays in uOffset. Negative time disables both the
        // particle shader and soft depth before the activation.
        for (const material of particles) material.uniforms.uTime.value = elapsed
      }
    },
  }
}
