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
function exact(value) {
  const { enabled, channel, publisher, pin, version, source, sha256, size, url } = value
  return { enabled, channel, publisher, pin, version, source, sha256, size, url }
}
const trust = exact(download)
const installerUrl = record.url + 'files/?p=/WoTBTools-preview-0.9.0-x64-Setup.exe&dl=1'
const nextDownload = {
  ...download, version: '0.9.1', releaseId: 'preview-x64-0.9.1', file: 'WoTBTools-preview-0.9.1-x64-Setup.exe',
  sha256: 'd'.repeat(64), size: 124,
}
let wrapper
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})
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
it('links directly to the verified Preview EXE and offers the share as a separate fallback', async () => {
  const fetch = await render()
  await vi.waitFor(() => expect(wrapper.text()).toContain('windowsPreviewNotice'))
  expect(fetch.mock.calls[1][0]).toBe('https://assets.wotbtools.com/windows/preview/x64/download.json')
  expect(wrapper.text()).toContain(record.pin)
  expect(wrapper.text()).toContain(record.sha256)
  const installer = wrapper.get('a.windows-download-action')
  expect(installer.text()).toBe('windowsPreviewInstaller')
  expect(installer.attributes()).toMatchObject({
    href: installerUrl, target: '_blank', rel: 'noopener noreferrer', 'aria-describedby': 'windows-download-help',
  })
  expect(installer.attributes('download')).toBeUndefined()
  expect(wrapper.get('a[href="#windows-download-archive"]').text()).toBe('windowsArchiveTitle')
  expect(wrapper.get('#windows-download-archive a').attributes('href')).toBe(record.url)
  expect(wrapper.get('details').attributes('open')).toBeUndefined()
  expect(fetch).toHaveBeenCalledTimes(2)
})

it.each([
  { ...download, delivery: 'aliyun', url: 'https://assets.wotbtools.com/windows/preview/x64/' + record.file },
  {
    ...download, channel: 'stable', version: '1.2.3', releaseId: 'windows-x64-1.2.3',
    file: 'WoTBTools-1.2.3-x64-Setup.exe', url: 'https://assets.wotbtools.com/windows/stable/x64/WoTBTools-1.2.3-x64-Setup.exe',
  },
])('uses the canonical $channel asset URL without a share fallback', async value => {
  await render(exact(value), value)
  const link = wrapper.get('a.windows-download-action')
  expect(link.attributes('href')).toBe(value.url)
  expect(link.text()).toBe(value.channel === 'preview' ? 'windowsPreviewInstaller' : 'windowsInstaller')
  expect(wrapper.findAll('a')).toHaveLength(1)
})

it.each([
  { url: 'https://cloud.tsinghua.edu.cn/d/another/' },
  { sha256: 'd'.repeat(64) },
  { size: 124 },
  { source: 'e'.repeat(40), frontendSource: 'e'.repeat(40) },
  { frontendSource: 'f'.repeat(40) },
  nextDownload,
])('keeps the preview closed for a different release %o', async change => {
  await render(trust, { ...download, ...change })
  expect(wrapper.get('[role=status]').text()).toBe('windowsError')
  expect(wrapper.get('button').text()).toBe('windowsRetry')
  expect(wrapper.find('a').exists()).toBe(false)
})

it('keeps direct and archive links across Preview versions under one explicit policy', async () => {
  const policy = {
    enabled: true, schemaVersion: 2, mode: 'preview-policy', channel: 'preview',
    publisher: record.publisher, pin: record.pin, directories: [record.url],
  }
  const sha512 = 'A'.repeat(86) + '=='
  const fetch = await render(policy, { ...download, sha512 })
  expect(wrapper.get('a.windows-download-action').attributes('href')).toBe(installerUrl)
  fetch.mockResolvedValueOnce(Response.json(policy)).mockResolvedValueOnce(Response.json({
    ...nextDownload, sha512, publication: { schema: 2, revision: 2 },
  }))
  await wrapper.get('.windows-download-options button').trigger('click')
  await flushPromises()
  expect(wrapper.get('a.windows-download-action').attributes('href')).toContain(nextDownload.file)
  expect(wrapper.get('#windows-download-archive a').attributes('href')).toBe(record.url)
  expect(wrapper.text()).toContain(nextDownload.sha256)
})

