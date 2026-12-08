// @vitest-environment happy-dom
import { computed, effectScope, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  activateTerrainRelief,
  clearTerrainRelief,
  createTerrainReliefModel,
  projectTerrainPoint,
  unprojectTerrainPoint,
} from '../utils/terrainReliefProjection.js'
import { usePlaybackAnnotationEditor } from './usePlaybackAnnotationEditor.js'
import { usePlaybackReplayData } from './usePlaybackReplayData.js'
import { usePlaybackVehicleProjection } from './usePlaybackVehicleProjection.js'
import { usePlaybackVehicleSelection } from './usePlaybackVehicleSelection.js'

// 这组用例验证投影和尺寸，使用通用车型的回退预加载结果。
vi.mock('../vehicle-models/runtime.js', () => ({
  preloadBattleModels: async () => ({
    resolved: new Map(),
    failed: new Set(),
    failureReasons: new Map(),
    byTank: new Map(),
  }),
}))

const MAP_CODE = 'projection-wiring'
const MAP_VIEW = { W: 4, H: 4, toX: (x: number) => x + 2, toY: (y: number) => y + 2 }
const RECT = { left: 0, top: 0, width: 100, height: 100 }
const POINT = { x: 0.5, y: 0.5 }

function relief() {
  return createTerrainReliefModel({
    mapCode: MAP_CODE,
    worldBounds: { xMin: -2, yMin: -2, xMax: 2, yMax: 2 },
    heightRangeMeters: { min: 0, max: 10 },
    samplesPerAxis: 2,
    heights: new Float32Array([
      0, 0,
      0, 10,
    ]),
    zExaggeration: 0.2,
    padding: 0,
  })
}

function harness() {
  const mapView = ref(MAP_VIEW)
  const replayData = usePlaybackReplayData(mapView, {
    playback: computed(() => null),
    playbackV2: () => null,
    reloadTelemetry: () => null,
    poseFacet: () => null,
    clockOffset: () => null,
    mapCode: () => MAP_CODE,
  })
  const camera = {
    view: { scale: 1, tx: 0, ty: 0 },
    mapWidth: () => 100,
    mapHeight: () => 100,
    mapRenderRect: () => RECT,
    markerTransform: computed(() => 'translate(-50%, -50%)'),
    overlayInverse: computed(() => 1),
    overlayInverseScale: computed(() => 'scale(1)'),
  }
  const projection = usePlaybackVehicleProjection(mapView, camera, replayData, {
    playbackV2: () => null,
    recorderAccountId: () => null,
    currentTime: ref(0),
    speed: ref(1),
    authoritativeEvents: () => [],
    hpVehicles: () => [],
    gunMarks: () => null,
    isMobileDevice: ref(false),
    trailPrefs: { showTrail: false },
    t: (key: string) => key,
  })
  return { mapView, replayData, camera, projection }
}

const linearNorm = (x: number, y: number) => ({ xNorm: (x + 2) / 4, yNorm: (y + 2) / 4 })

let scope: ReturnType<typeof effectScope> | null = null
const runInScope = <T>(fn: () => T): T => {
  scope = effectScope()
  return scope.run(fn) as T
}

afterEach(() => {
  scope?.stop()
  scope = null
  clearTerrainRelief()
})

