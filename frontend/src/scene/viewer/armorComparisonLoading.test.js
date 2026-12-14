// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { loadArmorComparisonModels } from './armorComparisonLayer.js'

const mocks = vi.hoisted(() => ({ parse: vi.fn(), dispose: vi.fn() }))
vi.mock('three/addons/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class { parseAsync = mocks.parse },
}))
vi.mock('../materialDispose.js', () => ({ disposeObject3D: mocks.dispose }))
afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

function sources(id) {
  return ['a', 'b'].map(side => ({
    collision: '/' + id + '/' + side + '/collision.glb',
    chassis: '/' + id + '/' + side + '/model.glb',
  }))
}

it('keeps two physical GLB slots across rapid switches and disposes late decodes', async () => {
  const requests = []
  vi.stubGlobal('fetch', async url => {
    requests.push(url)
    return { ok: true, arrayBuffer: async () => new ArrayBuffer(1) }
  })
  const pending = []
  mocks.parse.mockImplementation(() => new Promise(resolve => pending.push(scene => resolve({ scene }))))
  const old = new AbortController()
  const first = loadArmorComparisonModels(sources(1), old.signal)
  await vi.waitFor(() => expect(pending).toHaveLength(2))
  old.abort()
  await expect(first).rejects.toMatchObject({ name: 'AbortError' })
  const next = loadArmorComparisonModels(sources(2), new AbortController().signal)
  expect(requests).toEqual(['/1/a/collision.glb', '/1/a/model.glb'])
  pending[0]('stale collision')
  await vi.waitFor(() => expect(pending).toHaveLength(3))
  expect(requests[2]).toBe('/2/a/collision.glb')
  pending[1]('stale visual')
  await vi.waitFor(() => expect(pending).toHaveLength(4))
  pending[2]('left collision')
  pending[3]('left visual')
  await vi.waitFor(() => expect(pending).toHaveLength(6))
  pending[4]('right collision')
  pending[5]('right visual')
  expect(await next).toEqual([
    { collision: 'left collision', chassis: 'left visual' },
    { collision: 'right collision', chassis: 'right visual' },
  ])
  expect(mocks.dispose.mock.calls).toEqual([['stale collision'], ['stale visual']])
  expect(requests.filter(url => url.startsWith('/1/'))).toHaveLength(2)
})
