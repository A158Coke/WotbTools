import type { QualityKey } from './quality'
import * as THREE from 'three'
import type { PerspectiveCamera, Scene, Texture, WebGLRenderer } from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import type { Clock, Raycaster, HemisphereLight, DirectionalLight } from 'three'
import { createDynRes } from '../dynRes.js'
import { DEFAULT_HEMI_SKY, DEFAULT_HEMI_GROUND, DEFAULT_HEMI_INTENSITY, DEFAULT_SUN_INTENSITY } from '../mapLighting.js'
import { createResizeScheduler, type ResizeScheduler } from './resizeScheduler.ts'

export type QualityPreset = typeof import('./quality.js').QUALITY_PRESETS[QualityKey]

export interface SceneCoreOptions {
  container: HTMLElement
  qualityKey: QualityKey
  quality: QualityPreset
  logdepth: boolean
  dynres: boolean
  stencil?: boolean
  debug: boolean
  envTexture?: Texture | null
  envMultiplier?: number
  onResize: () => void
  onPointerDown: (e: PointerEvent) => void
  onPointerUp: (e: PointerEvent) => void
  setFollow?: unknown
}

export interface RendererCaps {
  qualityKey: QualityKey
  logdepth: boolean
  dynres: boolean
  stencil: boolean
}

export function createPlaybackSceneRoot(): Scene {
  const scene = new THREE.Scene();
  scene.updateMatrix();
  scene.matrixAutoUpdate = false;
  return scene;
}

export function isSoftwareRasterizer(): boolean {
  let gl: WebGLRenderingContext | null = null
  try {
    const probe = document.createElement('canvas')
    gl = (probe.getContext('webgl2') ?? probe.getContext('webgl')) as WebGLRenderingContext | null
    if (!gl) return false
    const dbg = gl.getExtension('WEBGL_debug_renderer_info') as { UNMASKED_RENDERER_WEBGL?: number } | null
    if (!dbg?.UNMASKED_RENDERER_WEBGL) return false
    const renderer = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL))
    return /swiftshader|llvmpipe|softpipe|software/i.test(renderer)
  } catch {
    return false
  } finally {
    try { gl?.getExtension('WEBGL_lose_context')?.loseContext() } catch { /* 已失效上下文：忽略 */ }
  }
}

export interface SceneCore {
  scene: Scene
  camera: PerspectiveCamera
  renderer: WebGLRenderer
  controls: OrbitControls
  clock: Clock
  raycaster: Raycaster
  hemiLight: HemisphereLight
  sunLight: DirectionalLight
  dynResCtl: ReturnType<typeof createDynRes> | null
  sizeObserver: ResizeObserver | null
  resizeScheduler: ResizeScheduler
  rendererCaps: RendererCaps
}

/**
 * @param {Object} opts
 * @param {HTMLElement} opts.container 视口容器（SPA 壳内 main 区域，非整窗）
 * @param {typeof import('./quality.js').QUALITY_PRESETS.high} opts.quality 画质档（Q）
 * @param {boolean} opts.logdepth 对数深度偏好（LOGDEPTH）
 * @param {boolean} opts.dynres 动态分辨率偏好（DYNRES）
 * @param {boolean} opts.debug 诊断钩子开关（仅显式 ?debug 才挂 window.__*）
 * @param {THREE.Texture|null} [opts.envTexture] 逐图 IBL（资产阶段早于场景创建时补挂）
 * @param {number} [opts.envMultiplier] 逐图 IBL 强度（scene.environmentIntensity）
 * @param {() => void} opts.onResize
 * @param {(e: PointerEvent) => void} opts.onPointerDown
 * @param {(e: PointerEvent) => void} opts.onPointerUp
 * @param {unknown} [opts.setFollow] 诊断钩子（宿主闭包内函数声明，提升后传入）
 */
export function createSceneCore({
  container, qualityKey, quality: Q, logdepth: LOGDEPTH, dynres: DYNRES, stencil: STENCIL = false, debug: DEBUG,
  envTexture = null, envMultiplier = 1,
  onResize, onPointerDown, onPointerUp, setFollow,
}: SceneCoreOptions): SceneCore {
  const scene = createPlaybackSceneRoot();
  scene.background = new THREE.Color(0x11161d);

  const camera = new THREE.PerspectiveCamera(55, Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight), 0.5, 4000);
  camera.position.set(0, 180, 220);
  const softwareGL = isSoftwareRasterizer();
  const canvas = document.createElement('canvas')
  let renderer: WebGLRenderer
  try {
    renderer = new THREE.WebGLRenderer({
      canvas, antialias: Q.antialias && !softwareGL, logarithmicDepthBuffer: LOGDEPTH,
      stencil: STENCIL, powerPreference: 'high-performance',
    })
  } catch (error) {
    canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext()
    throw error
  }
  let controls: OrbitControls | undefined
  let sizeObserver: ResizeObserver | null = null
  let resizeScheduler: ResizeScheduler | null = null
  try {
    const rendererCaps: RendererCaps = { qualityKey, logdepth: LOGDEPTH, dynres: DYNRES, stencil: STENCIL };
    renderer.setSize(container.clientWidth, container.clientHeight);
    const scheduler = createResizeScheduler({
      measure: () => ({ width: container.clientWidth, height: container.clientHeight }),
      apply: () => onResize(),
      initial: { width: container.clientWidth, height: container.clientHeight },
    });
    resizeScheduler = scheduler;
    const baseDpr = Math.min(devicePixelRatio, Q.maxDpr);
    renderer.setPixelRatio(baseDpr);
    const dynResCtl = DYNRES && baseDpr > 1
      ? createDynRes({ ceilDpr: baseDpr })
      : null;

    renderer.toneMapping = THREE.LinearToneMapping;
    renderer.toneMappingExposure = 1.0;
    container.appendChild(renderer.domElement);
    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true; controls.maxPolarAngle = Math.PI / 2 - 0.02;

    const clock = new THREE.Clock();
    const raycaster = new THREE.Raycaster();
    const hemiLight = new THREE.HemisphereLight(DEFAULT_HEMI_SKY, DEFAULT_HEMI_GROUND, DEFAULT_HEMI_INTENSITY);
    scene.add(hemiLight);
    const sunLight = new THREE.DirectionalLight(0xffffff, DEFAULT_SUN_INTENSITY);
    sunLight.position.set(120, 260, 80);
    scene.add(sunLight);
    scene.add(sunLight.target);
    sunLight.target.position.set(0, 0, 0);
    if (envTexture) {
      scene.environment = envTexture;
      scene.environmentIntensity = envMultiplier;
    }
    addEventListener('resize', scheduler.schedule);

    if (typeof ResizeObserver !== 'undefined') {
      sizeObserver = new ResizeObserver(() => scheduler.schedule());
      sizeObserver.observe(container);
    }
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);
    if (DEBUG) Object.assign(window, { __renderer: renderer, __scene: scene, __camera: camera, __controls: controls, __setFollow: setFollow })
    return { scene, camera, renderer, controls, clock, raycaster, hemiLight, sunLight, dynResCtl, sizeObserver, resizeScheduler: scheduler, rendererCaps };
  } catch (error) {
    sizeObserver?.disconnect()
    resizeScheduler?.dispose()
    if (resizeScheduler) removeEventListener('resize', resizeScheduler.schedule)
    renderer.domElement.removeEventListener('pointerdown', onPointerDown)
    renderer.domElement.removeEventListener('pointerup', onPointerUp)
    controls?.dispose()
    renderer.dispose()
    renderer.forceContextLoss()
    renderer.domElement.remove()
    throw error
  }
}
