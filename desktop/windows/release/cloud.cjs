// Authenticated API requests never follow redirects. Never surface a response body or signed URL.
const { openAsBlob } = require('node:fs')
const { requireValue: check } = require('./policy.cjs')
const origin = 'https://cloud.tsinghua.edu.cn'
async function json(response) {
  check(response.status === 200 && response.headers.get('content-type')?.includes('application/json'),
    'Cloud API unavailable (HTTP ' + response.status + ')')
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    check(size <= 4194304, 'Cloud response too large')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks))
}
async function upload(record, file, config, request = fetch) {
  const { CLOUD_TOKEN: token, CLOUD_REPO: repo, CLOUD_DIR: dir } = config
  check(/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(repo) && token &&
    typeof dir === 'string' && dir.startsWith('/') && !/[\\\r\n]/.test(dir) &&
    !dir.split('/').some(x => x === '.' || x === '..'), 'Missing scoped Windows cloud configuration')
  const api = origin + '/api2/repos/' + repo + '/'
  const headers = { Authorization: 'Token ' + token, 'User-Agent': 'WoTBTools-Preview/1.0' }
  const call = async (url, options = {}) => json(await request(url, {
    headers, redirect: 'error', signal: AbortSignal.timeout(300000), ...options,
  }))
  const path = '?p=' + encodeURIComponent(dir)
  async function exists() {
    const entries = await call(api + 'dir/' + path)
    check(Array.isArray(entries) && entries.every(x => typeof x.name === 'string'), 'Unknown directory')
    const matches = entries.filter(x => x.name.toLowerCase() === record.file.toLowerCase())
    if (!matches.length) return false
    check(matches.length === 1 && matches[0].name === record.file && matches[0].type === 'file' &&
      matches[0].size === record.size, 'Cloud name conflict')
    return true // Caller must still verify the full anonymous download and signature.
  }
  if (await exists()) return 'existing'
  const link = new URL(await call(api + 'upload-link/' + path))
  check(link.origin === origin && !link.username && !link.password && !link.search && !link.hash &&
    /^\/seafhttp\/upload-api\/[a-zA-Z0-9_-]+\/?$/.test(link.pathname), 'Unexpected upload endpoint')
  const body = new FormData()
  body.set('parent_dir', dir)
  body.set('replace', '0')
  body.set('file', await openAsBlob(file), record.file)
  let result
  try {
    result = await call(link.href + '?ret-json=1', { method: 'POST', body })
  } catch {
    // Never repeat a possibly committed POST. Reconcile the exact path, then require public verification.
    check(await exists(), 'Upload uncertain. Check quota and retry the archived version.')
    return 'recovered'
  }
  check(Array.isArray(result) && result.length === 1 && result[0].name === record.file &&
    result[0].size === record.size && typeof result[0].id === 'string', 'Unexpected upload or automatic rename')
  return 'uploaded'
}
module.exports = { upload }

async function main(env) {
  const { join } = require('node:path')
  const { readFileSync, appendFileSync } = require('node:fs')
  const { hashes } = require('./policy.cjs')
  const folder = join(env.RUNNER_TEMP, 'windows-input', 'preview', env.BUILD_COMMIT)
  const record = JSON.parse(readFileSync(join(folder, 'release.json')))
  check(record.source === env.BUILD_COMMIT && record.version === env.VERSION &&
    record.file === 'WoTBTools-preview-' + env.VERSION + '-x64-Setup.exe' &&
    record.sha256 === env.SMOKE_SHA, 'Mismatch')
  const file = join(folder, record.file)
  check((await hashes(file)).sha256 === env.SMOKE_SHA, 'Changed archive')
  const result = await upload(record, file, env)
  appendFileSync(env.GITHUB_STEP_SUMMARY, 'Cloud transfer: ' + result + '. Anonymous verification follows.\n')
}
if (require.main === module) main(process.env).catch(() => {
  console.error('Cloud transfer failed. Check smoke digests, scoped credentials, exact path and quota. Never overwrite.')
  process.exitCode = 1
})
