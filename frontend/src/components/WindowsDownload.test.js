// @vitest-environment happy-dom
import { generateKeyPairSync, sign, webcrypto } from 'node:crypto'
import { mount, flushPromises } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import WindowsDownload from './WindowsDownload.vue'

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const trust = { enabled: true, channel: 'preview', publisher: 'CN=Example', pin: 'b'.repeat(64),
  spki: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') }
const record = {
  schemaVersion: 1, appId: 'com.wotbtools.desktop', channel: 'preview', os: 'win32', arch: 'x64',
  version: '0.9.0', releaseId: 'preview-x64-0.9.0', file: 'WoTBTools-preview-0.9.0-x64-Setup.exe',
  delivery: 'share', url: 'https://share.example/public/file', publisher: trust.publisher, pin: trust.pin,
  minimumOs: 'Windows 10', size: 123, sha256: 'a'.repeat(64),
}
const bytes = JSON.stringify(Object.keys(record).sort().map(k => [k, record[k]]))
const download = { ...record, enabled: true, signature: sign('sha256', Buffer.from(bytes), privateKey).toString('base64') }
let wrapper
afterEach(() => { wrapper?.unmount(); vi.unstubAllGlobals() })
async function render(page, config = trust, value = download) {
  vi.stubGlobal('location', new URL('https://wotbtools.com/download/windows'))
  vi.stubGlobal('crypto', webcrypto)
  const fetch = vi.fn(async url => Response.json(url === '/windows-trust.json' ? config : value))
  vi.stubGlobal('fetch', fetch)
  wrapper = mount(WindowsDownload, { props: { page }, global: { mocks: { $t: key => key } } })
  await flushPromises()
  return fetch
}
it('keeps the homepage closed until the website explicitly trusts a release', async () => {
  const fetch = await render(false, { enabled: false })
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(wrapper.find('a').exists()).toBe(false)
})
it('keeps one website entry even when the installer is on a share', async () => {
  await render(false)
  await vi.waitFor(() => expect(wrapper.get('a').attributes('href')).toBe('/download/windows'))
})
it('shows the preview warning, fingerprints and verified share link', async () => {
  const fetch = await render(true)
  await vi.waitFor(() => expect(wrapper.text()).toContain('windowsPreviewNotice'))
  expect(fetch.mock.calls[1][0]).toBe('https://assets.wotbtools.com/windows/preview/x64/download.json')
  expect(wrapper.text()).toContain(record.pin)
  expect(wrapper.text()).toContain(record.sha256)
  expect(wrapper.get('.app-button').attributes('href')).toBe(record.url)
})
it('does not expose a substituted share URL', async () => {
  await render(true, trust, { ...download, url: 'https://other.example/' })
  await vi.waitFor(() => expect(wrapper.text()).toContain('windowsUnavailable'))
  expect(wrapper.find('.app-button').exists()).toBe(false)
})
