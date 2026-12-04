let cachedAtlas: string | null = null
let pendingAtlas: Promise<string> | null = null

export function cachedGunMarksAtlas(): string | null {
  return cachedAtlas
}

export function loadGunMarksAtlas(): Promise<string> {
  if (cachedAtlas) return Promise.resolve(cachedAtlas)
  if (!pendingAtlas) {
    pendingAtlas = import('../assets/gun-marks/gun-marks.png?inline')
      .then(mod => {
        cachedAtlas = mod.default
        return cachedAtlas
      })
      .catch(error => {
        pendingAtlas = null
        throw error
      })
  }
  return pendingAtlas
}
