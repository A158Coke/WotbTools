import { Page } from './browser-page.mjs'

export const ASSET_DISK_CACHE_SCENARIOS = [
  { name: 'asset-disk-cache-dual-page', width: 800, height: 600, touch: false },
]

const BUCKET_NAME = 'wotb-assets-v1:dualpage_test'
const META_KEY = 'https://__wotb_asset_cache_meta__.invalid/index.json'

function check(failures, ok, message) {
  if (!ok) failures.push(message)
}

async function openCacheFixturePage(env) {
  const { targetId, sessionId } = await env.chrome.openPage()
  const page = new Page(env.chrome.client, sessionId)
  await page.enable()
  await page.goto(`${env.origin}/scripts/browser-fixtures/asset-disk-cache.html`)
  await page.waitFor(() => window.__assetDiskCacheReady === true, { label: 'assetDiskCache fixture ready' })
  return { targetId, page }
}

async function inspectRealCache(page) {
  return page.callWith(async (bucketName, metaKey) => {
    const cache = await caches.open(bucketName)
    const reqs = await cache.keys()
    const keys = []
    let totalBytes = 0
    for (const req of reqs) {
      if (req.url === metaKey) continue
      keys.push(req.url)
      const resp = await cache.match(req)
      if (resp) totalBytes += (await resp.arrayBuffer()).byteLength
    }
    return { keys, totalBytes }
  }, BUCKET_NAME, META_KEY)
}

async function writeOnPage(page, url, size, fill, maxBytes, headers = {}) {
  return page.callWith(async (targetUrl, byteLen, byteFill, limitBytes, extraHeaders) => {
    const mod = window.__assetDiskCache
    let fetched = 0
    const resp = await mod.fetchWithAssetDiskCache(
      targetUrl,
      undefined,
      async () => {
        fetched++
        return new Response(new Uint8Array(byteLen).fill(byteFill), {
          status: 200,
          headers: { 'Content-Length': String(byteLen), ...extraHeaders },
        })
      },
      { maxBytes: limitBytes, maxEntries: 10 },
    )
    const gotBytes = (await resp.arrayBuffer()).byteLength
    await mod.__flushAssetDiskCacheForTest()
    return { fetched, gotBytes }
  }, url, size, fill, maxBytes, headers)
}

export async function runAssetDiskCacheScenario(env, scenario) {
  const failures = []
  const opened = []
  try {
    const a = await openCacheFixturePage(env)
    opened.push(a)
    const b = await openCacheFixturePage(env)
    opened.push(b)

    const envCheckA = await a.page.probe(() => ({
      secure: window.isSecureContext,
      hasCaches: typeof window.caches?.open === 'function',
      hasLocks: typeof navigator.locks?.request === 'function',
    }))
    const envCheckB = await b.page.probe(() => ({
      secure: window.isSecureContext,
      hasCaches: typeof window.caches?.open === 'function',
      hasLocks: typeof navigator.locks?.request === 'function',
    }))
    check(failures, envCheckA.secure && envCheckA.hasCaches && envCheckA.hasLocks, `pageA missing real CacheStorage/Web Locks: ${JSON.stringify(envCheckA)}`)
    check(failures, envCheckB.secure && envCheckB.hasCaches && envCheckB.hasLocks, `pageB missing real CacheStorage/Web Locks: ${JSON.stringify(envCheckB)}`)

    const resetBucket = () => a.page.callWith(async (name) => { await caches.delete(name) }, BUCKET_NAME)

    // 1. 双页同时打开、先后探测空桶并先后各写 60/100 → 真实 CacheStorage 仅留后写者且总字节 ≤ 100
    await resetBucket()
    const base = 'https://assets.wotbtools.com/v/dualpage_test/map'
    await writeOnPage(a.page, `${base}/probe/a.glb`, 10, 1, 100, { 'Cache-Control': 'no-store' })
    await writeOnPage(b.page, `${base}/probe/b.glb`, 10, 2, 100, { 'Cache-Control': 'no-store' })
    await writeOnPage(a.page, `${base}/seq/a.glb`, 60, 1, 100)
    await writeOnPage(b.page, `${base}/seq/b.glb`, 60, 2, 100)
    const seqState = await inspectRealCache(a.page)
    check(failures, seqState.keys.length === 1 && seqState.keys[0] === `${base}/seq/b.glb`, `dual-page sequential keys mismatch: ${JSON.stringify(seqState)}`)
    check(failures, seqState.totalBytes === 60 && seqState.totalBytes <= 100, `dual-page sequential exceeded budget: ${JSON.stringify(seqState)}`)

    // 2. 双页同时并发往同一空桶各写 60/100 → 真实 navigator.locks 跨页互斥，最终总字节 ≤ 100
    await resetBucket()
    await Promise.all([
      writeOnPage(a.page, `${base}/conc/a.glb`, 60, 3, 100),
      writeOnPage(b.page, `${base}/conc/b.glb`, 60, 4, 100),
    ])
    const concState = await inspectRealCache(a.page)
    check(failures, concState.keys.length === 1, `dual-page concurrent entry count expected 1, got ${JSON.stringify(concState)}`)
    check(failures, concState.totalBytes === 60 && concState.totalBytes <= 100, `dual-page concurrent exceeded budget: ${JSON.stringify(concState)}`)

    // 3. 跨页 LRU：A 写 u1(40) + u2(40)，B 热命中 u1，A 再写 u3(40)（预算 100）→ 淘汰 u2、保留 u1 + u3
    await resetBucket()
    await writeOnPage(a.page, `${base}/lru/1.glb`, 40, 1, 100)
    await writeOnPage(a.page, `${base}/lru/2.glb`, 40, 2, 100)
    const hitB = await writeOnPage(b.page, `${base}/lru/1.glb`, 40, 9, 100)
    check(failures, hitB.fetched === 0 && hitB.gotBytes === 40, `pageB should hit cached u1 without network fetch: ${JSON.stringify(hitB)}`)
    await writeOnPage(a.page, `${base}/lru/3.glb`, 40, 3, 100)
    const lruState = await inspectRealCache(a.page)
    const lruSorted = [...lruState.keys].sort()
    check(failures, lruSorted.length === 2 && lruSorted[0] === `${base}/lru/1.glb` && lruSorted[1] === `${base}/lru/3.glb`,
      `dual-page LRU keys mismatch: ${JSON.stringify(lruState)}`)
    check(failures, lruState.totalBytes === 80 && lruState.totalBytes <= 100, `dual-page LRU exceeded budget: ${JSON.stringify(lruState)}`)

    await resetBucket()
    failures.push(...a.page.consoleErrors, ...b.page.consoleErrors)
    return { name: scenario.name, failures, viewport: `${scenario.width}x${scenario.height}` }
  } finally {
    for (const item of opened) {
      await env.chrome.client.send('Target.closeTarget', { targetId: item.targetId }).catch(() => {})
    }
  }
}
