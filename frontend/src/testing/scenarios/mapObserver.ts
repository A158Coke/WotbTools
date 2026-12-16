import type { PlaybackHost } from '../../scene/playback/sceneHost.js'
import type { MapWorldLoaderState } from '../../scene/playback/mapWorldLoader.js'
import type { createPlaybackStore } from '../../scene/playbackStore.js'

export type MapStore = ReturnType<typeof createPlaybackStore>
export type MapTaskTarget = {
  id: string; mapKey: string; mapId: number; variantId?: number; requiredLayers: string[]; terrainSha256?: string
}
export type MapCatalog = {
  selected(): { mapKey: string; mapId: number; variantId: number; mode: string }
  available(target: MapTaskTarget): boolean
  navigate(target?: MapTaskTarget): Promise<unknown>
}
export type Slots = () => { active: number; waiting: number; draining: number }

export interface MapObserver {
  continuous: boolean
  catalog(page: MapCatalog): void
  load(store: MapStore, destroy: () => void): void
  world(store: object, signal: AbortSignal, epoch: number, state: MapWorldLoaderState, slots: Slots): {
    terrain(): void
    scenery(): void
    track(...tasks: Promise<unknown>[]): void
    done(): void
  } | undefined
  submit(scene: PlaybackHost): void
  release(store: MapStore): void
}

export let mapObserver: MapObserver | undefined
export function observeMap(observer?: MapObserver) {
  mapObserver = observer
}