describe('2.5D 地形浮雕投影行为接线', () => {
  it('relief model 激活后 marker/transient 屏幕锚点走地形投影而不是平面映射', () => {
    const model = relief()
    activateTerrainRelief(model)
    runInScope(() => {
      const { replayData, projection } = harness()
      expect(replayData.reliefModelForPlayback()).toBe(model)

      const projected = projectTerrainPoint(model, POINT.x, POINT.y)!
      const actual = replayData.projectedSemanticNorm(POINT.x, POINT.y)
      expect(actual.xNorm).toBeCloseTo(projected.xNorm, 12)
      expect(actual.yNorm).toBeCloseTo(projected.yNorm, 12)

      const flat = linearNorm(POINT.x, POINT.y)
      expect(Math.abs(actual.yNorm - flat.yNorm)).toBeGreaterThan(0.2)

      const screen = projection.markerScreen({ pos: POINT } as never)!
      expect(screen.x).toBeCloseTo(projected.xNorm * RECT.width, 9)
      expect(screen.y).toBeCloseTo(projected.yNorm * RECT.height, 9)
      expect(Math.abs(screen.y - flat.yNorm * RECT.height)).toBeGreaterThan(20)
    })
  })

  it('mapCode 不匹配时回退到平面映射（浮雕只作用于当前地图）', () => {
    activateTerrainRelief(relief())
    runInScope(() => {
      const mapView = ref(MAP_VIEW)
      const replayData = usePlaybackReplayData(mapView, {
        playback: computed(() => null),
        playbackV2: () => null,
        reloadTelemetry: () => null,
        poseFacet: () => null,
        clockOffset: () => null,
        mapCode: () => 'another-map',
      })
      expect(replayData.reliefModelForPlayback()).toBe(null)
      const actual = replayData.projectedSemanticNorm(POINT.x, POINT.y)
      const flat = linearNorm(POINT.x, POINT.y)
      expect(actual.xNorm).toBeCloseTo(flat.xNorm, 12)
      expect(actual.yNorm).toBeCloseTo(flat.yNorm, 12)
    })
  })

  it('选择命中测试按浮雕投影位置裁决重叠候选', () => {
    const model = relief()
    activateTerrainRelief(model)
    runInScope(() => {
      const { replayData, projection } = harness()
      const projected = projectTerrainPoint(model, POINT.x, POINT.y)!
      // B 的平面位置恰好等于 A 的浮雕屏幕位置，但 B 自身的浮雕位置远离该点。
      const decoyX = 4 * projected.xNorm - 2
      const decoyY = 4 * projected.yNorm - 2
      const decoyFlat = linearNorm(decoyX, decoyY)
      expect(Math.abs(decoyFlat.xNorm * RECT.width - projected.xNorm * RECT.width)).toBeLessThan(1)
      expect(Math.abs(decoyFlat.yNorm * RECT.height - projected.yNorm * RECT.height)).toBeLessThan(1)
      const decoyProjected = projectTerrainPoint(model, decoyX, decoyY)!
      expect(Math.abs(decoyProjected.yNorm * RECT.height - projected.yNorm * RECT.height)).toBeGreaterThan(20)

      const markerSize = { hitTarget: { width: 20, height: 20 } }
      const vehicleStates = ref([
        { vehicle: { accountId: 7, tankId: null }, pos: { ...POINT, timeSec: 0 }, markerSize, destroyed: false },
        { vehicle: { accountId: 8, tankId: null }, pos: { x: decoyX, y: decoyY, timeSec: 0 }, markerSize, destroyed: false },
      ])
      const selection = usePlaybackVehicleSelection(
        {
          view: { scale: 1, tx: 0, ty: 0 },
          mapEl: computed(() => ({ getBoundingClientRect: () => ({ left: 0, top: 0 }) }) as unknown as HTMLElement),
          mapRenderRect: () => RECT,
          mapWidth: () => 100,
        },
        {
          vehicleStates: vehicleStates as never,
          playback: ref(null),
          currentTime: ref(0),
          authoritativeEvents: ref([]),
          hpVehicles: ref([]),
          uiHidden: ref(true),
          hpPrefs: { showHp: false, mode: 'bar' },
          markerPrefs: { classIcons: false },
          battlefieldWorkspaceEl: ref(null),
          markerScreen: (state: never) => projection.markerScreen(state),
          projectedSemanticNorm: replayData.projectedSemanticNorm,
          mobileOverlay: ref(null),
          t: (key: string) => key,
        },
      )
      selection.selectAt(8, projected.xNorm * RECT.width, projected.yNorm * RECT.height)
      // 坐标命中必须压过调用方传入的回退 ID（8）；若命中测试失效会选到 8。
      expect(selection.selectedAccountId.value).toBe(7)

      // 负向对照：点击不在任何命中框内时，回退 ID 仍然生效。
      selection.selectAt(8, 5, 5)
      expect(selection.selectedAccountId.value).toBe(8)
    })
  })

  it('标注输入逆投影与文字放置使用同一浮雕模型', () => {
    const model = relief()
    activateTerrainRelief(model)
    runInScope(() => {
      const { mapView, replayData } = harness()
      const editor = usePlaybackAnnotationEditor(
        {
          view: { scale: 1, tx: 0, ty: 0 },
          screenPoint: (x: number, y: number) => ({ x, y }),
          mapRenderRect: () => RECT,
          mapWidth: () => 100,
          mapHeight: () => 100,
        },
        mapView,
        {
          textInputRef: () => null,
          onOpen: () => {},
          resetGestures: () => {},
          reliefUnproject: (xNorm: number, yNorm: number) => replayData.reliefUnproject(xNorm, yNorm),
          projectedSemanticNorm: replayData.projectedSemanticNorm,
          reliefHasModel: () => !!replayData.reliefModelForPlayback(),
          overview: () => null,
        },
      )
      const projected = projectTerrainPoint(model, POINT.x, POINT.y)!
      const expected = unprojectTerrainPoint(model, projected.xNorm, projected.yNorm)!
      const semantic = editor.semanticPoint({
        clientX: projected.xNorm * RECT.width,
        clientY: projected.yNorm * RECT.height,
      })!
      expect(semantic.x).toBeCloseTo(expected.x, 4)
      expect(semantic.y).toBeCloseTo(expected.y, 4)

      editor.textSession.value = { point: { ...POINT }, text: 'note' }
      const style = editor.textInputStyle.value!
      expect(parseFloat(style.left)).toBeCloseTo(projected.xNorm * RECT.width, 9)
      expect(parseFloat(style.top)).toBeCloseTo(projected.yNorm * RECT.height, 9)
      const flat = linearNorm(POINT.x, POINT.y)
      expect(Math.abs(parseFloat(style.top) - flat.yNorm * RECT.height)).toBeGreaterThan(20)
    })
  })
})

