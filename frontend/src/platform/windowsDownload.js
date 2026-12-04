export function windowsDownload(r) {
  if (!r || r.enabled !== true || r.schemaVersion !== 1 || r.appId !== 'com.wotbtools.desktop' ||
      r.channel !== 'stable' || r.os !== 'win32' || r.arch !== 'x64' ||
      typeof r.version !== 'string' || !/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(r.version) ||
      !Number.isSafeInteger(r.size) || r.size <= 0 || typeof r.publisher !== 'string' ||
      !r.publisher.trim() || r.publisher.length > 512 || typeof r.minimumOs !== 'string' || !r.minimumOs ||
      typeof r.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(r.sha256)) return null
  const file = 'WoTBTools-' + r.version + '-x64-Setup.exe'
  if (r.file !== file || r.releaseId !== 'windows-x64-' + r.version) return null
  return r.url === 'https://assets.wotbtools.com/windows/stable/x64/' + file &&
    typeof r.pin === 'string' && /^[a-f0-9]{64}$/.test(r.pin) ? r : null
}

// The website deploys the pin and public key independently of the download origin.
export async function verifiedWindowsDownload(value, trust) {
  const record = windowsDownload(value)
  if (!record || trust?.enabled !== true || record.pin !== trust.pin ||
      record.publisher !== 'CN=WotBTools, OU=WotBTools, O=WotBTools') return null
  try {
    const decode = text => Uint8Array.from(atob(text), c => c.charCodeAt(0))
    const key = await crypto.subtle.importKey('spki', decode(trust.spki),
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])
    const fields = Object.keys(record).filter(k => k !== 'signature' && k !== 'enabled').sort().map(k => [k, record[k]])
    const bytes = new TextEncoder().encode(JSON.stringify(fields))
    return await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, decode(record.signature), bytes) ? record : null
  } catch { return null }
}
