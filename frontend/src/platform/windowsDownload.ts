function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function windowsDownload(r: unknown) {
  if (!object(r) || r.enabled !== true || r.schemaVersion !== 1 || r.appId !== 'com.wotbtools.desktop' ||
      (r.channel !== 'stable' && r.channel !== 'preview') || r.os !== 'win32' || r.arch !== 'x64' ||
      typeof r.version !== 'string' || !/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(r.version) ||
      typeof r.size !== 'number' || !Number.isSafeInteger(r.size) || r.size <= 0 || typeof r.publisher !== 'string' ||
      !r.publisher.trim() || r.publisher.length > 512 || typeof r.minimumOs !== 'string' || !r.minimumOs ||
      typeof r.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(r.sha256)) return null
  const preview = r.channel === 'preview'
  const version = r.version.split('.').map(Number)
  if (version.some(n => n > 65535) || version.join('.') !== r.version || preview !== (version[0] === 0)) return null
  const file = 'WoTBTools-' + (preview ? 'preview-' : '') + r.version + '-x64-Setup.exe'
  if (r.file !== file || r.releaseId !== (preview ? 'preview' : 'windows') + '-x64-' + r.version ||
      typeof r.pin !== 'string' || !/^[a-f0-9]{64}$/.test(r.pin) || typeof r.url !== 'string') return null
  const share = preview && r.delivery === 'share'
  if (share) {
    try {
      const url = new URL(r.url)
      if (url.origin !== 'https://cloud.tsinghua.edu.cn' || !/^\/d\/[a-zA-Z0-9]+\/$/.test(url.pathname) || url.search || url.hash || url.username || url.password || url.href !== r.url || r.url.length > 2048) return null
    } catch { return null }
  } else if ((preview && r.delivery !== 'aliyun') ||
             r.url !== 'https://assets.wotbtools.com/windows/' + r.channel + '/x64/' + file) return null
  return { version: r.version, minimumOs: r.minimumOs, publisher: r.publisher, file, url: r.url,
    size: r.size, sha256: r.sha256, pin: r.pin, preview, share }

}

// The website independently selects the channel and expected Authenticode identity.
// Download metadata is advisory. Only the native updater may verify and execute a file.
export function verifiedWindowsDownload(value: unknown, trust: unknown) {
  const record = windowsDownload(value)
  if (!record || !object(value) || !object(trust) || trust.enabled !== true ||
      value.channel !== trust.channel || record.pin !== trust.pin || record.publisher !== trust.publisher) return null
  if ('schemaVersion' in trust || 'mode' in trust) {
    if (trust.schemaVersion !== 2 || trust.mode !== 'preview-policy' || !record.preview || !record.share ||
        ['version', 'source', 'sha256', 'size', 'url'].some(key => key in trust) ||
        !Array.isArray(trust.directories) || !trust.directories.includes(record.url) ||
        !trust.directories.every(url => typeof url === 'string' && /^https:\/\/cloud\.tsinghua\.edu\.cn\/d\/[a-zA-Z0-9]+\/$/.test(url)) ||
        typeof value.source !== 'string' || !/^[a-f0-9]{40}$/.test(value.source) ||
        value.source !== value.frontendSource || typeof value.sha512 !== 'string' ||
        !/^[A-Za-z0-9+/]{85}[AQgw]==$/.test(value.sha512)) return null
    return record
  }
  if (record.preview && (
    typeof value.source !== 'string' || !/^[a-f0-9]{40}$/.test(value.source) ||
    value.source !== value.frontendSource || value.source !== trust.source ||
    record.version !== trust.version || record.sha256 !== trust.sha256 ||
    record.size !== trust.size || record.url !== trust.url
  )) return null
  return record
}

export function windowsDownloadLinks(release: NonNullable<ReturnType<typeof verifiedWindowsDownload>>) {
  if (!release.share) return { installerUrl: release.url, archiveUrl: null }

  // Match the public share readback used when promoting a Preview release.
  const installerUrl = new URL('files/?p=/' + encodeURIComponent(release.file) + '&dl=1', release.url).href
  return { installerUrl, archiveUrl: release.url }
}
