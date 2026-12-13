import { beforeEach, describe, expect, it, vi } from 'vitest'

const provider = vi.hoisted(() => ({
  base: 'https://assets.test/v/d1',
  json: vi.fn(),
  url: vi.fn((path: string) => `${provider.base}${path}`),
}))

vi.mock('./assetProvider.js', () => ({ assetProvider: provider }))

import {
  READONLY_JSON_CACHE_MAX,
  clearReadonlyJsonCache,
  fetchSuspensionJsonCached,
  fetchTankJsonCached,
} from './agentData.js'
import { buildPitchLimits } from './pitchLimits.js'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  provider.base = 'https://assets.test/v/d1'
  provider.json.mockReset()
  provider.url.mockClear()
  clearReadonlyJsonCache()
})

describe('agentData 只读 JSON 有界 LRU 缓存与去重取消', () => {
  it('命中缓存复用结果，版本前缀变化后按新前缀隔离不串数据', async () => {
    const v1 = { configs: [{ pitch_limits: { max: 12, min: -6 } }] }
    const v2 = { configs: [{ pitch_limits: { max: 15, min: -8 } }] }
    provider.json.mockResolvedValueOnce(v1).mockResolvedValueOnce(v2)

    expect(await fetchTankJsonCached(101)).toBe(v1)
    expect(await fetchTankJsonCached(101)).toBe(v1)
    expect(provider.json).toHaveBeenCalledTimes(1)

    provider.base = 'https://assets.test/v/d2'
    expect(await fetchTankJsonCached(101)).toBe(v2)
    expect(provider.json).toHaveBeenCalledTimes(2)
  })

  it('suspension 与 tank 缓存键独立且并发 inflight 去重，失败不永久负缓存', async () => {
    const tankDef = deferred<Record<string, unknown>>()
    const suspDef = deferred<Record<string, unknown>>()
    provider.json
      .mockReturnValueOnce(tankDef.promise)
      .mockReturnValueOnce(suspDef.promise)

    const t1 = fetchTankJsonCached(202)
    const t2 = fetchTankJsonCached(202)
    const s1 = fetchSuspensionJsonCached(202)
    const s2 = fetchSuspensionJsonCached(202)
    expect(provider.json).toHaveBeenCalledTimes(2)

    tankDef.reject(new Error('HTTP 500'))
    suspDef.resolve({ wheels: [] })
    await expect(t1).rejects.toThrow('HTTP 500')
    await expect(t2).rejects.toThrow('HTTP 500')
    expect(await s1).toEqual({ wheels: [] })
    expect(await s2).toEqual({ wheels: [] })

    const recovered = { configs: [] }
    provider.json.mockResolvedValueOnce(recovered)
    expect(await fetchTankJsonCached(202)).toBe(recovered)
    expect(provider.json).toHaveBeenCalledTimes(3)
  })

  it('双 caller 共享 inflight 时单方取消不中止另一方；全部取消立即中止底层请求', async () => {
    let seenSignal: AbortSignal | undefined
    const d1 = deferred<Record<string, unknown>>()
    provider.json.mockImplementationOnce((_path: string, init?: RequestInit) => {
      seenSignal = init?.signal ?? undefined
      return d1.promise
    })

    const c1 = new AbortController()
    const c2 = new AbortController()
    const p1 = fetchTankJsonCached(303, c1.signal)
    const p2 = fetchTankJsonCached(303, c2.signal)
    expect(provider.json).toHaveBeenCalledTimes(1)

    c1.abort()
    await expect(p1).rejects.toMatchObject({ name: 'AbortError' })
    expect(seenSignal?.aborted).toBe(false)

    const payload = { ok: true }
    d1.resolve(payload)
    expect(await p2).toBe(payload)

    // 单方取消立即中止底层请求且不入缓存
    let soloSignal: AbortSignal | undefined
    provider.json.mockImplementationOnce((_path: string, init?: RequestInit) => {
      soloSignal = init?.signal ?? undefined
      return new Promise((_res, rej) => {
        init?.signal?.addEventListener('abort', () => rej(init.signal?.reason), { once: true })
      })
    })
    const c3 = new AbortController()
    const p3 = fetchTankJsonCached(304, c3.signal)
    c3.abort()
    await expect(p3).rejects.toMatchObject({ name: 'AbortError' })
    expect(soloSignal?.aborted).toBe(true)

    provider.json.mockResolvedValueOnce({ retry: 1 })
    expect(await fetchTankJsonCached(304)).toEqual({ retry: 1 })
  })

  it('达到上限 96 条时淘汰最久未用项，热访问刷新 LRU 顺序', async () => {
    expect(READONLY_JSON_CACHE_MAX).toBe(96)
    provider.json.mockImplementation(async (path: string) => ({ path }))

    for (let i = 1; i <= READONLY_JSON_CACHE_MAX; i++) {
      await fetchTankJsonCached(i)
    }
    expect(provider.json).toHaveBeenCalledTimes(96)

    // 刷新 1 号为最近使用，再写入 97 号应淘汰 2 号而非 1 号
    await fetchTankJsonCached(1)
    expect(provider.json).toHaveBeenCalledTimes(96)

    await fetchTankJsonCached(97)
    expect(provider.json).toHaveBeenCalledTimes(97)

    await fetchTankJsonCached(1)
    expect(provider.json).toHaveBeenCalledTimes(97)

    await fetchTankJsonCached(2)
    expect(provider.json).toHaveBeenCalledTimes(98)
  })
})

