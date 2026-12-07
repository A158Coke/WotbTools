const fs = require('node:fs')
const { spawn } = require('node:child_process')
const { pipeline } = require('node:stream/promises')
const { Readable } = require('node:stream')
const { createHash } = require('node:crypto')
const { join } = require('node:path')
const { requireValue, hashes, filename } = require('./policy.cjs')

// The remote account is restricted to windows-release-receive.py. No shell or arbitrary path.
async function send(track, kind, version, value) {
  const protocol = track === 'preview' && kind === 'v2'
  filename(version)
  const env = process.env
  requireValue(['stable', 'preview'].includes(track) && (protocol || ['installer', 'record', 'feed', 'download', 'withdraw'].includes(kind)),
    'Unknown publication operation')
  requireValue(/^[a-zA-Z0-9.-]+$/.test(env.WINDOWS_ORIGIN_HOST || '') &&
    /^[a-z_][a-z0-9_-]*$/.test(env.WINDOWS_ORIGIN_USER || '') &&
    /^[0-9]{1,5}$/.test(env.WINDOWS_ORIGIN_PORT || ''), 'Missing dedicated origin configuration')
  const file = kind === 'installer'
  const bytes = file ? null : Buffer.from(kind === 'withdraw' ? 'withdraw' : JSON.stringify(value))
  const { size, sha256 } = file ? await hashes(value) :
    { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
  const ssh = spawn(join(env.SystemRoot, 'System32/OpenSSH/ssh.exe'), [
    '-F', 'NUL', '-T', '-p', env.WINDOWS_ORIGIN_PORT, '-l', env.WINDOWS_ORIGIN_USER,
    '-i', env.WINDOWS_IDENTITY_FILE, '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes',
    '-o', 'ForwardAgent=no', '-o', 'StrictHostKeyChecking=yes', '-o', 'HostKeyAlias=windows-origin',
    '-o', 'UserKnownHostsFile=' + env.WINDOWS_KNOWN_HOSTS, '-o', 'GlobalKnownHostsFile=NUL',
    '-o', 'ConnectTimeout=20', env.WINDOWS_ORIGIN_HOST, protocol ? 'preview-v2' : [track, kind, version, size, sha256].join(' '),
  ], { windowsHide: true, timeout: 900000, stdio: ['pipe', protocol ? 'pipe' : 'ignore', 'inherit'] })
  let output = ''
  ssh.stdout?.on('data', chunk => {
    output += chunk
    if (output.length > 65536) ssh.kill()
  })
  await Promise.all([
    new Promise((resolve, reject) => {
      ssh.once('error', reject)
      ssh.once('close', code => code === 0 ? resolve() : reject(new Error('Origin refused publication')))
    }),
    pipeline(file ? fs.createReadStream(value) : Readable.from([bytes]), ssh.stdin),
  ])
  if (protocol) {
    const receipt = JSON.parse(output)
    requireValue(receipt.protocol === 2 && receipt.state?.publication?.schema === 2, 'Receiver not ready')
    return receipt
  }
}

// Resolve the public directory using the same download form as the Android mirror.
// Never log transient redirect URLs or treat a share landing page as installer bytes.
async function shareResponse(record, request = fetch) {
  const directory = new URL(record.url)
  requireValue(directory.origin === 'https://cloud.tsinghua.edu.cn' &&
    /^\/d\/[a-zA-Z0-9]+\/$/.test(directory.pathname) && !directory.search && !directory.hash,
  'Unsupported automatic share readback')
  let url = new URL('files/?p=/' + encodeURIComponent(record.file) + '&dl=1', directory)
  for (let hop = 0; hop <= 4; hop++) {
    const response = await request(url, { headers: { 'User-Agent': 'Mozilla/5.0 WoTBTools-Preview' }, redirect: 'manual', signal: AbortSignal.timeout(600000) })
    if (response.status === 200) {
      requireValue(!response.headers.get('content-type')?.includes('text/html'), 'Expected installer bytes')
      return response
    }
    const location = response.headers.get('location')
    requireValue([301, 302, 303, 307, 308].includes(response.status) && location, 'Public file unavailable')
    url = new URL(location, url)
    requireValue(url.origin === directory.origin && !url.username && !url.password, 'Unexpected mirror redirect')
  }
  throw new Error('Too many mirror redirects')
}
module.exports = { send, shareResponse }
