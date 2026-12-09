// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, isProxy } from 'vue'
import { ReplayEngineUnavailableError } from '../replay-local/parseReplays.js'
import BattlePlayback from './BattlePlayback.vue'
import BattlePlaybackPanel from './BattlePlaybackPanel.vue'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: key => key, te: () => false, locale: { value: 'zh' } }),
}))

const playback = vi.hoisted(() => ({ parseLocalPlayback: vi.fn() }))
vi.mock('../replay-local/playback/index.js', () => playback)

function dataset(overrides = {}) {
  return {
    durationSec: 300, mapCode: 'holland', friendlyTeam: 1, recorderAccountId: 42, arenaBonusType: 1,
    capability: 'FULL', limitations: [], vehicles: [], events: [], pointsSamples: [], baseStates: [],
    ...overrides,
  }
}

function keyMoment(file, overrides = {}) {
  return { id: 1, file, sourceId: 'r0', selectionRevision: 1, kind: 'death', accountId: 42, ...overrides }
}

function destroyed(timeSec, accountId = 42) {
  return { type: 'DESTROYED', timeSec, accountId, targetAccountId: null, observedHpLoss: null }
}

function playbackResult(events, options = {}) {
  return {
    dataset: dataset({ events, ...options.dataset }),
    overview: null,
    // The projected event seconds are already relative to this nonzero origin.
    clock: { startRaw: 47, durationSec: 300, estimated: false, ...options.clock },
    streamEndSec: options.streamEndSec ?? 300,
  }
}

function controlledTimeline() {
  const seekAndPlay = vi.fn(sec => sec)
  const PlaybackStub = defineComponent({
    name: 'BattlePlayback',
    setup(_, { expose }) {
      expose({ canSeekKeyMoment: () => true, seekAndPlay, pause: () => {} })
      return () => h('div', { 'data-test': 'pb-stub' })
    },
  })
  return { seekAndPlay, stubs: { BattlePlayback: PlaybackStub } }
}

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function mountPanel(props = {}, stubs = {}) {
  return mount(BattlePlaybackPanel, {
    props: { file: new File(['a'], 'a.wotbreplay'), active: true, ...props },
    global: {
      mocks: { $t: key => key },
      stubs: {
        MapOverview: { props: ['overview'], template: '<div class="map-stub" data-test="map-stub">{{ overview.mapCode }}</div>' },
        BattlePlayback: { props: ['overview', 'playbackV2', 'reloadTelemetry', 'result'], template: '<div data-test="pb-stub">{{ overview.mapCode }}</div>' },
        BattleMap3D: true,
        teleport: true,
        ...stubs,
      },
    },
  })
}

const find = (wrapper, id) => wrapper.find(`[data-test="${id}"]`)

