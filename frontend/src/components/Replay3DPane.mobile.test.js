// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import {
  installPaneTestLifecycle, mountPane, mockWebGL, mkFile, flush, start, openDetailsViaScene,
  paneComponent, here, testState, fullscreenCalls,
  nextTick, readFileSync, resolve,
} from './Replay3DPane.test.harness.js'

const { canonical, playback, layout, connectivityState } = testState

installPaneTestLifecycle()

describe('Replay3DPane mobile / fullscreen / roster', () => {
  describe('手机竖屏：二级控件收进「显示」面板', () => {
    const roster = {
      team1: [{ eid: 1, team: 1, nick: 'A', tank: 'T', hp: 1, maxHp: 2, dead: false, followed: false }],
      team2: [], unknown: [],
    }

    it('紧凑档与宽档镜头都在控制条；两档都没有「打开名册」按钮', async () => {
      mockWebGL('webgl2')
      layout.compact = true
      layout.portrait = true
      const compactPane = mountPane()
      const compactStore = playback.api.store
      compactStore.hasData = true
      compactStore.roster = roster
      await nextTick()
      expect(compactPane.find('[data-testid="replay3d-camera"]').exists()).toBe(true)
      expect(compactPane.find('[data-test="pb-roster-entry"]').exists()).toBe(true)
      await compactPane.get('[data-testid="display-toggle"]').trigger('click')
      expect(compactPane.find('[data-testid="display-panel"] .dp-camera').exists()).toBe(false)
      expect(compactPane.find('[data-testid="disp-roster"]').exists()).toBe(true)
      compactPane.unmount()

      layout.compact = false
      layout.portrait = false
      const widePane = mountPane()
      const wideStore = playback.api.store
      wideStore.hasData = true
      wideStore.roster = roster
      await nextTick()
      expect(widePane.find('[data-test="pb-roster-entry"]').exists()).toBe(true)
      await widePane.get('[data-testid="display-toggle"]').trigger('click')
      expect(widePane.find('[data-testid="replay3d-camera"]').exists()).toBe(true)
      expect(widePane.find('[data-testid="roster-toggle-compact"]').exists()).toBe(false)
      expect(widePane.find('[data-testid="roster-toggle"]').exists()).toBe(false)
      widePane.unmount()
      layout.compact = false
    })

    it('紧凑档：面板可开、可关、可关掉即恢复无遮挡；开合不得重建场景或重置会话', async () => {
      mockWebGL('webgl2')
      layout.compact = true
      const wrapper = mountPane()
      await start(wrapper)
      const apiAfterStart = playback.api
      expect(wrapper.find('[data-testid="display-panel"]').exists()).toBe(false)

      await wrapper.get('[data-testid="display-toggle"]').trigger('click')
      await nextTick()
      const panel = wrapper.get('[data-testid="display-panel"]')
      expect(panel.exists()).toBe(true)
      expect(wrapper.get('[data-testid="display-close"]').exists()).toBe(true)
      expect(panel.element.firstElementChild?.getAttribute('data-testid')).toBe('display-close')
      expect(playback.api).toBe(apiAfterStart)
      expect(playback.init).toHaveBeenCalledTimes(1)
      expect(playback.api.reset).not.toHaveBeenCalled()

      await wrapper.get('[data-testid="display-close"]').trigger('click')
      await nextTick()
      expect(wrapper.find('[data-testid="display-panel"]').exists()).toBe(false)
      expect(playback.api).toBe(apiAfterStart)
      expect(playback.init).toHaveBeenCalledTimes(1)
      wrapper.unmount()
      layout.compact = false
    })

    it('紧凑档：俯视动作在控制条直接触发，走同一个 setCam（不新建移动端相机状态）', async () => {
      mockWebGL('webgl2')
      layout.compact = true
      layout.portrait = true
      const wrapper = mountPane()
      const store = playback.api.store
      store.hasData = true
      store.roster = roster
      await nextTick()
      store.cam = 'free'
      await nextTick()
      await wrapper.get('[data-testid="replay3d-top-view"]').trigger('click')
      expect(playback.api.setCam).toHaveBeenLastCalledWith('top-view')
      wrapper.unmount()
      layout.portrait = false
    })

    it('手机横屏：镜头行常驻控制条，不被收进 Display，且不新建第二份相机状态', async () => {
      mockWebGL('webgl2')
      layout.compact = true
      const wrapper = mountPane()
      const store = playback.api.store
      store.hasData = true
      store.roster = roster
      await nextTick()
      expect(wrapper.get('[data-testid="replay3d-root"]').classes()).toContain('compact-bar')
      expect(wrapper.find('.controls [data-testid="replay3d-camera"]').exists()).toBe(true)
      expect(wrapper.find('.controls .controls-content > .tool-row').exists()).toBe(true)
      expect(wrapper.get('[data-testid="replay3d-drawing-entry"]').element.parentElement.classList.contains('tool-row')).toBe(true)
      await wrapper.get('[data-testid="display-toggle"]').trigger('click')
      expect(wrapper.find('[data-testid="display-panel"] [data-testid="replay3d-camera"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="display-panel"] [data-testid="replay3d-drawing-entry"]').exists()).toBe(false)
      expect(wrapper.get('[data-testid="replay3d-toolrow"] label').text()).toContain('agentReplay.glb')
      store.cam = 'free'
      await nextTick()
      await wrapper.get('[data-testid="replay3d-top-view"]').trigger('click')
      expect(playback.api.setCam).toHaveBeenLastCalledWith('top-view')
      wrapper.unmount()
      layout.compact = false
    })

    it('紧凑档：画质是只读徽标，与工具条共用同一个 qualityBadge 来源', async () => {
      mockWebGL('webgl2')
      layout.compact = true
      const wrapper = mountPane()
      const { store } = playback.api
      store.hasData = true
      await nextTick()
      await wrapper.get('[data-testid="display-toggle"]').trigger('click')
      await nextTick()
      const badge = wrapper.get('[data-testid="display-panel"] .dp-quality')
      expect(badge.text().length).toBeGreaterThan(0)
      wrapper.unmount()
      layout.compact = false
    })
  })

  describe('3D 全屏（与 2D 同语义）', () => {
    const withRequestFullscreen = (available, fn) => {
      fullscreenCalls.request = 0
      Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true })
      const proto = Object.getPrototypeOf(document.createElement('div'))
      const saved = Object.getOwnPropertyDescriptor(proto, 'requestFullscreen')
      if (available) {
        Object.defineProperty(proto, 'requestFullscreen', {
          value: function requestFullscreen() {
            fullscreenCalls.request++
            Object.defineProperty(document, 'fullscreenElement', { value: this, configurable: true })
            document.dispatchEvent(new Event('fullscreenchange'))
            return Promise.resolve()
          },
          configurable: true, writable: true,
        })
      } else {
        Object.defineProperty(proto, 'requestFullscreen', { value: undefined, configurable: true, writable: true })
      }
      return Promise.resolve()
        .then(fn)
        .finally(() => {
          if (saved) Object.defineProperty(proto, 'requestFullscreen', saved)
          else delete proto.requestFullscreen
        })
    }

    it('全屏是主操作：常驻在传输控件行里，不在「显示」面板内（一键直达）', async () => {
      await withRequestFullscreen(true, async () => {
        mockWebGL('webgl2')
        const wrapper = mountPane()
        const { store } = playback.api
        store.hasData = true
        await nextTick()
        const btn = wrapper.get('[data-testid="playback-fullscreen"]')
        await wrapper.get('[data-testid="display-toggle"]').trigger('click')
        expect(wrapper.get('[data-testid="display-panel"]').element.contains(btn.element)).toBe(false)
        expect(btn.attributes('aria-pressed')).toBe('false')
        wrapper.unmount()
      })
    })

    describe('全屏能力探测（控件确实渲染后才断言）', () => {
      const mountReady = async () => {
        mockWebGL('webgl2')
        const wrapper = mountPane()
        playback.api.store.hasData = true
        await nextTick()
        return wrapper
      }

      it('requestFullscreen 可用 → 控件渲染且全屏动作存在', async () => {
        await withRequestFullscreen(true, async () => {
          const wrapper = await mountReady()
          expect(wrapper.find('[data-test="pb-controls"]').exists()).toBe(true)
          expect(wrapper.find('[data-test="pb-play"]').exists()).toBe(true)
          expect(wrapper.find('[data-testid="playback-fullscreen"]').exists()).toBe(true)
          wrapper.unmount()
        })
      })

      it('requestFullscreen 不可用 → 控件照常渲染，但全屏动作不存在（不画假按钮）', async () => {
        await withRequestFullscreen(false, async () => {
          const wrapper = await mountReady()
          expect(wrapper.find('[data-test="pb-controls"]').exists()).toBe(true)
          expect(wrapper.find('[data-test="pb-play"]').exists()).toBe(true)
          expect(wrapper.find('[data-testid="playback-fullscreen"]').exists()).toBe(false)
          wrapper.unmount()
        })
      })

      it('能力在挂载后可用时也会出现（computed 跟随 target）', async () => {
        await withRequestFullscreen(false, async () => {
          const wrapper = await mountReady()
          expect(wrapper.find('[data-testid="playback-fullscreen"]').exists()).toBe(false)
          const proto = Object.getPrototypeOf(document.createElement('div'))
          Object.defineProperty(proto, 'requestFullscreen', {
            value: function requestFullscreen() { return Promise.resolve() },
            configurable: true, writable: true,
          })
          const remounted = await mountReady()
          expect(remounted.find('[data-testid="playback-fullscreen"]').exists()).toBe(true)
          wrapper.unmount()
          remounted.unmount()
        })
      })
    })

    it('进入 / 退出全屏不重建场景、不重解析、不重置时间·倍速·相机·偏好', async () => {
      await withRequestFullscreen(true, async () => {
        mockWebGL('webgl2')
        const wrapper = mountPane()
        await start(wrapper)
        const api = playback.api
        const { store } = api
        store.hasData = true
        store.time = 42
        store.speed = 4
        store.cam = 'follow'
        const rootEl = wrapper.get('.pb-root').element
        Object.defineProperty(document, 'exitFullscreen', {
          configurable: true,
          value: vi.fn(() => {
            Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true })
            document.dispatchEvent(new Event('fullscreenchange'))
            return Promise.resolve()
          }),
        })
        await nextTick()
        const initCallsBefore = playback.init.mock.calls.length
        const loadCallsBefore = api.loadData.mock.calls.length
        await wrapper.get('[data-testid="playback-fullscreen"]').trigger('click')
        await nextTick()
        expect(fullscreenCalls.request).toBe(1)
        expect(wrapper.get('[data-testid="playback-fullscreen"]').attributes('aria-pressed')).toBe('true')
        expect(playback.init.mock.calls.length).toBe(initCallsBefore)
        expect(api.reset).not.toHaveBeenCalled()
        expect(api.loadData.mock.calls.length).toBe(loadCallsBefore)
        expect(store.time).toBe(42)
        expect(store.speed).toBe(4)
        expect(store.cam).toBe('follow')
        await wrapper.get('[data-testid="playback-fullscreen"]').trigger('click')
        await nextTick()
        expect(wrapper.get('[data-testid="playback-fullscreen"]').attributes('aria-pressed')).toBe('false')
        expect(playback.init.mock.calls.length).toBe(initCallsBefore)
        expect(store.time).toBe(42)
        expect(store.speed).toBe(4)
        expect(store.cam).toBe('follow')
        wrapper.unmount()
        Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true })
      })
    })

    it('Android 手机 App 自动全屏：已开播且有数据才进入一次；退出后不重入，会话与相机不变，新事件才再进入', async () => {
      await withRequestFullscreen(true, async () => {
        mockWebGL('webgl2')
        const wrapper = mountPane({ autoFullscreenToken: 1 })
        const { store } = playback.api
        await flush()
        expect(fullscreenCalls.request).toBe(0)
        await start(wrapper)
        store.time = 42
        store.speed = 4
        store.cam = 'follow'
        Object.defineProperty(document, 'exitFullscreen', {
          configurable: true,
          value: vi.fn(() => {
            Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true })
            document.dispatchEvent(new Event('fullscreenchange'))
            return Promise.resolve()
          }),
        })
        store.hasData = true
        await flush()
        expect(fullscreenCalls.request).toBe(1)
        const initCalls = playback.init.mock.calls.length
        const loadCalls = playback.api.loadData.mock.calls.length
        await document.exitFullscreen()
        await flush()
        expect(wrapper.get('[data-testid="playback-fullscreen"]').attributes('aria-pressed')).toBe('false')
        expect(playback.init.mock.calls.length).toBe(initCalls)
        expect(playback.api.loadData.mock.calls.length).toBe(loadCalls)
        expect(playback.api.reset).not.toHaveBeenCalled()
        expect([store.time, store.speed, store.cam]).toEqual([42, 4, 'follow'])
        expect(fullscreenCalls.request).toBe(1)
        await wrapper.setProps({ autoFullscreenToken: 2 })
        await flush()
        expect(fullscreenCalls.request).toBe(2)
        wrapper.unmount()
        Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true })
      })
    })

    it('外部退出全屏（ESC / 系统手势）后状态同步回 false', async () => {
      await withRequestFullscreen(true, async () => {
        mockWebGL('webgl2')
        const wrapper = mountPane()
        playback.api.store.hasData = true
        await nextTick()
        await wrapper.get('[data-testid="playback-fullscreen"]').trigger('click')
        await nextTick()
        expect(wrapper.get('[data-testid="playback-fullscreen"]').attributes('aria-pressed')).toBe('true')
        Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true })
        document.dispatchEvent(new Event('fullscreenchange'))
        await nextTick()
        expect(wrapper.get('[data-testid="playback-fullscreen"]').attributes('aria-pressed')).toBe('false')
        wrapper.unmount()
      })
    })

    it('全屏入口三态：竖屏浮动、横屏内联、隐藏 UI 只有一个可达入口', async () => {
      await withRequestFullscreen(true, async () => {
        const mountAt = async ({ compact, portrait }) => {
          layout.compact = compact
          layout.portrait = portrait
          mockWebGL('webgl2')
          const wrapper = mountPane()
          playback.api.store.hasData = true
          await nextTick()
          return wrapper
        }
        let wrapper = await mountAt({ compact: true, portrait: true })
        let entries = () => wrapper.findAll('[data-test="pb-fullscreen"]')
        expect(entries()).toHaveLength(1)
        expect(entries()[0].classes()).toContain('floating')
        expect(wrapper.find('.controls [data-test="pb-fullscreen"]').exists()).toBe(false)
        wrapper.unmount()
        wrapper = await mountAt({ compact: true, portrait: false })
        entries = () => wrapper.findAll('[data-test="pb-fullscreen"]')
        expect(entries()).toHaveLength(1)
        expect(entries()[0].classes()).not.toContain('floating')
        expect(wrapper.find('.controls [data-test="pb-fullscreen"]').exists()).toBe(true)
        await wrapper.get('[data-testid="display-toggle"]').trigger('click')
        await wrapper.get('[data-testid="hide-all-ui"]').trigger('click')
        await nextTick()
        expect(entries()).toHaveLength(1)
        expect(entries()[0].classes()).toContain('floating')
        expect(wrapper.find('.controls [data-test="pb-fullscreen"]').exists()).toBe(false)
        await wrapper.get('[data-testid="show-all-ui"]').trigger('click')
        await nextTick()
        expect(entries()).toHaveLength(1)
        expect(entries()[0].classes()).not.toContain('floating')
        expect(wrapper.find('.controls [data-test="pb-fullscreen"]').exists()).toBe(true)
        wrapper.unmount()
        wrapper = await mountAt({ compact: false, portrait: false })
        entries = () => wrapper.findAll('[data-test="pb-fullscreen"]')
        expect(entries()).toHaveLength(1)
        expect(entries()[0].classes()).not.toContain('floating')
        expect(wrapper.find('.controls [data-test="pb-fullscreen"]').exists()).toBe(true)
        wrapper.unmount()
        layout.compact = false
        layout.portrait = false
      })
    })

    it('桌面矮工作台：进入全屏不切换控制条档位，工具栏内容保持一致', async () => {
      await withRequestFullscreen(true, async () => {
        const height = vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(640)
        mockWebGL('webgl2')
        const wrapper = mountPane()
        playback.api.store.hasData = true
        await flush()
        const root = wrapper.get('[data-testid="replay3d-root"]')
        expect(root.classes()).toContain('compact-bar')
        expect(wrapper.find('.controls [data-testid="replay3d-camera"]').exists()).toBe(true)
        expect(wrapper.find('[data-testid="display-panel"] [data-testid="replay3d-camera"]').exists()).toBe(false)
        await wrapper.get('[data-test="pb-fullscreen"]').trigger('click')
        await flush()
        height.mockReturnValue(900)
        window.dispatchEvent(new Event('resize'))
        await flush()
        expect(document.fullscreenElement).not.toBeNull()
        expect(root.classes()).toContain('compact-bar')
        expect(wrapper.find('.controls [data-testid="replay3d-camera"]').exists()).toBe(true)
        expect(wrapper.find('[data-testid="display-panel"] [data-testid="replay3d-camera"]').exists()).toBe(false)
        expect(wrapper.get('[data-testid="replay3d-drawing-entry"]').element.parentElement.classList.contains('tool-row')).toBe(true)
        wrapper.unmount()
      })
    })

    it('手机横屏：只有全屏且远近滑块显示时根节点才带 scene-dist-edge（给滑块让列），切回跟随或退出全屏即恢复', async () => {
      await withRequestFullscreen(true, async () => {
        mockWebGL('webgl2')
        layout.compact = true
        layout.portrait = false
        // 让列宽取滑块实测宽度而不是写死值：不同语言标签会改变滑块宽度。
        const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
          const width = this?.classList?.contains('scene-dist') ? 52 : 0
          return { width, height: 0, top: 0, left: 0, right: width, bottom: 0, x: 0, y: 0, toJSON: () => ({}) }
        })
        const wrapper = mountPane()
        const store = playback.api.store
        store.hasData = true
        store.cam = 'free'
        store.roster = {
          team1: [{ eid: 1, team: 1, nick: 'A', tank: 'T', hp: 1, maxHp: 2, dead: false, followed: false }],
          team2: [], unknown: [],
        }
        await flush()
        const root = wrapper.get('[data-testid="replay3d-root"]')
        expect(root.attributes('style')).toContain('--pb-scene-dist-width: 52px')
        // 非全屏：滑块显示也不改变名册/HUD 边距
        expect(root.classes()).not.toContain('scene-dist-edge')
        await wrapper.get('[data-test="pb-fullscreen"]').trigger('click')
        await flush()
        expect(document.fullscreenElement).not.toBeNull()
        expect(root.classes()).toContain('scene-dist-edge')
        store.cam = 'top'
        await flush()
        expect(root.classes()).toContain('scene-dist-edge')
        // 滑块不显示的镜头：名册恢复默认边距
        store.cam = 'follow'
        await flush()
        expect(root.classes()).not.toContain('scene-dist-edge')
        expect(root.attributes('style')).not.toContain('--pb-scene-dist-width')
        wrapper.unmount()
        rect.mockRestore()
        layout.compact = false
      })
    })
  })

  describe('名册：无嵌套滚动 + 行点击语义', () => {
    const roster = {
      team1: [
        { eid: 11, team: 1, nick: 'Alpha', tank: 'Kranvagn', hp: 1800, maxHp: 1950, dead: false, followed: false, color: 'c1' },
        { eid: 12, team: 1, nick: 'Bravo', tank: 'E 75', hp: 0, maxHp: 1900, dead: true, followed: false, color: 'c1' },
      ],
      team2: [{ eid: 21, team: 2, nick: 'Enemy', tank: 'T-62A', hp: 900, maxHp: 2000, dead: false, followed: true, color: 'c2' }],
      unknown: [],
    }

    it('队面板不得是独立滚动容器（常规名册必须一屏看全）', () => {
      const paneVue = readFileSync(resolve(here, 'Replay3DPane.vue'), 'utf8')
      const activeCss = /<style\s+scoped\s+src="\.\/([^"]+\.css)"\s*(?:\/>|><\/style>)/.exec(paneVue)?.[1]
      expect(activeCss).toBeTruthy()
      const paneCss = readFileSync(resolve(here, activeCss), 'utf8')

      const laneBlock = /^\.team-lane \{([^}]*)\}/m.exec(paneCss)?.[1]
      expect(laneBlock).toBeTruthy()
      expect(laneBlock).not.toContain('overflow')

      const rosterVue = readFileSync(resolve(here, 'PlaybackRoster.vue'), 'utf8')
      const rosterBlock = /^\.pb-roster \{([^}]*)\}/m.exec(rosterVue)?.[1]
      expect(rosterBlock).toBeTruthy()
      expect(rosterBlock).not.toContain('overflow')

      const teamBlock = /^\.pb-roster-team \{([^}]*)\}/m.exec(rosterVue)?.[1]
      expect(teamBlock).toBeTruthy()
      expect(teamBlock).not.toContain('overflow')

      expect(paneCss + rosterVue).not.toMatch(/\.roster-surface\.transient|rosterTransient|rosterConstrained/)
    })

    it('点一行 = 跟随该玩家坦克 + 高亮，不再打开详情窗（2026-10-05 需求）', async () => {
      mockWebGL('webgl2')
      const wrapper = mountPane()
      const api = playback.api
      api.store.hasData = true
      api.store.roster = roster
      await nextTick()
      const rows = wrapper.findAll('.team-lane .pl')
      expect(rows.length).toBe(3)
      await rows[0].trigger('click')
      expect(api.setFollow).toHaveBeenCalledExactlyOnceWith(11)
      expect(rows[0].classes()).toContain('selected')
      expect(wrapper.find('[data-testid="replay3d-details"]').exists()).toBe(false)
      const enemyRow = wrapper.findAll('.team-lane .pl').find((r) => r.text().includes('Enemy'))
      await enemyRow.trigger('click')
      expect(api.setFollow).toHaveBeenLastCalledWith(21)
      expect(wrapper.find('[data-testid="replay3d-details"]').exists()).toBe(false)
      wrapper.unmount()
    })

    it('scene selection opens shared details and follows; Top/Free preserve selection', async () => {
      mockWebGL('webgl2')
      const wrapper = mountPane()
      const api = playback.api
      api.store.hasData = true
      api.store.roster = roster
      await nextTick()
      const onVehicleSelect = playback.init.mock.calls.at(-1)[3].onVehicleSelect
      onVehicleSelect(11)
      await nextTick()
      expect(wrapper.get('[data-test="pb-sb-player"]').text()).toBe('Alpha')
      expect(api.setFollow).toHaveBeenCalledExactlyOnceWith(11)
      expect(wrapper.find('[data-testid="display-panel"]').exists()).toBe(false)
      api.store.cam = 'free'
      await nextTick()
      await wrapper.get('[data-testid="replay3d-top-view"]').trigger('click')
      expect(api.setCam).toHaveBeenLastCalledWith('top-view')
      api.store.cam = 'free'
      await nextTick()
      expect(wrapper.get('[data-testid="replay3d-camera"] [data-value="free"]').attributes('aria-checked')).toBe('true')
      expect(wrapper.get('[data-test="pb-sb-player"]').text()).toBe('Alpha')
      expect(wrapper.find('[data-testid="replay3d-camera"] [data-value="follow"]').exists()).toBe(false)
      onVehicleSelect(21)
      await nextTick()
      expect(api.setFollow).toHaveBeenLastCalledWith(21)
      expect(wrapper.get('[data-test="pb-sb-player"]').text()).toBe('Enemy')
      api.store.cam = 'follow'
      await nextTick()
      const free = wrapper.get('[data-testid="replay3d-camera"] [data-value="free"]')
      expect(free.attributes('aria-checked')).toBe('true')
      await free.trigger('click')
      expect(api.setCam).toHaveBeenLastCalledWith('free')
      onVehicleSelect(null)
      await nextTick()
      expect(wrapper.find('[data-testid="replay3d-details"]').exists()).toBe(false)
      expect(api.setFollow).toHaveBeenCalledTimes(2)
      wrapper.unmount()
    })

    it('场景点选带真实事件时按点击原点定详情落位（不抛错、不误判左右）', async () => {
      mockWebGL('webgl2')
      const wrapper = mountPane()
      const api = playback.api
      api.store.hasData = true
      api.store.roster = roster
      await nextTick()
      const onVehicleSelect = playback.init.mock.calls.at(-1)[3].onVehicleSelect
      const root = wrapper.get('[data-testid="replay3d-root"]').element
      const canvas = document.createElement('canvas')
      root.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 600, right: 1000, bottom: 600 })
      onVehicleSelect(21, { target: canvas, clientX: 900 })
      await nextTick()
      expect(wrapper.get('[data-test="pb-sb-player"]').text()).toBe('Enemy')
      expect(wrapper.find('[data-testid="replay3d-details"]').exists()).toBe(true)
      onVehicleSelect(11, { target: canvas, clientX: 40 })
      await nextTick()
      expect(wrapper.get('[data-test="pb-sb-player"]').text()).toBe('Alpha')
      wrapper.unmount()
    })

    it('手机横屏：默认收纳名册（舞台优先），点击传输条名册按钮展开/收起会话态车道且不改写持久化偏好', async () => {
      layout.compact = true
      layout.portrait = false
      mockWebGL('webgl2')
      const wrapper = mountPane()
      await start(wrapper)
      const api = playback.api
      api.store.roster = roster
      await nextTick()
      const root = wrapper.get('.pb-root')
      const entry = () => wrapper.get('[data-test="pb-roster-entry"]')
      expect(root.classes()).toContain('phone-form')
      expect(root.classes()).not.toContain('roster-side')
      expect(root.classes()).not.toContain('portrait-flow')
      expect(wrapper.find('.roster-surface').exists()).toBe(false)
      expect(entry().attributes('aria-pressed')).toBe('false')

      await entry().trigger('click')
      await nextTick()
      expect(root.classes()).toEqual(expect.arrayContaining(['phone-form', 'roster-side']))
      expect(entry().attributes('aria-pressed')).toBe('true')
      expect(wrapper.get('[data-testid="replay3d-lane-left"]').find('.team1').exists()).toBe(true)
      expect(wrapper.get('[data-testid="replay3d-lane-right"]').find('.team2').exists()).toBe(true)
      expect(wrapper.get('.roster-surface').isVisible()).toBe(true)
      const row = wrapper.get('[data-testid="replay3d-lane-left"] .pl')
      expect(wrapper.get('[data-testid="replay3d-lane-left"] [data-test="pb-shell-roster"]').classes()).toContain('pb-roster-compact')
      expect(row.get('[data-test="pb-roster-tank"]').text()).toBe('Kranvagn')
      expect(row.get('[data-test="roster-hp"]').attributes('aria-label')).toBe('1800 / 1950')
      expect(wrapper.find('.controls').exists()).toBe(true)

      await entry().trigger('click')
      await nextTick()
      expect(wrapper.find('.roster-surface').exists()).toBe(false)
      expect(root.classes()).not.toContain('roster-side')
      await wrapper.get('[data-testid="display-toggle"]').trigger('click')
      await nextTick()
      expect(wrapper.get('[data-testid="disp-roster"]').element.checked).toBe(true)

      // 视口从手机横屏切到桌面：会话态重置为默认展开
      layout.compact = false
      await flush()
      expect(wrapper.find('.roster-surface').exists()).toBe(true)
      expect(root.classes()).toContain('roster-side')
      // 切回手机横屏：会话态重置为默认收纳
      layout.compact = true
      await flush()
      expect(wrapper.find('.roster-surface').exists()).toBe(false)
      expect(root.classes()).not.toContain('roster-side')

      wrapper.unmount()
      layout.compact = false
    })

    it('手机竖屏：移除页面流直出名册，经传输条按钮打开共享对话框；选车跟随并自动关闭，状态变化自动收起', async () => {
      layout.compact = true
      layout.portrait = true
      mockWebGL('webgl2')
      const wrapper = mountPane()
      await start(wrapper)
      const api = playback.api
      api.store.roster = roster
      await nextTick()
      const root = wrapper.get('.pb-root')
      const entry = () => wrapper.get('[data-test="pb-roster-entry"]')
      const dialog = () => document.body.querySelector('[data-test="pb-roster-dialog"]')
      expect(root.classes()).toContain('portrait-flow')
      expect(root.classes()).not.toContain('roster-side')
      expect(wrapper.find('.roster-surface').exists()).toBe(false)
      expect(entry().attributes('aria-haspopup')).toBe('dialog')
      expect(entry().attributes('aria-expanded')).toBe('false')
      expect(entry().attributes('aria-pressed')).toBeUndefined()
      expect(dialog()).toBeNull()

      await entry().trigger('click')
      await flush()
      expect(entry().attributes('aria-expanded')).toBe('true')
      expect(dialog()).not.toBeNull()
      const rows = [...dialog().querySelectorAll('.pl')]
      expect(rows).toHaveLength(3)
      expect(rows[0].querySelector('[data-test="pb-roster-tank"]').textContent).toBe('Kranvagn')
      expect(rows[0].querySelector('[data-test="roster-hp"]').getAttribute('aria-label')).toBe('1800 / 1950')
      const shellRoster = dialog().querySelector('[data-test="pb-shell-roster"]')
      expect(shellRoster.classList.contains('pb-roster-compact')).toBe(false)
      expect(shellRoster.classList.contains('pb-roster-fill')).toBe(false)

      // 竖屏对话框内选车：触发 3D 跟随并关闭对话框，不打开详情
      rows[0].click()
      await flush()
      expect(api.setFollow).toHaveBeenCalledExactlyOnceWith(11)
      expect(dialog()).toBeNull()
      expect(wrapper.find('[data-testid="replay3d-details"]').exists()).toBe(false)

      // 控制条折叠 / 切走能力 / 隐藏 UI / 切横屏均自动关闭竖屏对话框
      await entry().trigger('click')
      await flush()
      expect(dialog()).not.toBeNull()
      await wrapper.get('[data-testid="replay3d-controls-toggle"]').trigger('click')
      await flush()
      expect(dialog()).toBeNull()
      await wrapper.get('[data-testid="replay3d-controls-toggle"]').trigger('click')
      await flush()

      await entry().trigger('click')
      await flush()
      expect(dialog()).not.toBeNull()
      await wrapper.setProps({ active: false })
      await flush()
      expect(dialog()).toBeNull()
      await wrapper.setProps({ active: true })
      await flush()

      await entry().trigger('click')
      await flush()
      expect(dialog()).not.toBeNull()
      layout.portrait = false
      await flush()
      expect(dialog()).toBeNull()
      layout.portrait = true
      await flush()

      await openDetailsViaScene(roster.team1[0].eid)
      const details = wrapper.get('[data-testid="replay3d-details"]')
      expect(details.attributes('data-presentation')).toBe('inline')
      expect(details.find('[data-test="pb-sb-drag"]').exists()).toBe(false)
      wrapper.unmount()
      layout.compact = false
      layout.portrait = false
    })

    it('名册关闭（uiPrefs.showRoster=false）：两条车道与传输条入口消失；数据、选中、详情、跟随与播放都保留', async () => {
      layout.compact = true
      mockWebGL('webgl2')
      const wrapper = mountPane()
      await start(wrapper)
      const api = playback.api
      api.store.roster = roster
      api.store.time = 45
      await nextTick()
      await wrapper.get('[data-test="pb-roster-entry"]').trigger('click')
      await nextTick()
      expect(wrapper.find('.roster-surface').exists()).toBe(true)
      playback.init.mock.calls.at(-1)[3].onVehicleSelect(11)
      await nextTick()
      await wrapper.get('[data-testid="display-toggle"]').trigger('click')
      await wrapper.get('[data-testid="disp-roster"]').setValue(false)
      expect(wrapper.find('.roster-surface').exists()).toBe(false)
      expect(wrapper.find('[data-test="pb-roster-entry"]').exists()).toBe(false)
      expect(wrapper.get('.pb-root').classes()).not.toContain('roster-side')
      expect(wrapper.get('[data-test="pb-sb-player"]').text()).toBe('Alpha')
      expect(api.store.roster).toEqual(roster)
      expect(api.store.time).toBe(45)
      expect(api.setFollow).toHaveBeenCalledExactlyOnceWith(11)
      await wrapper.get('[data-testid="disp-roster"]').setValue(true)
      expect(wrapper.find('[data-test="pb-roster-entry"]').exists()).toBe(true)
      expect(wrapper.get('[data-testid="replay3d-lane-left"] .pl').classes()).toContain('selected')
      expect(api.loadData).toHaveBeenCalledTimes(1)
      expect(playback.init).toHaveBeenCalledTimes(1)
      wrapper.unmount()
      layout.compact = false
    })

    it('详情 × 只关详情：选中保留、跟随 / 相机 / 时间不动；再点同一台或另一台重新打开同一个窗', async () => {
      mockWebGL('webgl2')
      const wrapper = mountPane()
      const api = playback.api
      api.store.hasData = true
      api.store.roster = roster
      api.store.time = 30
      await nextTick()
      const rowOf = (nick) => wrapper.findAll('.team-lane .pl').find((r) => r.text().includes(nick))
      await openDetailsViaScene(11)
      expect(wrapper.get('[data-test="pb-sb-player"]').text()).toBe('Alpha')
      await wrapper.get('[data-test="pb-sb-close"]').trigger('click')
      expect(wrapper.find('[data-testid="replay3d-details"]').exists()).toBe(false)
      expect(api.setFollow).toHaveBeenCalledExactlyOnceWith(11)
      expect(api.setCam).not.toHaveBeenCalled()
      expect(api.store.time).toBe(30)
      expect(wrapper.find('[data-testid="replay3d-lane-right"]').exists()).toBe(true)
      await openDetailsViaScene(11)
      expect(wrapper.findAll('[data-testid="replay3d-details"]')).toHaveLength(1)
      await openDetailsViaScene(21)
      expect(wrapper.findAll('[data-testid="replay3d-details"]')).toHaveLength(1)
      expect(wrapper.get('[data-test="pb-sb-player"]').text()).toBe('Enemy')
      expect(wrapper.find('[data-testid="replay3d-lane-right"]').exists()).toBe(true)
      expect(rowOf('Enemy').classes()).toContain('followed')
      expect(rowOf('Alpha').classes()).not.toContain('selected')
      wrapper.unmount()
    })

    it('selected 与 followed 是彼此独立的状态（可分别成立）', async () => {
      mockWebGL('webgl2')
      const wrapper = mountPane()
      const api = playback.api
      api.store.hasData = true
      api.store.roster = roster
      await nextTick()
      const rows = wrapper.findAll('.team-lane .pl')
      const enemy = rows.find((r) => r.text().includes('Enemy'))
      expect(enemy.classes()).toContain('followed')
      expect(enemy.classes()).not.toContain('selected')
      await rows[0].trigger('click')
      expect(rows[0].classes()).toContain('selected')
      expect(enemy.classes()).toContain('followed')
      wrapper.unmount()
    })

    it('详情面可关闭，且阵亡行显示击毁状态', async () => {
      mockWebGL('webgl2')
      const wrapper = mountPane()
      const api = playback.api
      api.store.hasData = true
      api.store.roster = roster
      await nextTick()
      await openDetailsViaScene(roster.team1[1].eid)
      expect(wrapper.get('[data-test="pb-sb-state"]').text()).toBe('recon.map.playback.state_destroyed')
      await wrapper.get('[data-test="pb-sb-close"]').trigger('click')
      expect(wrapper.find('[data-testid="replay3d-details"]').exists()).toBe(false)
      wrapper.unmount()
    })
  })

  it('H closes an open Display panel and preserves the result for UI restoration', async () => {    mockWebGL('webgl2')
    const wrapper = mountPane()
    await start(wrapper)
    const { store } = playback.api
    store.banner = { outcome: 'win' }
    await nextTick()
    expect(wrapper.get('.banner').text()).toBe('agentReplay.banner_win')
    await wrapper.get('[data-testid="display-toggle"]').trigger('click')
    expect(wrapper.find('[data-testid="display-panel"]').exists()).toBe(true)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true }))
    await nextTick()
    expect(wrapper.find('[data-testid="display-panel"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="show-all-ui"]').exists()).toBe(true)
    expect(wrapper.find('.banner').exists()).toBe(false)
    expect(store.banner).toEqual({ outcome: 'win' })

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'H', bubbles: true }))
    await nextTick()
    expect(wrapper.find('[data-testid="show-all-ui"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="display-panel"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="display-toggle"]').attributes('aria-expanded')).toBe('false')
    expect(wrapper.get('.banner').text()).toBe('agentReplay.banner_win')
    wrapper.unmount()
  })

  it('timeline ticks render from the facet and `,`/`.`/digits seek-jump and ride', async () => {
    mockWebGL('webgl2')
    const wrapper = mountPane({ showEventMarkers: true })
    await start(wrapper)
    const { store } = playback.api
    store.hasData = true
    Object.assign(store, { startTime: 45, duration: 145, time: 110, friendlyTeam: 1, cam: 'follow' })
    store.roster = {
      team1: [
        { eid: 11, accountId: 11, team: 1, nick: 'A1', tank: 'T' },
        { eid: 12, accountId: 12, team: 1, nick: 'A2', tank: 'T' },
      ],
      team2: [{ eid: 21, accountId: 21, team: 2, nick: 'E1', tank: 'T' }],
      unknown: [],
    }
    const workspaceState = wrapper.props('playbackSession').getState(wrapper.props('file'))
    workspaceState.scenePlayback = {
      shots: [
        { t_fire: 50, shooter_eid: 11, is_author: true },
        { t_fire: 100, shooter_eid: 21, is_author: false },
        { t_fire: 120, shooter_eid: 12, is_author: false },
      ],
      kills: [{ t: 118, killer_eid: 11, victim_eid: 21, cause: 0 }],
    }
    await flush()
    expect(wrapper.findAll('.pb-tick-shot')).toHaveLength(3)
    expect(wrapper.findAll('.pb-tick-shot-highlight')).toHaveLength(1)
    expect(wrapper.findAll('.pb-tick-kill')).toHaveLength(1)

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Period', key: '.', bubbles: true }))
    await nextTick()
    expect(playback.api.seekTime).toHaveBeenLastCalledWith(119.95)
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Comma', key: ',', bubbles: true }))
    await nextTick()
    expect(playback.api.seekTime).toHaveBeenLastCalledWith(99.95)

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit2', key: '2', bubbles: true }))
    await nextTick()
    expect(playback.api.setFollow).toHaveBeenLastCalledWith(12)
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit1', key: '1', shiftKey: true, bubbles: true }))
    await nextTick()
    expect(playback.api.setFollow).toHaveBeenLastCalledWith(21)

    store.cam = 'free'
    await nextTick()
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit1', key: '1', bubbles: true }))
    await nextTick()
    expect(playback.api.setFollow).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })

  it('dismisses a degraded asset notice without clearing the scene state and re-arms on the next load', async () => {
    mockWebGL('webgl2')
    const wrapper = mountPane()
    const { store } = playback.api
    store.hasData = true
    store.assetDegraded = true
    await nextTick()
    await wrapper.get('[data-testid="scene3d-asset-degraded-dismiss"]').trigger('click')
    expect(wrapper.find('[data-testid="scene3d-asset-degraded"]').exists()).toBe(false)
    expect(store.assetDegraded).toBe(true)
    store.loading = true
    store.hasData = false
    await nextTick()
    store.loading = false
    store.hasData = true
    await nextTick()
    expect(wrapper.find('[data-testid="scene3d-asset-degraded"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('collapses only the toolbar and preserves the session across UI and fullscreen transitions', async () => {
    mockWebGL('webgl2')
    const wrapper = mountPane()
    await start(wrapper)
    const { store } = playback.api
    Object.assign(store, { hasData: true, time: 42, playing: true, speed: 4, cam: 'follow' })
    await nextTick()
    store.roster = { team1: [{ eid: 7, accountId: 7, team: 1, nick: 'A', tank: 'T', hp: 1, maxHp: 2 }], team2: [], unknown: [] }
    await openDetailsViaScene(7)
    const selectedId = () => wrapper.getComponent({ name: 'VehicleDetailsPanel' }).props('selectedState').vehicle.accountId
    expect(selectedId()).toBe(7)
    const initCalls = playback.init.mock.calls.length
    const toggle = () => wrapper.get('[data-testid="replay3d-controls-toggle"]')
    expect(toggle().attributes('aria-expanded')).toBe('true')
    const content = wrapper.get('.controls-content')
    expect(toggle().attributes('aria-controls')).toBe(content.attributes('id'))
    await wrapper.get('[data-testid="display-toggle"]').trigger('click')
    await toggle().trigger('click')
    expect(toggle().attributes('aria-expanded')).toBe('false')
    expect(content.element.style.display).toBe('none')
    expect(wrapper.find('[data-testid="display-panel"]').exists()).toBe(false)
    expect(wrapper.find('.hud').exists()).toBe(true)
    Object.defineProperty(document, 'fullscreenElement', { value: wrapper.get('.pb-root').element, configurable: true })
    document.dispatchEvent(new Event('fullscreenchange'))
    await nextTick()
    expect(toggle().attributes('aria-expanded')).toBe('false')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true }))
    await nextTick()
    expect(wrapper.find('[data-testid="replay3d-controls-toggle"]').exists()).toBe(false)
    await wrapper.get('[data-testid="show-all-ui"]').trigger('click')
    expect(toggle().attributes('aria-expanded')).toBe('false')
    await toggle().trigger('click')
    expect(wrapper.get('.controls-content').element.style.display).not.toBe('none')
    expect(selectedId()).toBe(7)
    expect(playback.init.mock.calls.length).toBe(initCalls)
    expect(store).toMatchObject({ time: 42, playing: true, speed: 4, cam: 'follow' })
    await toggle().trigger('click')
    Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true })
    document.dispatchEvent(new Event('fullscreenchange'))
    await wrapper.setProps({ file: mkFile('next.wotbreplay') })
    await start(wrapper)
    playback.api.store.hasData = true
    await nextTick()
    expect(toggle().attributes('aria-expanded')).toBe('true')
    wrapper.unmount()
  })

  it('button hide and H restore share the full UI transition', async () => {
    mockWebGL('webgl2')
    const wrapper = mountPane()
    await start(wrapper)
    playback.api.store.banner = { outcome: 'lose' }
    await nextTick()
    await wrapper.get('[data-testid="display-toggle"]').trigger('click')
    await wrapper.get('[data-testid="hide-all-ui"]').trigger('click')
    expect(wrapper.find('[data-testid="display-panel"]').exists()).toBe(false)
    expect(wrapper.find('.banner').exists()).toBe(false)
    expect(wrapper.get('[data-testid="show-all-ui"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="pb-controls"]').exists()).toBe(false)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true }))
    await nextTick()
    expect(wrapper.get('.banner').text()).toBe('agentReplay.banner_lose')
    expect(wrapper.find('[data-testid="show-all-ui"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="pb-controls"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="display-panel"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('隐藏全部 UI：HUD / 阵容 / 击杀流 / 标签全部让位，且永远可以恢复（按钮或 H 键）', async () => {
    mockWebGL('webgl2')
    const wrapper = mountPane()
    const { store } = playback.api
    store.hasData = true
    store.killfeed = [{ id: 1, kill: true, killer: 'K', victim: 'V' }]
    store.roster = {
      team1: [{ eid: 1, team: 1, nick: 'A', tank: 'T', hp: 1, maxHp: 2, dead: false, followed: false }],
      team2: [], unknown: [],
    }
    await nextTick()
    await wrapper.get('[data-testid="display-toggle"]').trigger('click')
    await nextTick()
    await wrapper.get('[data-testid="hide-all-ui"]').trigger('click')
    await nextTick()

    expect(wrapper.find('.topbar').exists()).toBe(false)
    expect(wrapper.find('.killfeed').exists()).toBe(false)
    expect(wrapper.find('.team-lane').exists()).toBe(false)
    expect(wrapper.find('[data-test="pb-controls"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="display-toggle"]').exists()).toBe(false)
    expect(playback.api.setLabelPrefs).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false }))

    const restore = wrapper.get('[data-testid="show-all-ui"]')
    await restore.trigger('click')
    await nextTick()
    expect(wrapper.find('.topbar').exists()).toBe(true)
    expect(wrapper.find('[data-test="pb-controls"]').exists()).toBe(true)

    const pane = wrapper.findComponent(paneComponent())
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true }))
    await nextTick()
    expect(wrapper.find('[data-testid="show-all-ui"]').exists()).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true }))
    await nextTick()
    expect(wrapper.find('[data-testid="show-all-ui"]').exists()).toBe(false)

    const keyEvent = (target, key = 'h') => ({ key, target, preventDefault: vi.fn() })
    const before = wrapper.find('[data-testid="show-all-ui"]').exists()
    pane.vm.onUiToggleKeydown(keyEvent({ tagName: 'INPUT', isContentEditable: false }))
    await nextTick()
    expect(wrapper.find('[data-testid="show-all-ui"]').exists()).toBe(before)
    pane.vm.onUiToggleKeydown(keyEvent({ tagName: 'BUTTON', isContentEditable: false }))
    pane.vm.onUiToggleKeydown(keyEvent({ tagName: 'DIV', isContentEditable: true }))
    await nextTick()
    expect(wrapper.find('[data-testid="show-all-ui"]').exists()).toBe(before)
    pane.vm.onUiToggleKeydown(keyEvent({ tagName: 'DIV', isContentEditable: false }))
    await nextTick()
    expect(wrapper.find('[data-testid="show-all-ui"]').exists()).toBe(!before)
    wrapper.unmount()
  })
})
