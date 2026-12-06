import type { CompareIdentity } from './protocol'

export interface AssetEntry {
  path: string
  bytes: number
  sha256: string
}

export interface InputPack {
  identity: CompareIdentity
  root: string
  entries: AssetEntry[]
}

const SHA256 = /^[0-9a-f]{64}$/
const lanes = 12

function assetUrl(origin: string, dataset: string, path: string) {
  const parts = path.split('/')
  if (parts.some(part => !part || part === '.' || part === '..' || /[\\\u0000-\u001f]/.test(part))) {
    throw new Error(`Invalid manifest path: ${path}`)
  }
  return `${origin}/v/${encodeURIComponent(dataset)}/${parts.map(encodeURIComponent).join('/')}`
}

async function sha256(bytes: ArrayBuffer) {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

async function getBytes(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { credentials: 'omit', ...options })
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
  return response.arrayBuffer()
}

export async function loadPackIdentity(origin: string, identity: CompareIdentity) {
  const path = (name: string) => assetUrl(origin, identity.dataset, name)
  const [version, manifest] = await Promise.all([
    getBytes(path('version.json'), { cache: 'no-cache' }),
    getBytes(path('manifest.json'), { cache: 'no-cache' }),
  ])
  if (await sha256(manifest) !== identity.manifestSha256) {
    throw new Error(`${identity.dataset}: manifest.json 与目录中的版本身份不一致`)
  }
  return { version, manifest }
}

export async function stageInputs(
  origin: string, packs: InputPack[], write: (path: string, bytes: Uint8Array) => void,
) {
  const groups = new Map<string, Array<{ entry: AssetEntry; url: string; destination: string }>>()
  for (const pack of packs) {
    for (const entry of pack.entries) {
      if (!SHA256.test(entry.sha256) || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0) {
        throw new Error(`${pack.identity.dataset}: invalid manifest entry ${entry.path}`)
      }
      const group = groups.get(entry.sha256) ?? []
      group.push({
        entry,
        url: assetUrl(origin, pack.identity.dataset, entry.path),
        destination: `${pack.root}/${entry.path}`,
      })
      groups.set(entry.sha256, group)
    }
  }
  const pending = groups.values()
  const abort = new AbortController()
  let failure: unknown
  await Promise.all(Array.from({ length: Math.min(lanes, groups.size) }, async () => {
    try {
      for (const group of pending) {
        if (abort.signal.aborted) return
        const { entry, url } = group[0]
        // A published dataset alias can move during the download. Verify the bytes
        // before making them visible to the comparator.
        const matches = async (bytes: ArrayBuffer) =>
          group.every(item => item.entry.bytes === bytes.byteLength) && await sha256(bytes) === entry.sha256
        let bytes = await getBytes(url, { signal: abort.signal })
        if (!await matches(bytes)) {
          bytes = await getBytes(url, { signal: abort.signal, cache: 'reload' })
          if (!await matches(bytes)) throw new Error(`Comparison input hash mismatch: ${url}`)
        }
        if (abort.signal.aborted) return
        for (const { destination } of group) write(destination, new Uint8Array(bytes))
      }
    } catch (error) {
      if (abort.signal.aborted) return
      failure = error
      abort.abort()
    }
  }))
  if (failure) throw failure
}
