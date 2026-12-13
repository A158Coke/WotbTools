// @vitest-environment happy-dom
import { computed, effectScope, nextTick, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { assetProvider } from '../scene/assetProvider.js'
import { usePlaybackReplayData } from './usePlaybackReplayData.js'

describe('usePlaybackReplayData', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('reloadTelemetry 切换与 scope 销毁时 abort 上一次 /tank/<tid>.json 请求', async () => {
    vi.spyOn(assetProvider, 'configured').mockReturnValue(true)
    const signals: Array<AbortSignal | undefined> = []
    vi.spyOn(assetProvider, 'json').mockImplementation((_path, init) => {
      signals.push(init?.signal ?? undefined)
      return new Promise(() => {})
    })
    const reloadTelemetry = ref<any>({
      timeOrigin: 0,
      friendlyTeam: 1,
      vehicles: [{ eid: 1, account_id: 101, team: 1, tank_id: 555 }],
      reloads: [],
    })
    const mapView = ref({ W: 100, H: 100, toX: (x: number) => x, toY: (y: number) => y })
    const scope = effectScope()
    scope.run(() => usePlaybackReplayData(mapView, {
      playback: computed(() => null),
      playbackV2: () => null,
      reloadTelemetry: () => reloadTelemetry.value,
      poseFacet: () => null,
      clockOffset: () => null,
      mapCode: () => '',
    }))
    await nextTick()
    expect(signals).toHaveLength(1)
    expect(signals[0]).toBeInstanceOf(AbortSignal)
    expect(signals[0]?.aborted).toBe(false)

    reloadTelemetry.value = {
      timeOrigin: 0,
      friendlyTeam: 1,
      vehicles: [{ eid: 2, account_id: 102, team: 1, tank_id: 666 }],
      reloads: [],
    }
    await nextTick()
    expect(signals[0]?.aborted).toBe(true)
    expect(signals).toHaveLength(2)
    expect(signals[1]?.aborted).toBe(false)

    scope.stop()
    expect(signals[1]?.aborted).toBe(true)
  })
})
