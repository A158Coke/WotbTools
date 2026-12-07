import { expect, it } from 'vitest'
import { verifiedWindowsDownload, windowsDownload, windowsDownloadLinks } from './windowsDownload.js'

const release = {
  enabled: true, schemaVersion: 1, appId: 'com.wotbtools.desktop', channel: 'stable', os: 'win32', arch: 'x64',
  version: '1.2.3', releaseId: 'windows-x64-1.2.3', file: 'WoTBTools-1.2.3-x64-Setup.exe',
  url: 'https://assets.wotbtools.com/windows/stable/x64/WoTBTools-1.2.3-x64-Setup.exe',
  publisher: 'CN=Example', pin: 'b'.repeat(64), minimumOs: 'Windows 10', size: 123, sha256: 'a'.repeat(64),
}
it('only exposes a complete enabled stable installer', () => {
  expect(windowsDownload(release)).toMatchObject({ url: release.url, version: release.version })
  expect(windowsDownload(null)).toBeNull()
  for (const change of [{ enabled: false }, { enabled: undefined }, { version: '1.2.4' }, { channel: 'candidate' },
    { arch: 'arm64' }, { publisher: '' }, { sha256: 'bad' }, { url: release.url.replace('.com/', '.com.example/') }]) {
    expect(windowsDownload({ ...release, ...change })).toBeNull()
  }
})

const source = 'c'.repeat(40)
const preview = {
  ...release, channel: 'preview', delivery: 'share', version: '0.9.0', releaseId: 'preview-x64-0.9.0',
  file: 'WoTBTools-preview-0.9.0-x64-Setup.exe', url: 'https://cloud.tsinghua.edu.cn/d/example/',
  source, frontendSource: source,
}

const exact = { ...preview }
delete exact.schemaVersion

it('derives page URLs without replacing the approved directory in the release record', () => {
  const verified = Object.freeze(verifiedWindowsDownload(preview, exact))
  expect(windowsDownloadLinks(verified)).toEqual({
    installerUrl: 'https://cloud.tsinghua.edu.cn/d/example/files/?p=/WoTBTools-preview-0.9.0-x64-Setup.exe&dl=1',
    archiveUrl: preview.url,
  })
  expect(verified.url).toBe(preview.url)
})

it.each([
  { file: 'WoTBTools-preview-0.9.0-x64-Setup%2Eexe' },
  { pin: 'd'.repeat(64) },
  { publisher: 'CN=Other' },
  { url: preview.url + '?token=private' },
  { url: preview.url + '#archive' },
  { url: preview.url.replace('tsinghua.edu.cn', 'tsinghua.edu.cn.example') },
  { url: preview.url.replace('cloud.', 'account@cloud.') },
  { url: preview.url + 'files/?p=/WoTBTools-preview-0.9.0-x64-Setup.exe&dl=1' },
])('rejects an unauthorized release override %o', change => {
  const value = { ...preview, ...change }
  expect(verifiedWindowsDownload(value, exact)).toBeNull()
  if (change.file || change.url) expect(verifiedWindowsDownload(value, value)).toBeNull()
})
