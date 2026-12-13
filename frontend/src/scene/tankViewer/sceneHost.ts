import type * as THREE from 'three'
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import type { DataLoaderDeps, LoadReportState } from '../viewer/dataLoader.js'
import type { EquipmentStateDeps } from '../viewer/equipmentState.js'
import type { JudgmentDeps } from '../viewer/judgment.js'
import type { thicknessToColor } from '../viewer/armorThicknessPalette.js'
import type { TankArmorConfig } from '../viewer/armorPlateModel.js'
import type { ShellSpec, TankConfig, TankData } from '../viewer/viewerContracts.js'
import type { initTankStatus, TankViewerLabels } from './tankStatus.js'
import type { createGarageCamera } from './garageCamera.js'
import type { GarageLightRig } from './garageLighting.js'
import type { initTankScene } from './tankScene.js'

export interface TankViewerOptions {
  initialTankId?: number | null
  initialShooterId?: number | null
  labels?: TankViewerLabels
  onLoadState?: ((state: LoadReportState) => void) | null
  onTankList?: DataLoaderDeps['onTankList'] | null
  onTankSelection?: DataLoaderDeps['onTankSelection'] | null
  onConfigSelection?: ((index: number) => void) | null
  onShellSelection?: ((index: number) => void) | null
  onEquipmentSelection?: ((kind: 'calibrated' | 'enhanced' | 'pitch', enabled: boolean) => void) | null
  onDistanceChange?: ((state: { distance: number | null; exactDistance: number; min: number; max: number; readOnly: boolean } | null) => void) | null
  onJudgmentDistance?: JudgmentDeps['onJudgmentDistance'] | null
  pitchDeviceBonus?: EquipmentStateDeps['pitchDeviceBonus']
  pitchDeviceAvailable?: boolean
}

class TankSceneState {
  scene?: THREE.Scene
  camera?: THREE.PerspectiveCamera
  renderer?: THREE.WebGLRenderer
  controls?: OrbitControls<THREE.PerspectiveCamera>
  garageCamera?: ReturnType<typeof createGarageCamera>
  setGarageLighting?: (active: boolean, lighting?: GarageLightRig) => void
  textureAnisotropy?: () => number
  fxScene: THREE.Scene | null = null
  raycaster?: THREE.Raycaster
  mouse?: THREE.Vector2
  tankData?: TankData
  selectedShell: ShellSpec | null = null
  penetrationMode = false
  worldOverviewMode = false
  collisionMode = false
  /** 并驾齐驱（Tier Equalizer）显示开关；URL `equalize=1` 初始化，宿主经 `setEqualizer` 实时切换。 */
  equalizeMode = false
  lastPresetTarget: THREE.Vector3 | null = null
  lastCameraPos: THREE.Vector3 | null = null
  lastReportedDistance?: string
  rcLastClick: { x: number; y: number } | null = null
  rcClickHooked = false
  ARMOR_DEBUG = false
  urlApplied = false
  currentTurretDeg = 0
  currentGunDeg = 0
  cameraMovedAt = 0
  lastFrameAt = 0
  frameIntervalMs = 16
  heatFrames = 0
}

export function createTankHost({
  labels = {}, onLoadState = null, onTankList = null, onTankSelection = null,
  onConfigSelection = null, onShellSelection = null, onEquipmentSelection = null,
  onDistanceChange = null, onJudgmentDistance = null, initialTankId = null, initialShooterId = null,
  pitchDeviceBonus = null, pitchDeviceAvailable = false,
}: TankViewerOptions = {}) {
  return Object.assign(new TankSceneState(), {
    labels, onLoadState, onTankList, onTankSelection, onConfigSelection, onShellSelection,
    onEquipmentSelection, onDistanceChange, onJudgmentDistance, initialTankId, initialShooterId,
    pitchDeviceBonus, initialPitchDeviceAvailable: pitchDeviceAvailable,
  })
}

export type TankState = ReturnType<typeof createTankHost>
interface TankBindings {
  reportContextLost(event?: Event): void
  reportContextRestored(): void
  initScene(): void
  getPlateThickness(section: string, id: string | number): number
  thicknessToColor: typeof thicknessToColor
  hookRcClickRecorder(): void
  setArmorFilterRowVisible(visible: boolean): void
  setResultLegendVisible(visible: boolean): void
  setPenetrationMode(on: boolean): void
  activeGunNumber(): number | null
  requestedShellIndex(): number
  reportDistance(): void
  setDistance(value: number): boolean
  setCameraPreset(kind: 'front' | 'hull_down', options?: { preserveView?: boolean }): boolean
  applyUrlOptionsOnce(): void
  currentConfig(): TankConfig | null
  applyArmorConfigVisible(config: TankArmorConfig): void
  setShell(index: number): boolean
  setEquipmentOverride(kind: 'calibrated' | 'enhanced' | 'pitch', value: boolean | null | undefined): void
  setEqualizer(on: boolean): void
  equalizerAvailable(): boolean | null
  equalizerHasBonus(): boolean | null
  setShooterConfig(index: number): Promise<boolean>
  rerunAuthoritativeShotCheck(): boolean
  refreshEquipmentEffects(): void
  invalidateJudgment(): void
  setupEventHandlers(): void
  init(): Promise<void>
  retry(): boolean
  trackCameraMotion(): void
  applyLongRangeCompensation(enabled: boolean): void
  renderFxPass(): void
  animate(): void
  destroy(): void
  isContextLost(): boolean
}
export type TankPreparedHost = TankState & TankBindings & ReturnType<typeof initTankStatus>
export type TankHost = TankPreparedHost & ReturnType<typeof initTankScene>

export function requireTankResource<T>(value: T | null | undefined, name: string): T {
  if (value == null) throw new Error('[tankViewer] unavailable ' + name)
  return value
}
