// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  installWorkspaceTestLifecycle, resetWorkspaceTestState, flushPromises, mountWorkspace,
  withBattles, viewerClocks, replayStateRef,
} from './ReplayWorkspace.test.harness.js'

installWorkspaceTestLifecycle()

describe('ReplayWorkspace 统一回放时钟交接', () => {
  beforeEach(() => {
    resetWorkspaceTestState()
  })

  it('2D/3D 切换共享进度：旧 pane 的 currentTime 交给新 pane 的 seek 通道', async () => {
    withBattles(1)
    const wrapper = mountWorkspace('playback')
    await flushPromises()
    viewerClocks['2d'] = { time: 42.5, playing: true, ready: true, startRaw: 30, speed: 2 }
    viewerClocks['3d'] = { time: 0, playing: false, ready: false, startRaw: 30, speed: 1 }
    await wrapper.get('[data-testid="viewer-mode-3d"]').trigger('click')
    await flushPromises()
    expect(wrapper.getComponent({ name: 'Replay3DPaneMock' }).props('pendingSeek')).toMatchObject({ sec: 72.5, playing: true, speed: 2 })
    viewerClocks['3d'] = { time: 77.25, playing: true, ready: true, startRaw: 30, speed: 2 }
    await wrapper.get('[data-testid="viewer-mode-2d"]').trigger('click')
    await flushPromises()
    expect(wrapper.getComponent({ name: 'BattlePlaybackPanelMock' }).props('seekRequest')).toMatchObject({ sec: 77.25, playing: true, speed: 2 })
    wrapper.unmount()
  })

  it('浏览器前进/后退切 2D/3D 也交接时钟（URL 来源，不反向 navigate）', async () => {
    withBattles(1)
    const navigate = vi.fn()
    const wrapper = mountWorkspace('playback', { navigate })
    await flushPromises()
    navigate.mockClear()
    viewerClocks['2d'] = { time: 10, playing: false, ready: true, startRaw: 30, speed: 1 }
    viewerClocks['3d'] = { time: 0, playing: false, ready: false, startRaw: 30, speed: 1 }
    await wrapper.setProps({ initialCapability: '3d' })
    await flushPromises()
    expect(wrapper.getComponent({ name: 'Replay3DPaneMock' }).props('pendingSeek')).toMatchObject({ sec: 40, playing: false, speed: 1 })
    viewerClocks['3d'] = { time: 70, playing: true, ready: true, startRaw: 30, speed: 2 }
    await wrapper.setProps({ initialCapability: 'playback' })
    await flushPromises()
    expect(wrapper.getComponent({ name: 'BattlePlaybackPanelMock' }).props('seekRequest')).toMatchObject({ sec: 70, playing: true, speed: 2 })
    expect(navigate).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('3D 未就绪（待开播，time=0）切回 2D 时不得重置 2D 进度', async () => {
    withBattles(1)
    const wrapper = mountWorkspace('playback')
    await flushPromises()
    viewerClocks['2d'] = { time: 30, playing: false, ready: true, startRaw: 30, speed: 1 }
    await wrapper.get('[data-testid="viewer-mode-3d"]').trigger('click')
    await flushPromises()
    viewerClocks['3d'] = { time: 0, playing: false, ready: false, startRaw: 30, speed: 1 }
    await wrapper.get('[data-testid="viewer-mode-2d"]').trigger('click')
    await flushPromises()
    expect(wrapper.getComponent({ name: 'BattlePlaybackPanelMock' }).props('seekRequest') ?? null).toBeNull()
    wrapper.unmount()
  })

  it('信息流行点击：原始事件时间在 2D 下换算成战斗相对秒', async () => {
    withBattles(1)
    const wrapper = mountWorkspace('playback')
    await flushPromises()
    viewerClocks['2d'].ready = true
    viewerClocks['2d'].startRaw = 30
    wrapper.getComponent({ name: 'ReplayEventStreamPaneMock' }).vm.$emit('seek', 60)
    await flushPromises()
    expect(wrapper.getComponent({ name: 'BattlePlaybackPanelMock' }).props('seekTo')).toBe(30)
    wrapper.unmount()
  })
})

describe('ReplayWorkspace 批次关键时刻', () => {
  beforeEach(resetWorkspaceTestState)

  function openFrom(wrapper, sourceId) {
    const data = wrapper.getComponent({ name: 'ReplayPageMock' })
    data.vm.$emit('open-key-moment', { sourceId, accountId: 123 })
  }

  function player(wrapper) {
    return wrapper.getComponent({ name: 'BattlePlaybackPanelMock' })
  }

  it('同名场次以 File 定位，忽略过期回执，通过浏览器返回恢复汇总和焦点', async () => {
    const navigate = vi.fn()
    const wrapper = mountWorkspace('data', { authenticated: false, attached: true, navigate })
    withBattles(2)
    const a = new File(['a'], 'same.wotbreplay'), b = new File(['b'], 'same.wotbreplay')
    replayStateRef.current.files.value = [a, b]
    await flushPromises()
    openFrom(wrapper, 'r0')
    await flushPromises()
    const first = player(wrapper).props('keyMomentRequest')
    expect(first.file).toBe(a)
    openFrom(wrapper, 'r1')
    await flushPromises()
    const last = player(wrapper).props('keyMomentRequest')
    expect(last).toMatchObject({ file: b, sourceId: 'r1', kind: 'death' })
    expect(last.id).toBeGreaterThan(first.id)
    player(wrapper).vm.$emit('key-moment-result', { request: first, status: 'located', timeSec: 80 })
    await flushPromises()
    expect(wrapper.find('[data-testid="key-moment-status"]').exists()).toBe(false)
    player(wrapper).vm.$emit('key-moment-result', { request: last, status: 'located', timeSec: 120 })
    await flushPromises()
    expect(wrapper.get('[data-testid="key-moment-status"]').attributes('data-time-sec')).toBe('120')
    expect(player(wrapper).props('keyMomentRequest')).toBeNull()
    expect(navigate.mock.calls).toEqual([['battle-playback']])
    await wrapper.setProps({ initialCapability: 'playback' })
    await wrapper.setProps({ initialCapability: 'data' })
    await flushPromises()
    expect(replayStateRef.current.dataViewMode.value).toBe('SUMMARY')
    expect(replayStateRef.current.currentTargetFile.value).toBe(b)
    expect(document.activeElement).toBe(wrapper.get('[data-test="data-pane"]').element)
    expect(wrapper.get('[data-test="data-pane"]').attributes('data-restored-source')).toBe('r1')
    expect(navigate.mock.calls).toEqual([['battle-playback']])
    wrapper.unmount()
  })

  it('保留原 File 的错误重试请求，无法定位才提供明确的从头播放', async () => {
    const wrapper = mountWorkspace()
    withBattles(2)
    await flushPromises()
    openFrom(wrapper, 'r1')
    await flushPromises()
    const request = player(wrapper).props('keyMomentRequest')
    player(wrapper).vm.$emit('key-moment-result', { request, status: 'error' })
    await flushPromises()
    expect(player(wrapper).props('keyMomentRequest')).toBe(request)
    expect(wrapper.find('[data-testid="key-moment-from-start"]').exists()).toBe(false)
    player(wrapper).vm.$emit('key-moment-result', { request, status: 'no-event' })
    await flushPromises()
    await wrapper.get('[data-testid="key-moment-from-start"]').trigger('click')
    const start = player(wrapper).props('keyMomentRequest')
    expect(start).toMatchObject({ file: request.file, kind: 'start', sourceId: 'r1' })
    expect(start.id).toBeGreaterThan(request.id)
    await wrapper.get('[data-testid="key-moment-return"]').trigger('click')
    await flushPromises()
    expect(replayStateRef.current.dataViewMode.value).toBe('SUMMARY')
    expect(player(wrapper).props('keyMomentRequest')).toBeNull()
    wrapper.unmount()
  })

  it('同批移除靠 File 找回改编号的触发行，整批替换取消旧请求及返回焦点', async () => {
    const wrapper = mountWorkspace()
    withBattles(3)
    await flushPromises()
    openFrom(wrapper, 'r1')
    await flushPromises()
    const request = player(wrapper).props('keyMomentRequest')
    const session = replayStateRef.current.session
    const batchRevision = session.batchRevision.value
    session.changeSelection(session.files.value.slice(1))
    session.commitReadyResult({
      ...session.resp.value,
      battles: session.resp.value.battles.slice(1).map((battle, i) => ({ ...battle, sourceId: 'r' + i })),
    })
    await flushPromises()
    expect(session.batchRevision.value).toBe(batchRevision)
    expect(session.currentTargetFile.value).toBe(request.file)
    expect(player(wrapper).props('keyMomentRequest')).toBeNull()
    await wrapper.get('[data-testid="key-moment-return"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-test="data-pane"]').attributes('data-restored-source')).toBe('r0')
    openFrom(wrapper, 'r1')
    await flushPromises()
    const obsolete = player(wrapper).props('keyMomentRequest')
    session.replaceSelection([new File(['replacement'], 'replacement.wotbreplay')])
    player(wrapper).vm.$emit('key-moment-result', { request: obsolete, status: 'located', timeSec: 5 })
    await flushPromises()
    expect(session.batchRevision.value).toBe(batchRevision + 1)
    expect(player(wrapper).props('keyMomentRequest')).toBeNull()
    expect(wrapper.find('[data-testid="key-moment-return"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
