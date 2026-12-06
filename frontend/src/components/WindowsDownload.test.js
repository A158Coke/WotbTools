// @vitest-environment happy-dom
import { mount, flushPromises } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import WindowsDownload from './WindowsDownload.vue'
import { copyText } from '../utils/clipboard.js'

vi.mock('../utils/clipboard.js', () => ({ copyText: vi.fn() }))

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
afterEach(() => { wrapper?.unmount(); wrapper = undefined; vi.unstubAllGlobals(); vi.resetAllMocks() })
function mountWithFetch(fetch) {
  vi.stubGlobal('location', new URL('https://wotbtools.com/download/windows'))
  vi.stubGlobal('fetch', fetch)
  wrapper = mount(WindowsDownload, { global: { mocks: { $t: key => key, $n: value => String(value) } } })
}
async function render(config = trust, value = download) {
  const fetch = vi.fn(async url => Response.json(url === '/windows-trust.json' ? config : value))
  mountWithFetch(fetch)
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
  expect(wrapper.get('a').attributes('href')).toBe(record.url)
  expect(wrapper.get('details').attributes('open')).toBeUndefined()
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


it('shows loading and retries a failed lookup without exposing a download link', async () => {
  let finish
  const fetch = vi.fn(async url => Response.json(url === '/windows-trust.json' ? trust : download))
  fetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  mountWithFetch(fetch)
  expect(wrapper.get('[role=status]').text()).toBe('windowsLoading')
  expect(wrapper.find('a').exists()).toBe(false)
  finish(new Response(null, { status: 503 }))
  await flushPromises()
  expect(wrapper.get('[role=status]').text()).toBe('windowsError')
  expect(wrapper.find('a').exists()).toBe(false)
  await wrapper.get('button').trigger('click')
  await flushPromises()
  expect(wrapper.get('a').attributes('href')).toBe(record.url)
  expect(fetch.mock.calls[1][1].signal).not.toBe(fetch.mock.calls[0][1].signal)
})

it('cancels on unmount and ignores stale trust data', async () => {
  let finish
  const fetch = vi.fn(() => new Promise(resolve => { finish = resolve }))
  mountWithFetch(fetch)
  wrapper.unmount()
  wrapper = undefined
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(true)
  finish(Response.json(trust))
  await flushPromises()
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('copies each unmodified digest and shows the actual clipboard result', async () => {
  await render()
  copyText.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
  const [installer, certificate] = wrapper.findAll('details button')
  await installer.trigger('click')
  await flushPromises()
  expect(copyText).toHaveBeenNthCalledWith(1, record.sha256)
  expect(wrapper.get('details [role=status]').text()).toBe('windowsCopied')
  await certificate.trigger('click')
  await flushPromises()
  expect(copyText).toHaveBeenNthCalledWith(2, record.pin)
  expect(wrapper.get('details [role=status]').text()).toBe('windowsCopyFailed')
})
