import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { loadPackIdentity, stageInputs } from './assetInputs'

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

it('retries a transient origin error and verifies the bytes at the same URL', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response('', { status: 502, headers: { 'Retry-After': '0' } }))
    .mockResolvedValueOnce(new Response(asset))
  vi.stubGlobal('fetch', fetch)
  const write = vi.fn()
  await stageInputs(origin, packs, write)
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(packs.map(() => `${origin}/v/before/${path}`))
  expect(write).toHaveBeenCalledTimes(2)
})

it('does not retry a missing asset', async () => {
  const fetch = vi.fn().mockResolvedValue(new Response('', { status: 404 }))
  vi.stubGlobal('fetch', fetch)
  const write = vi.fn()
  await expect(stageInputs(origin, packs, write)).rejects.toThrow('HTTP 404')
  expect(fetch).toHaveBeenCalledOnce()
  expect(write).not.toHaveBeenCalled()
})

it('bounds large indexes and scene downloads separately without dropping the remaining inputs', async () => {
  const data = new Map()
  const entries = Array.from({ length: 24 }, (_, i) => {
    const path = i < 3 ? 'index' + i + '.json' : i < 7 ? i + '.glb' : 'tank/' + i + '.json'
    const body = i < 3 ? String(i).repeat(4 * 1024 * 1024 + 1) : String(i)
    data.set(origin + '/v/before/' + path, body)
    return { path, bytes: body.length, sha256: createHash('sha256').update(body).digest('hex') }
  })
  const active = [0, 0]
  const peak = [0, 0]
  vi.stubGlobal('fetch', vi.fn(async url => {
    const kind = url.includes('/tank/') ? 0 : 1
    peak[kind] = Math.max(peak[kind], ++active[kind])
    await Promise.resolve()
    active[kind]--
    return new Response(data.get(url))
  }))
  const write = vi.fn()
  await stageInputs(origin, [{ ...packs[0], entries }], write)
  expect(peak).toEqual([8, 2])
  expect(write).toHaveBeenCalledTimes(entries.length)
})

it('reads the production version, manifest and comparison JSON from the same Web catalog', async () => {
  const fetch = vi.fn(async () => new Response(asset))
  vi.stubGlobal('fetch', fetch)
  const cloud = 'https://wotbtools.com/cloud'
  await loadPackIdentity(cloud, { dataset: 'before', manifestSha256: entry.sha256 })
  await stageInputs(cloud, packs, vi.fn())
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(
    ['version.json', 'manifest.json', path].map(name => 'https://assets.wotbtools.com/web/g2/v/before/' + name),
  )
})
