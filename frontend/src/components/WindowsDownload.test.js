// @vitest-environment happy-dom
import { mount, flushPromises } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import WindowsDownload from './WindowsDownload.vue'

const source = 'c'.repeat(40)
const record = {
  schemaVersion: 1, appId: 'com.wotbtools.desktop', channel: 'preview', os: 'win32', arch: 'x64',
  version: '0.9.0', releaseId: 'preview-x64-0.9.0', file: 'WoTBTools-preview-0.9.0-x64-Setup.exe',
  delivery: 'share', url: 'https://cloud.tsinghua.edu.cn/d/example/', publisher: 'CN=Example', pin: 'b'.repeat(64), source, frontendSource: source,
  minimumOs: 'Windows 10', size: 123, sha256: 'a'.repeat(64),
}
const download = { ...record, enabled: true }
const trust = { ...download }
let wrapper
afterEach(() => { wrapper?.unmount(); vi.unstubAllGlobals() })
async function render(config = trust, value = download) {
  vi.stubGlobal('location', new URL('https://wotbtools.com/download/windows'))
  const fetch = vi.fn(async url => Response.json(url === '/windows-trust.json' ? config : value))
  vi.stubGlobal('fetch', fetch)
  wrapper = mount(WindowsDownload, { global: { mocks: { $t: key => key } } })
  await flushPromises()
  return fetch
}
it('keeps the installer unavailable until the website explicitly trusts a release', async () => {
  const fetch = await render({ enabled: false })
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(wrapper.find('a').exists()).toBe(false)
})
it('shows the preview warning, fingerprints and verified share link', async () => {
  const fetch = await render()
  await vi.waitFor(() => expect(wrapper.text()).toContain('windowsPreviewNotice'))
  expect(fetch.mock.calls[1][0]).toBe('https://assets.wotbtools.com/windows/preview/x64/download.json')
  expect(wrapper.text()).toContain(record.pin)
  expect(wrapper.text()).toContain(record.sha256)
  expect(wrapper.get('.app-button').attributes('href')).toBe(record.url)
})
it.each([
  { url: 'https://cloud.tsinghua.edu.cn/d/another/' },
  { sha256: 'd'.repeat(64) },
  { size: 124 },
  { source: 'e'.repeat(40), frontendSource: 'e'.repeat(40) },
  { frontendSource: 'f'.repeat(40) },
  { version: '0.9.1', releaseId: 'preview-x64-0.9.1', file: 'WoTBTools-preview-0.9.1-x64-Setup.exe' },
])('keeps the preview closed for a different release %o', async change => {
  await render(trust, { ...download, ...change })
  await vi.waitFor(() => expect(wrapper.text()).toContain('windowsUnavailable'))
  expect(wrapper.find('.app-button').exists()).toBe(false)
})
