import type { Object3D, ShaderMaterial } from 'three'
import { createReplayActions } from './replayActions.js'

interface DestructionTrack {
  branches: { node: Object3D; damaged: boolean }[]
  particles: ShaderMaterial[]
}

// A state change has one identity even when it owns several meshes and emitters.
// The replay fold supplies the first confirmed destruction in raw scene seconds.
export function createDestructionTrack(times: ReadonlyMap<string, number>, particles: readonly ShaderMaterial[]) {
  // Only checkpoint destruction events bound to animated branches or particles.
  let timeline: ReturnType<typeof createReplayActions<number, number>> | undefined
  const tracks = new Map<number, DestructionTrack>()
  function trackFor(id: number) {
    let track = tracks.get(id)
    if (!track) {
      track = { branches: [], particles: [] }
      tracks.set(id, track)
      timeline = undefined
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
      timeline ??= createReplayActions([...tracks.keys()].flatMap(key => {
        const at = times.get(String(key))
        return at === undefined ? [] : [{ key, at, value: at }]
      }))
      const active = timeline(seconds)
      for (const [id, { branches, particles }] of tracks) {
        const at = active.get(id)
        const elapsed = at === undefined ? -1 : seconds - at
        for (const { node, damaged } of branches) node.visible = damaged === (elapsed >= 0)
        // Keep authored delays in uOffset. Negative time disables both the
        // particle shader and soft depth before the activation.
        for (const material of particles) material.uniforms.uTime.value = elapsed
      }
    },
  }
}
