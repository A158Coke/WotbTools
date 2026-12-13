// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ANDROID_APP_ORIGIN, ANDROID_ASSET_BASE, PRODUCTION_API_ORIGIN, resolveApiUrl, viewerPowerPreference } from './runtime.js'
import { isAndroidApp } from '../composables/usePlatformBridge.js'
import { assetProvider } from '../scene/assetProvider.js'
import { apiFetch } from '../utils/http.js'

const gate = vi.hoisted(() => ({ available: true, pending: false, interactive: vi.fn() }))
vi.mock('../composables/useFeatureGate.js', () => ({ useFeatureGate: () => ({
  requireFeature: () => { gate.interactive(); return gate.available },
  availability: () => gate,
}) }))
afterEach(() => { gate.available = true; gate.pending = false; gate.interactive.mockClear(); vi.unstubAllEnvs(); vi.unstubAllGlobals() })
it.each([
  ['wotbtools://app/', 'high-performance'],
  ['https://wotbtools.com/', 'default'],
  [ANDROID_APP_ORIGIN, 'default'],
  ['wotbtools://other/', 'default'],
])('selects the viewer GPU preference for %s', (url, expected) => {
  expect(viewerPowerPreference(new URL(url))).toBe(expected)
})

describe('Android local resource / remote service boundary', () => {
  it('preserves Web same-origin requests', () => {
    vi.stubEnv('MODE', 'production')
    expect(resolveApiUrl('/api/hof')).toBe('/api/hof')
  })
  it('resolves all service paths but keeps parser, icons and 2D resources local', async () => {
    vi.stubEnv('MODE', 'android')
    expect(resolveApiUrl('/api/ai/reviews')).toBe(`${PRODUCTION_API_ORIGIN}/api/ai/reviews`)
    expect(resolveApiUrl('/download/android/version.json')).toBe(`${PRODUCTION_API_ORIGIN}/download/android/version.json`)
    for (const path of ['/assets/chunk.js', '/wasm/ref/parser.wasm', '/maps/map.png', '/__native/replay-pending', '/sponsor-config.json', '/sponsor-assets/alipay.jpg']) expect(resolveApiUrl(path)).toBe(path)
    const fetch = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal('fetch', fetch)
    await apiFetch('/api/hof', { headers: { Authorization: 'Bearer native-token' }, credentials: 'include' })
    expect(fetch).toHaveBeenCalledWith(`${PRODUCTION_API_ORIGIN}/api/hof`, { headers: { Authorization: 'Bearer native-token' }, credentials: 'omit' })
    expect(isAndroidApp()).toBe(true)
    expect(ANDROID_APP_ORIGIN).toBe('http://127.0.0.1:21653')
    expect(ANDROID_ASSET_BASE).toBe('/agent-assets')
  })
  it('rejects AI, HoF, Profile, Admin Users and previously resolved 3D assets before dispatch when offline', async () => {
    vi.stubEnv('MODE', 'android')
    const url = assetProvider.url('/index.json')
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch)
    gate.available = false
    for (const path of [
      '/api/ai/reviews',
      '/api/hof',
      '/api/users/profile',
      '/api/admin/users',
      '/api/admin/users/kc-a',
    ]) {
      await expect(apiFetch(path)).rejects.toMatchObject({ errorCode: 'NETWORK_ERROR' })
    }
    expect(() => assetProvider.fetch(url)).toThrow('NETWORK_ERROR')
    expect(fetch).not.toHaveBeenCalled()
    expect(gate.interactive).toHaveBeenCalled()
  })

  it('后台读取保留 Android URL、凭证和门禁，离线或未就绪时静默', async () => {
    vi.stubEnv('MODE', 'android')
    const fetch = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal('fetch', fetch)
    const path = '/api/admin/hof/hundred/submissions'
    gate.available = false
    await expect(apiFetch(path, undefined, 'silent')).rejects.toMatchObject({ errorCode: 'NETWORK_ERROR' })
    gate.available = true
    gate.pending = true
    await expect(apiFetch(path, undefined, 'silent')).rejects.toMatchObject({ errorCode: 'NETWORK_ERROR' })
    expect(fetch).not.toHaveBeenCalled()
    gate.pending = false
    await apiFetch(path, { credentials: 'include' }, 'silent')
    expect(fetch).toHaveBeenCalledWith(PRODUCTION_API_ORIGIN + path, { credentials: 'omit' })
    expect(gate.interactive).not.toHaveBeenCalled()
  })

})
