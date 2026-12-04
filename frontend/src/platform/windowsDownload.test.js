import { expect, it } from 'vitest'
import { windowsDownload } from './windowsDownload.js'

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