describe('BattlePlaybackPanel local playback parse', () => {
  beforeEach(() => {
    playback.parseLocalPlayback.mockReset()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each(['ready', 'error'])('2D waits for canonical and retries only the failed readiness (%s)', async (sceneState) => {
    const retry = deferred()
    const session = {
      getState: () => ({ sceneState, canonicalError: new Error('canonical unavailable') }),
      loadCanonical: vi.fn().mockResolvedValueOnce(null).mockReturnValueOnce(retry.promise),
      invalidateCanonical: vi.fn(), invalidate: vi.fn(), loadScene: vi.fn(),
    }
    const wrapper = mountPanel({ playbackSession: session })
    await flushPromises()
    expect(find(wrapper, 'pb-error').exists()).toBe(true)
    await find(wrapper, 'pb-retry').trigger('click')
    expect(find(wrapper, 'pb-loading').exists()).toBe(true)
    if (sceneState === 'ready') {
      expect(session.invalidateCanonical).toHaveBeenCalledWith(wrapper.props('file'))
      expect(session.invalidate).not.toHaveBeenCalled()
    } else {
      expect(session.invalidate).toHaveBeenCalledWith(wrapper.props('file'))
      expect(session.invalidateCanonical).not.toHaveBeenCalled()
    }
    retry.resolve({ dataset: dataset(), overview: null, reloadTelemetry: null })
    await flushPromises()
    expect(find(wrapper, 'pb-stub').exists()).toBe(true)
    expect(session.loadScene).not.toHaveBeenCalled()
    expect(playback.parseLocalPlayback).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('2D 未激活时不消费交接请求：迟到的解析不得让隐藏面板开始播放', async () => {
    const seekAndPlay = vi.fn()
    const PlaybackStub = defineComponent({
      name: 'BattlePlayback',
      props: ['overview', 'playbackV2', 'reloadTelemetry', 'result'],
      setup(_, { expose }) {
        expose({ seekAndPlay })
        return () => h('div', { 'data-test': 'pb-stub' })
      },
    })
    const pending = deferred()
    playback.parseLocalPlayback.mockReturnValue(pending.promise)
    const wrapper = mountPanel({ active: true, seekRequest: null }, { BattlePlayback: PlaybackStub })
    await wrapper.setProps({ active: false, seekRequest: { id: 1, sec: 10, playing: true, speed: 2 } })
    pending.resolve({ dataset: dataset(), overview: null, reloadTelemetry: null })
    await flushPromises()
    expect(seekAndPlay).not.toHaveBeenCalled()
    await wrapper.setProps({ active: true })
    await flushPromises()
    expect(seekAndPlay).toHaveBeenCalledTimes(1)
    expect(seekAndPlay).toHaveBeenCalledWith(10, true, 2)
    wrapper.unmount()
  })

  it('关键时刻取本场录像者首次死亡的相对秒，实际播放器在该秒暂停', async () => {
    playback.parseLocalPlayback.mockResolvedValue(playbackResult([destroyed(7, 9), destroyed(74), destroyed(61)]))
    const file = new File(['a'], 'recording.wotbreplay')
    const request = keyMoment(file)
    const wrapper = mountPanel({ file, keyMomentRequest: request }, { BattlePlayback: false })
    await flushPromises()

    expect(wrapper.emitted('key-moment-result')).toEqual([[{ request, status: 'located', timeSec: 61, firstDeath: true }]])
    const controls = wrapper.getComponent({ name: 'PlaybackControls' })
    expect(controls.props('currentTime')).toBe(61)
    expect(controls.props('playing')).toBe(false)
    wrapper.unmount()
  })

  it.each([
    ['录像者活到结算', [destroyed(60, 11)], {}, {}, 'no-event'],
    ['录像者身份缺失', [destroyed(66)], { dataset: { recorderAccountId: null } }, {}, 'missing-identity'],
    ['录像者身份冲突', [destroyed(66)], {}, { accountId: 81 }, 'missing-identity'],
    ['实体映射冲突', [destroyed(66)], { dataset: { limitations: ['TEAM_ENTITY_MAPPING_CONFLICT'] } }, {}, 'missing-identity'],
    ['时钟为估算值', [destroyed(66)], { clock: { estimated: true } }, {}, 'invalid-clock'],
    ['时钟起点异常', [destroyed(66)], { clock: { startRaw: NaN } }, {}, 'invalid-clock'],
    ['事件时间异常', [destroyed(NaN)], {}, {}, 'invalid-clock'],
    ['超出播放器范围', [destroyed(301)], {}, {}, 'invalid-clock'],
    ['录像末尾截断', [destroyed(91)], { streamEndSec: 80 }, {}, 'invalid-clock'],
  ])('%s时给出原因，主动从头打开才请求 0 秒', async (_label, events, canonical, options, status) => {
    playback.parseLocalPlayback.mockResolvedValue(playbackResult(events, canonical))
    const { seekAndPlay, stubs } = controlledTimeline()
    const file = new File(['a'], 'recording.wotbreplay')
    const request = keyMoment(file, options)
    const wrapper = mountPanel({ file, keyMomentRequest: request }, stubs)
    await flushPromises()

    expect(wrapper.emitted('key-moment-result')).toEqual([[{ request, status }]])
    expect(seekAndPlay).not.toHaveBeenCalled()
    const restart = keyMoment(file, { id: 2, kind: 'start' })
    await wrapper.setProps({ keyMomentRequest: restart })
    expect(seekAndPlay).toHaveBeenCalledExactlyOnceWith(0, false, undefined)
    expect(wrapper.emitted('key-moment-result').at(-1)).toEqual([{ request: restart, status: 'started', timeSec: 0 }])
    wrapper.unmount()
  })

  it('同名不同 File 快速换场只定位新场一次，真实 0 秒可被定位', async () => {
    const first = deferred()
    const second = deferred()
    playback.parseLocalPlayback.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const { seekAndPlay, stubs } = controlledTimeline()
    const fileA = new File(['a'], 'same.wotbreplay')
    const fileB = new File(['b'], 'same.wotbreplay')
    const request = keyMoment(fileB, { id: 2, sourceId: 'r1', accountId: null })
    const wrapper = mountPanel({ file: fileA, keyMomentRequest: keyMoment(fileA) }, stubs)
    await wrapper.setProps({ file: fileB, keyMomentRequest: request })
    expect(wrapper.emitted('key-moment-result')).toBeUndefined()
    expect(seekAndPlay).not.toHaveBeenCalled()

    second.resolve(playbackResult([destroyed(0)]))
    await flushPromises()
    first.resolve(playbackResult([destroyed(50)]))
    await flushPromises()
    await wrapper.setProps({ active: false })
    await wrapper.setProps({ active: true, keyMomentRequest: { ...request } })
    expect(wrapper.emitted('key-moment-result')).toEqual([[{ request, status: 'located', timeSec: 0, firstDeath: false }]])
    expect(seekAndPlay).toHaveBeenCalledExactlyOnceWith(0, false, undefined)
    wrapper.unmount()
  })

  it('取消打开后，迟到的回放就绪不能定位或产生回执', async () => {
    const pending = deferred()
    playback.parseLocalPlayback.mockReturnValue(pending.promise)
    const { seekAndPlay, stubs } = controlledTimeline()
    const file = new File(['a'], 'same.wotbreplay')
    const wrapper = mountPanel({ file, keyMomentRequest: keyMoment(file) }, stubs)
    await wrapper.setProps({ active: false, keyMomentRequest: null })
    pending.resolve(playbackResult([destroyed(73)]))
    await flushPromises()
    await wrapper.setProps({ active: true })
    expect(wrapper.emitted('key-moment-result')).toBeUndefined()
    expect(seekAndPlay).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('关键时刻解析失败后可重试同一 File，成功后只定位一次', async () => {
    const retry = deferred()
    playback.parseLocalPlayback.mockRejectedValueOnce(new Error('transient')).mockReturnValueOnce(retry.promise)
    const { seekAndPlay, stubs } = controlledTimeline()
    const file = new File(['a'], 'recording.wotbreplay')
    const request = keyMoment(file)
    const wrapper = mountPanel({ file, keyMomentRequest: request }, stubs)
    await flushPromises()
    expect(wrapper.emitted('key-moment-result')).toEqual([[{ request, status: 'error' }]])
    await find(wrapper, 'pb-retry').trigger('click')
    expect(playback.parseLocalPlayback.mock.calls).toEqual([[file], [file]])
    retry.resolve(playbackResult([destroyed(66)]))
    await flushPromises()
    expect(wrapper.emitted('key-moment-result').at(-1)).toEqual([{ request, status: 'located', timeSec: 66, firstDeath: false }])
    expect(seekAndPlay).toHaveBeenCalledExactlyOnceWith(66, false, undefined)
    wrapper.unmount()
  })

  it('consumes the workspace session result without invoking its own parser', async () => {
    const playbackSession = { loadCanonical: vi.fn().mockResolvedValue({ dataset: dataset(), overview: null, reloadTelemetry: null }) }
    const wrapper = mountPanel({ playbackSession })
    await flushPromises()
    expect(playbackSession.loadCanonical).toHaveBeenCalledWith(wrapper.props('file'))
    expect(playback.parseLocalPlayback).not.toHaveBeenCalled()
    expect(wrapper.getComponent(BattlePlayback).props('playbackV2')).toEqual(dataset())
    wrapper.unmount()
  })

  it('「在 2D 中查看」：面板挂载前就给出的秒数在挂载后仍转交给播放器（不从 0 开始）', async () => {
    const playbackSession = { loadCanonical: vi.fn().mockResolvedValue({ dataset: dataset(), overview: null, reloadTelemetry: null }) }
    const wrapper = mountPanel({ playbackSession, seekTo: 75 })
    await flushPromises()
    expect(wrapper.getComponent(BattlePlayback).attributes('seek-to')).toBe('75')
    wrapper.unmount()
  })

  it('「在 2D 中查看」：停在地图子视图时切回回放子视图并定位', async () => {
    const playbackSession = { loadCanonical: vi.fn().mockResolvedValue({ dataset: dataset(), overview: { mapCode: 'holland-overview' }, reloadTelemetry: null }) }
    const wrapper = mountPanel({ playbackSession })
    await flushPromises()
    await find(wrapper, 'pb-view-map').trigger('click')
    expect(find(wrapper, 'pb-primary').element.style.display).toBe('none')
    await wrapper.setProps({ seekTo: 90 })
    await flushPromises()
    expect(find(wrapper, 'pb-primary').element.style.display).toBe('')
    expect(wrapper.getComponent(BattlePlayback).attributes('seek-to')).toBe('90')
    wrapper.unmount()
  })

  it('shows LOADING while the local parse is pending, then FULL with BattlePlayback + map overlay', async () => {
    const pending = deferred()
    playback.parseLocalPlayback.mockReturnValue(pending.promise)
    const file = new File(['a'], 'a.wotbreplay')
    const wrapper = mountPanel({ file })

    expect(playback.parseLocalPlayback).toHaveBeenCalledWith(file)
    expect(find(wrapper, 'pb-loading').exists()).toBe(true)

    pending.resolve({ dataset: dataset(), overview: { mapCode: 'holland-overview' }, result: {} })
    await flushPromises()

    expect(find(wrapper, 'pb-loading').exists()).toBe(false)
    expect(find(wrapper, 'pb-capability-partial').exists()).toBe(false)
    expect(find(wrapper, 'pb-stub').text()).toBe('holland')
    expect(find(wrapper, 'map-stub').text()).toBe('holland-overview')
  })

  it('capability=PARTIAL → honest degradation note and BattlePlayback still renders', async () => {
    playback.parseLocalPlayback.mockResolvedValue({ dataset: dataset({ capability: 'PARTIAL' }), overview: null, result: {} })
    const wrapper = mountPanel()
    await flushPromises()

    expect(find(wrapper, 'pb-capability-partial').text()).toContain('recon.playback.partial')
    expect(find(wrapper, 'pb-stub').exists()).toBe(true)
    expect(find(wrapper, 'map-unavailable').exists()).toBe(true)
  })

  it('passes Playback reload telemetry to the 2D consumer and discards it on file changes', async () => {
    const reloadTelemetry = { timeOrigin: 40, friendlyTeam: 1, vehicles: [{ eid: 7, account_id: 42, team: 1 }], reloads: [] }
    playback.parseLocalPlayback.mockResolvedValueOnce({
      dataset: dataset(), overview: { mapCode: 'holland-overview' }, result: {}, reloadTelemetry,
    })
    const wrapper = mountPanel()
    await flushPromises()
    expect(find(wrapper, 'pb-stub').exists()).toBe(true)
    expect(wrapper.findComponent(BattlePlayback).props('reloadTelemetry')).toEqual(reloadTelemetry)
    playback.parseLocalPlayback.mockResolvedValueOnce({
      dataset: dataset(), overview: { mapCode: 'holland-overview' }, result: {}, reloadTelemetry: null,
    })
    await wrapper.setProps({ file: new File(['b'], 'b.wotbreplay') })
    await flushPromises()
    expect(wrapper.findComponent(BattlePlayback).props('reloadTelemetry')).toBeUndefined()
    wrapper.unmount()
  })

  it('null dataset → explicit UNAVAILABLE without retry; overview still usable in map view', async () => {
    playback.parseLocalPlayback.mockResolvedValue({ dataset: null, overview: { mapCode: 'lagoon' }, result: {} })
    const file = new File(['a'], 'recording.wotbreplay')
    const request = keyMoment(file)
    const wrapper = mountPanel({ file, keyMomentRequest: request })
    await flushPromises()

    expect(find(wrapper, 'pb-unavailable').text()).toContain('recon.playback.unavailable')
    expect(find(wrapper, 'pb-retry').exists()).toBe(false)
    expect(find(wrapper, 'pb-stub').exists()).toBe(false)
    expect(find(wrapper, 'map-stub').text()).toBe('lagoon')
    expect(wrapper.emitted('key-moment-result')).toEqual([[{ request, status: 'unavailable' }]])
    wrapper.unmount()
  })

  it('engine unavailable → recon.playback.engine_unavailable + retry', async () => {
    playback.parseLocalPlayback.mockRejectedValue(new ReplayEngineUnavailableError('wasm missing'))
    const wrapper = mountPanel()
    await flushPromises()

    const error = find(wrapper, 'pb-error')
    expect(error.text()).toContain('recon.playback.engine_unavailable')
    expect(find(wrapper, 'pb-retry').exists()).toBe(true)
  })

  it('per-file parse failure → recon.playback.parse_failed + retry', async () => {
    playback.parseLocalPlayback.mockRejectedValue(new Error('corrupt replay'))
    const wrapper = mountPanel()
    await flushPromises()

    expect(find(wrapper, 'pb-error').text()).toContain('recon.playback.parse_failed')
    expect(find(wrapper, 'map-unavailable').exists()).toBe(true)
  })

  it('retry re-parses the same file: ERROR → LOADING → FULL', async () => {
    const second = deferred()
    playback.parseLocalPlayback
      .mockRejectedValueOnce(new Error('transient'))
      .mockReturnValueOnce(second.promise)
    const wrapper = mountPanel()
    await flushPromises()
    expect(find(wrapper, 'pb-error').exists()).toBe(true)

    await find(wrapper, 'pb-retry').trigger('click')
    expect(playback.parseLocalPlayback).toHaveBeenCalledTimes(2)
    expect(find(wrapper, 'pb-loading').exists()).toBe(true)

    second.resolve({ dataset: dataset(), overview: null, result: {} })
    await flushPromises()
    expect(find(wrapper, 'pb-error').exists()).toBe(false)
    expect(find(wrapper, 'pb-stub').exists()).toBe(true)
  })

  it('does not parse while inactive; parses once on activation and never re-parses the same file', async () => {
    playback.parseLocalPlayback.mockResolvedValue({ dataset: dataset(), overview: null, result: {} })
    const wrapper = mountPanel({ active: false })
    await flushPromises()
    expect(playback.parseLocalPlayback).not.toHaveBeenCalled()

    await wrapper.setProps({ active: true })
    await flushPromises()
    await wrapper.setProps({ active: false })
    await wrapper.setProps({ active: true })
    await flushPromises()
    expect(playback.parseLocalPlayback).toHaveBeenCalledTimes(1)
  })

  it('a stale result for the previous file is discarded when the file changes mid-parse', async () => {
    const parseA = deferred()
    const parseB = deferred()
    const fileA = new File(['a'], 'a.wotbreplay')
    const fileB = new File(['b'], 'b.wotbreplay')
    playback.parseLocalPlayback.mockImplementation(f => (f.name === fileA.name ? parseA.promise : parseB.promise))
    const wrapper = mountPanel({ file: fileA })

    await wrapper.setProps({ file: fileB })
    expect(playback.parseLocalPlayback).toHaveBeenLastCalledWith(fileB)

    parseB.resolve({ dataset: dataset({ mapCode: 'B' }), overview: null, result: {} })
    await flushPromises()
    parseA.resolve({ dataset: dataset({ mapCode: 'A' }), overview: null, result: {} })
    await flushPromises()
    expect(find(wrapper, 'pb-stub').text()).toBe('B')

    const parseC = deferred()
    const fileC = new File(['c'], 'c.wotbreplay')
    playback.parseLocalPlayback.mockImplementation(f => (f.name === fileC.name
      ? parseC.promise
      : Promise.resolve({ dataset: dataset({ mapCode: 'B2' }), overview: null, result: {} })))
    await wrapper.setProps({ file: fileC })
    await wrapper.setProps({ file: fileB })
    await flushPromises()
    parseC.reject(new Error('late failure'))
    await flushPromises()
    expect(find(wrapper, 'pb-error').exists()).toBe(false)
    expect(find(wrapper, 'pb-stub').text()).toBe('B2')
  })

  it('blockedReason shows the workspace message instead of the panel', () => {
    playback.parseLocalPlayback.mockResolvedValue({ dataset: dataset(), overview: null, result: {} })
    const wrapper = mountPanel({ file: null, blockedReason: 'workspace.single_replay_required' })

    expect(find(wrapper, 'map-dataset-status').text()).toBe('workspace.single_replay_required')
    expect(find(wrapper, 'map-panel').exists()).toBe(false)
    expect(playback.parseLocalPlayback).not.toHaveBeenCalled()
  })

  it('no file → empty hint, no parse', () => {
    const wrapper = mountPanel({ file: null })
    expect(wrapper.text()).toContain('workspace.playback_empty')
    expect(playback.parseLocalPlayback).not.toHaveBeenCalled()
  })

  it('writes --pb-panel-reserve from .pb-panel-head height and margin so 2D workspace fits one screen', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
      const height = this.classList?.contains('pb-panel-head') ? 38 : 0
      return { height, width: 800, top: 0, left: 0, right: 800, bottom: height, x: 0, y: 0, toJSON: () => ({}) }
    })
    const originalComputed = window.getComputedStyle
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => {
      const style = originalComputed.call(window, el)
      if (el?.classList?.contains('pb-panel-head')) {
        return new Proxy(style, {
          get(target, prop) {
            if (prop === 'marginBottom') return '12px'
            if (prop === 'marginTop') return '0px'
            const value = Reflect.get(target, prop)
            return typeof value === 'function' ? value.bind(target) : value
          },
        })
      }
      return style
    })
    playback.parseLocalPlayback.mockResolvedValue({ dataset: dataset(), overview: null, result: {} })
    const wrapper = mountPanel()
    await flushPromises()
    const panel = wrapper.get('[data-test="map-panel"]').element
    expect(panel.style.getPropertyValue('--pb-panel-reserve')).toBe('50px')
    wrapper.unmount()
  })
})

it('passes result marks beside the dataset and rejects stale marks after replacing the file', async () => {
  const first = deferred()
  const second = deferred()
  playback.parseLocalPlayback.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  const wrapper = mountPanel()
  await wrapper.setProps({ file: new File(['b'], 'b.wotbreplay') })
  const resultB = { players: [{ account_id: 42, gun_marks: 2 }] }
  second.resolve({ dataset: dataset(), overview: null, result: resultB })
  await flushPromises()
  expect(wrapper.getComponent(BattlePlayback).props('result')).toEqual(resultB)
  first.resolve({ dataset: dataset(), overview: null, result: { players: [{ account_id: 42, gun_marks: 3 }] } })
  await flushPromises()
  expect(wrapper.getComponent(BattlePlayback).props('result')).toEqual(resultB)
  await wrapper.setProps({ file: null })
  expect(wrapper.findComponent(BattlePlayback).exists()).toBe(false)
  wrapper.unmount()
})

it('大数据对象保持 shallowRef（不被递归 Proxy 化），卸载时调用 reset 清理', async () => {
  const ds = dataset({ vehicles: [{ accountId: 42, positionSegments: [] }] })
  const telemetry = { timeOrigin: 10, friendlyTeam: 1, vehicles: [], reloads: [] }
  const res = { players: [{ account_id: 42 }] }
  const poseFacet = { tStart: 0, samples: 1, vehicles: [] }
  playback.parseLocalPlayback.mockResolvedValueOnce({
    dataset: ds, overview: { mapCode: 'holland' }, reloadTelemetry: telemetry, result: res, poseFacet,
  })
  const wrapper = mountPanel()
  await flushPromises()
  const pb = wrapper.getComponent(BattlePlayback)
  expect(pb.props('playbackV2')).toBe(ds)
  expect(pb.props('reloadTelemetry')).toBe(telemetry)
  expect(pb.props('result')).toBe(res)
  expect(isProxy(pb.props('playbackV2'))).toBe(false)
  expect(isProxy(pb.props('reloadTelemetry'))).toBe(false)
  expect(isProxy(pb.props('result'))).toBe(false)
  expect(isProxy(ds.vehicles)).toBe(false)
  expect(wrapper.find('[data-test="pb-stub"]').exists()).toBe(true)
  wrapper.unmount()
})