describe('buildPitchLimits 并发限流、缓存复用与 AbortSignal 取消', () => {
  it('14 辆车并发严格 ≤ 6，第二场同阵容热命中 0 请求', async () => {
    let inFlight = 0
    let maxInFlight = 0
    provider.json.mockImplementation(async () => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise((r) => setTimeout(r, 5))
      inFlight--
      return { configs: [{ pitch_limits: { max: 18, min: -9, front: [18, -9], transition: 0.5 } }] }
    })

    const vehicles = Array.from({ length: 14 }, (_, i) => ({
      nickname: `p${i + 1}`,
      tank_id: 1000 + i,
    }))
    const first = await buildPitchLimits(vehicles)
    expect(maxInFlight).toBeLessThanOrEqual(6)
    expect(maxInFlight).toBeGreaterThan(1)
    expect(Object.keys(first)).toHaveLength(14)
    expect(first.p1).toEqual({ dep: 18, ele: 9, front: [18, -9], transition: 0.5 })
    expect(provider.json).toHaveBeenCalledTimes(14)

    const second = await buildPitchLimits(vehicles)
    expect(second).toEqual(first)
    expect(provider.json).toHaveBeenCalledTimes(14)
  })

  it('快速切场 abort 时立即取消前 6 个在途请求且不再调度第 7-14 个', async () => {
    const signals: AbortSignal[] = []
    provider.json.mockImplementation((_path: string, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal)
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
      })
    })

    const vehicles = Array.from({ length: 14 }, (_, i) => ({
      nickname: `u${i + 1}`,
      tank_id: 2000 + i,
    }))
    const controller = new AbortController()
    const pending = buildPitchLimits(vehicles, controller.signal)
    await vi.waitFor(() => expect(signals).toHaveLength(6))

    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(provider.json).toHaveBeenCalledTimes(6)
    expect(signals.every((s) => s.aborted)).toBe(true)
  })

  it('已中止的 signal 零请求立即 reject，单个 404 不阻塞其余车辆', async () => {
    const preAborted = new AbortController()
    preAborted.abort()
    await expect(buildPitchLimits([{ nickname: 'a', tank_id: 1 }], preAborted.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(provider.json).not.toHaveBeenCalled()

    provider.json.mockImplementation(async (path: string) => {
      if (path === '/tank/3001.json') throw new Error('asset /tank/3001.json: HTTP 404')
      return { configs: [{ pitch_limits: { max: 14, min: -7 } }] }
    })
    const limits = await buildPitchLimits([
      { nickname: 'missing', tank_id: 3001 },
      { nickname: 'ok', tank_id: 3002 },
    ])
    expect(limits).toEqual({ ok: { dep: 14, ele: 7 } })
  })
})
