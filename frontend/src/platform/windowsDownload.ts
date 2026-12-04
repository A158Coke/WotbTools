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
      if (url.protocol !== 'https:' || url.username || url.password || url.href !== r.url || r.url.length > 2048) return null
    } catch { return null }
  } else if ((preview && r.delivery !== 'aliyun') ||
             r.url !== 'https://assets.wotbtools.com/windows/' + r.channel + '/x64/' + file) return null
  return { version: r.version, minimumOs: r.minimumOs, publisher: r.publisher, file, url: r.url,
    size: r.size, sha256: r.sha256, pin: r.pin, preview, share }

}

// The website deploys the pin and public key independently of the download origin.
export async function verifiedWindowsDownload(value: unknown, trust: unknown) {
  const record = windowsDownload(value)
  if (!record || !object(value) || typeof value.signature !== 'string' ||
      !object(trust) || typeof trust.spki !== 'string' || trust.enabled !== true || record.pin !== trust.pin ||
      value.channel !== trust.channel || record.publisher !== trust.publisher) return null
  try {
    const decode = (text: string) => Uint8Array.from(atob(text), c => c.charCodeAt(0))
    const key = await crypto.subtle.importKey('spki', decode(trust.spki),
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])
    const fields = Object.keys(value).filter(k => k !== 'signature' && k !== 'enabled').sort().map(k => [k, value[k]])
    const bytes = new TextEncoder().encode(JSON.stringify(fields))
    return await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, decode(value.signature), bytes) ? record : null
  } catch { return null }
}
