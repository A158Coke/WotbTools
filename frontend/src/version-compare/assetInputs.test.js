import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { stageInputs } from './assetInputs'

const origin = 'https://assets.test'
const asset = '{"tankId":42}'
const path = 'tank/42.json'
const entry = { path, bytes: asset.length, sha256: createHash('sha256').update(asset).digest('hex') }
const packs = ['before', 'after'].map(dataset => ({
  root: `/${dataset}`, identity: { dataset }, entries: [entry],
}))

afterEach(() => vi.unstubAllGlobals())

it('downloads identical bytes once and writes both inputs after checking the hash', async () => {
  const fetch = vi.fn(async () => new Response(asset))
  vi.stubGlobal('fetch', fetch)
  const write = vi.fn()
  await stageInputs(origin, packs, write)
  expect(fetch).toHaveBeenCalledOnce()
  expect(fetch.mock.calls[0][0]).toBe(`${origin}/v/before/${path}`)
  expect(write.mock.calls).toEqual(packs.map(pack => [`${pack.root}/${path}`, new TextEncoder().encode(asset)]))
})

it('rejects bytes from a different release before staging a file', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"tankId":41}')))
  const write = vi.fn()
  await expect(stageInputs(origin, packs, write)).rejects.toThrow('hash mismatch')
  expect(write).not.toHaveBeenCalled()
})

it('recovers when only the cached copy has the previous release bytes', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(new Response('{"tankId":41}')).mockResolvedValueOnce(new Response(asset))
  vi.stubGlobal('fetch', fetch)
  const write = vi.fn()
  await stageInputs(origin, packs, write)
  expect(fetch.mock.calls[1][1].cache).toBe('reload')
  expect(write).toHaveBeenCalledTimes(2)
})
