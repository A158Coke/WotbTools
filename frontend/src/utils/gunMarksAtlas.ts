import { readonly, ref } from 'vue'

export const GUN_MARKS_ATLAS_WIDTH = 2172
export const GUN_MARKS_ATLAS_HEIGHT = 724

const atlasState = ref<string | null>(null)
let pendingAtlas: Promise<string> | null = null

export const gunMarksAtlas = readonly(atlasState)

export function cachedGunMarksAtlas(): string | null {
  return atlasState.value
}

export function loadGunMarksAtlas(): Promise<string> {
  if (atlasState.value) return Promise.resolve(atlasState.value)
  if (!pendingAtlas) {
    pendingAtlas = import('../assets/gun-marks/gun-marks.png?inline')
      .then(mod => {
        atlasState.value = mod.default
        pendingAtlas = null
        return mod.default
      })
      .catch(error => {
        pendingAtlas = null
        throw error
      })
  }
  return pendingAtlas
}