describe('marker 尺寸接线', () => {
  it('markerStyle 使用 renderBox 而不是 collisionFootprint（不再做防重叠位移）', async () => {
    const projection = runInScope(() => {
      const mapView = ref(MAP_VIEW)
      const replayData = usePlaybackReplayData(mapView, {
        playback: computed(() => null),
        playbackV2: () => null,
        reloadTelemetry: () => null,
        poseFacet: () => null,
        clockOffset: () => null,
        mapCode: () => MAP_CODE,
      })
      const track = {
        accountId: 9,
        tankId: null,
        tankClass: '',
        friendly: true,
        positionSegments: [{ startSec: 0, endSec: 10, knowledge: 'OBSERVED', samples: [
          { timeSec: 0, x: 0, y: 0 }, { timeSec: 10, x: 1, y: 1 },
        ] }],
        orientationSegments: [{ startSec: 0, endSec: 10, knowledge: 'CURRENT', samples: [
          { timeSec: 0, hullYawDeg: 0, turretRelativeYawDeg: 0 },
        ] }],
        lifeTransitions: [],
      }
      const camera = {
        view: { scale: 1, tx: 0, ty: 0 },
        mapWidth: () => 800,
        mapHeight: () => 800,
        mapRenderRect: () => ({ left: 0, top: 0, width: 800, height: 800 }),
        markerTransform: computed(() => 'translate(-50%, -50%)'),
        overlayInverse: computed(() => 1),
        overlayInverseScale: computed(() => 'scale(1)'),
      }
      return usePlaybackVehicleProjection(mapView, camera, replayData, {
        playbackV2: () => ({ vehicles: [track] }) as never,
        recorderAccountId: () => null,
        currentTime: ref(5),
        speed: ref(1),
        authoritativeEvents: () => [],
        hpVehicles: () => [track] as never,
        gunMarks: () => null,
        isMobileDevice: ref(false),
        trailPrefs: { showTrail: false },
        t: (key: string) => key,
      })
    })
    const state = await vi.waitFor(() => {
      const value = projection.vehicleStates.value[0]
      expect(value).toBeTruthy()
      return value
    })
    const markerSize = state.markerSize!
    const markerStyle = state.markerStyle as { left: string; top: string; width?: string; height?: string }
    expect(markerStyle.width).toBe(`${markerSize.renderBox.width}px`)
    expect(markerStyle.height).toBe(`${markerSize.renderBox.height}px`)
    expect(markerStyle.left).toBe('62.5%')
    expect(markerStyle.top).toBe('62.5%')
    expect(Math.abs(markerSize.renderBox.width - markerSize.collisionFootprint.width)).toBeGreaterThan(1)
  })
})