it('honors a withdrawn pointer while website trust remains enabled', async () => {
  const fetch = await render()
  fetch.mockResolvedValueOnce(Response.json(trust)).mockResolvedValueOnce(Response.json({ enabled: false }))
  await wrapper.get('.windows-download-options button').trigger('click')
  await flushPromises()
  expect(wrapper.get('[role=status]').text()).toBe('windowsUnavailable')
  expect(wrapper.find('a').exists()).toBe(false)
})

it('clears both links on retry and exposes the next version only when both records match', async () => {
  const fetch = await render()
  const copy = Promise.withResolvers()
  copyText.mockReturnValueOnce(copy.promise)
  await wrapper.get('details button').trigger('click')
  fetch.mockResolvedValueOnce(Response.json(exact(nextDownload))).mockResolvedValueOnce(Response.json(download))
  await wrapper.get('.windows-download-options button').trigger('click')
  await flushPromises()
  expect(wrapper.get('[role=status]').text()).toBe('windowsError')
  expect(wrapper.find('a').exists()).toBe(false)

  fetch.mockResolvedValueOnce(Response.json(exact(nextDownload))).mockResolvedValueOnce(Response.json(nextDownload))
  await wrapper.get('button').trigger('click')
  await flushPromises()
  expect(wrapper.get('a.windows-download-action').attributes('href')).toBe(
    record.url + 'files/?p=/WoTBTools-preview-0.9.1-x64-Setup.exe&dl=1',
  )
  expect(wrapper.get('#windows-download-archive a').attributes('href')).toBe(record.url)
  expect(wrapper.text()).toContain(nextDownload.sha256)
  copy.resolve(true)
  await flushPromises()
  expect(wrapper.get('details [role=status]').text()).toBe('')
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
  expect(wrapper.get('a.windows-download-action').attributes('href')).toBe(installerUrl)
  expect(fetch.mock.calls[1][1].signal).not.toBe(fetch.mock.calls[0][1].signal)
})

it('clears both links on timeout and ignores the timed-out response during a new lookup', async () => {
  const fetch = await render()
  vi.useFakeTimers()
  const oldPointer = Promise.withResolvers()
  fetch.mockResolvedValueOnce(Response.json(trust)).mockReturnValueOnce(oldPointer.promise)
  await wrapper.get('.windows-download-options button').trigger('click')
  expect(wrapper.get('[role=status]').text()).toBe('windowsLoading')
  expect(wrapper.find('a').exists()).toBe(false)
  await vi.advanceTimersByTimeAsync(5000)
  expect(fetch.mock.calls[3][1].signal.aborted).toBe(true)
  expect(wrapper.get('[role=status]').text()).toBe('windowsError')
  expect(wrapper.find('a').exists()).toBe(false)

  const newPointer = Promise.withResolvers()
  fetch.mockResolvedValueOnce(Response.json(exact(nextDownload))).mockReturnValueOnce(newPointer.promise)
  await wrapper.get('button').trigger('click')
  oldPointer.resolve(Response.json(download))
  await vi.advanceTimersByTimeAsync(0)
  expect(wrapper.get('[role=status]').text()).toBe('windowsLoading')
  expect(wrapper.find('a').exists()).toBe(false)
  newPointer.resolve(Response.json(nextDownload))
  await vi.advanceTimersByTimeAsync(0)
  expect(wrapper.get('a.windows-download-action').attributes('href')).toContain(nextDownload.file)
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

it('does not render a nested <main> landmark inside ViewHost', async () => {
  await render()
  expect(wrapper.element.tagName).not.toBe('MAIN')
  expect(wrapper.find('main').exists()).toBe(false)
})
