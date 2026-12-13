// @vitest-environment happy-dom
import * as THREE from 'three'
import { expect, it, vi } from 'vitest'
import { bindTankScene } from './tankScene.js'
import type { TankHost } from './sceneHost.js'
import { bindTankStatus } from './tankStatus.js'

vi.mock('three', async (importOriginal) => {
  const actual = await importOriginal<typeof THREE>()
  return {
    ...actual,
    WebGLRenderer: class {
      domElement = document.createElement('canvas')
      shadowMap = {}
      setTransparentSort() {}
      setSize() {}
      setPixelRatio() {}
      setClearColor() {}
      getContext() {
        return { getExtension: () => null, getParameter: () => '', isContextLost: () => false }
      }
    },
  }
})

vi.mock('./stageLighting.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('./stageLighting.js')>(),
  createStageEnvironment: () => new THREE.WebGLRenderTarget(1, 1),
}))

vi.mock('../assetProvider.js', () => ({ assetProvider: { json: async () => ({}) } }))

it('uses the real canvas events to invalidate loading and keeps retry-required error until renderer replacement', () => {
  const view = document.createElement('div')
  view.id = 'canvas-container'
  document.body.append(view)
  const reportLoad = vi.fn()
  const bumpShooterLoadGen = vi.fn()
  const cancelAnimationFrame = vi.fn()
  vi.stubGlobal('cancelAnimationFrame', cancelAnimationFrame)
  const state = {
    ARMOR_BASE_FOV: 18.75,
    ARMOR_REF_DIST: 15,
    cleanups: [] as Array<() => void>,
    contextLost: false,
    destroyed: false,
    loadGen: 7,
    targetLoadGen: 11,
    rafId: 23,
    dl: { bumpShooterLoadGen },
    contextLostMessage: () => 'retry required',
    reportLoad,
  }
  const host = state as unknown as TankHost
  Object.assign(host, bindTankStatus(() => host))
  const { initScene } = bindTankScene(() => host)
  try {
    initScene()
    const installed = host.renderer!
    const canvas = installed.domElement
    expect(view.contains(canvas)).toBe(true)
    const lost = new Event('webglcontextlost', { cancelable: true })
    expect(canvas.dispatchEvent(lost)).toBe(false)
    expect(state).toMatchObject({ contextLost: true, loadGen: 8, targetLoadGen: 12, rafId: 0 })
    expect(bumpShooterLoadGen).toHaveBeenCalledOnce()
    expect(cancelAnimationFrame).toHaveBeenCalledExactlyOnceWith(23)
    const error = { state: 'error', message: 'retry required', contextLost: true }
    expect(reportLoad).toHaveBeenLastCalledWith(error)

    canvas.dispatchEvent(new Event('webglcontextrestored'))
    expect(host.renderer).toBe(installed)
    expect(state.contextLost).toBe(true)
    expect(reportLoad.mock.calls).toEqual([[error], [error]])

    for (const cleanup of state.cleanups.splice(0).reverse()) cleanup()
    const stale = new Event('webglcontextlost', { cancelable: true })
    expect(canvas.dispatchEvent(stale)).toBe(true)
    canvas.dispatchEvent(new Event('webglcontextrestored'))
    expect(state).toMatchObject({ contextLost: true, loadGen: 8, targetLoadGen: 12 })
    expect(reportLoad).toHaveBeenCalledTimes(2)
  } finally {
    for (const cleanup of state.cleanups.splice(0).reverse()) cleanup()
    host.controls?.dispose()
    vi.unstubAllGlobals()
    view.remove()
  }
})
