import { spawn, spawnSync } from 'node:child_process'
import { closeSync, existsSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { findChrome } from '../../../frontend/scripts/browser-chrome.mjs'

const windows = process.platform === 'win32'
const allowed = /^(PATH|PATHEXT|SystemRoot|ComSpec|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMFILES(\(X86\))?|TEMP|TMP|TMPDIR|LANG|LC_ALL|PNPM_HOME|XDG_CACHE_HOME|XDG_DATA_HOME|CHROME_BIN|PYTHONUTF8)$/i
export function environment() {
  return { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => allowed.test(k))),
    CI: 'true', WOTB_PREFLIGHT_GROUP: '1', COREPACK_ENABLE_NETWORK: '0', npm_config_offline: 'true',
    GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'file', GIT_NO_LAZY_FETCH: '1', PYTHONUTF8: '1' }
}

function version(cmd, args = ['--version'], cwd, extra = {}) {
  const p = spawnSync(cmd, args, { cwd, timeout: cmd === 'wsl.exe' ? 20000 : 5000,
    encoding: 'utf8', env: { ...environment(), ...extra }, windowsHide: true })
  return p.status === 0 ? p.stdout.trim().split('\n')[0] : null
}

// Even --version can activate a package-manager shim. Probe only inside the copy.
export const packageVersion = root => version('pnpm', ['--version'], join(root, 'frontend'))

// These two fixtures run POSIX shell scripts from Python. Native Windows Python
// can resolve System32/bash.exe ahead of Git Bash and translates stdin to CRLF.
export function configureDeployment(checks, tools, root, distro, readVersion = version) {
  if (tools.platform !== 'win32' || !distro) return
  const rows = checks.filter(c => c.requiredByLocalProfile &&
    ['test_frontend_builder', 'test_frontend_image_identity'].includes(c.checkId))
  if (!rows.length) return
  const prefix = cwd => ['--distribution', distro, '--cd', cwd, '--exec', 'env', '-i',
    'PATH=/usr/local/bin:/usr/bin:/bin', 'HOME=/nonexistent', 'LANG=C.UTF-8', 'CI=true', 'PYTHONUTF8=1',
    'GIT_ALLOW_PROTOCOL=file', 'GIT_TERMINAL_PROMPT=0', 'GIT_NO_LAZY_FETCH=1']
  const probe = (...args) => readVersion('wsl.exe', [...prefix(root), ...args], root)
  tools.wsl = { distro, python3: probe('python3', '--version'),
    yaml: probe('python3', '-c', 'import yaml; print(yaml.__version__)'), bash: probe('bash', '--version') }
  for (const row of rows) {
    row.argv = [...prefix('@checkout'), row.executable, ...row.argv]
    row.executable = 'wsl.exe'
  }
}

export function capabilities(root) {
  let chrome
  try { chrome = findChrome() } catch { /* reported below */ }
  const zip = process.env.WOTB_AGENT_ARTIFACT_FILE
  return { platform: process.platform, node: process.versions.node, git: version('git'), bash: version('bash'),
    python3: version('python3'), yaml: version('python3', ['-c', 'import yaml; print(yaml.__version__)']),
    pnpm: 'verify_at_run',
    chrome: chrome || null, chromeVersion: !chrome ? null : windows
      ? version('powershell.exe', ['-NoProfile', '-Command',
        '(Get-Item -LiteralPath $env:CHROME_BIN).VersionInfo.ProductVersion'], root, { CHROME_BIN: chrome })
      : version(chrome),
    localZip: Boolean(zip && existsSync(zip)) }
}

function killTree(child) {
  if (!child.pid) return
  if (windows) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { timeout: 5000, windowsHide: true })
    if (child.exitCode == null) child.kill()
  } else {
    try { process.kill(-child.pid, 'SIGKILL') } catch { /* group exited */ }
  }
}

export async function execute(command, cwd, env, log, timeout, signal) {
  const fd = openSync(log, 'wx')
  try {
    return await new Promise(resolve => {
      const child = spawn(command[0], command.slice(1), {
        cwd, env, detached: !windows, windowsHide: true, stdio: ['ignore', fd, fd],
      })
      let done = false
      function finish(code, reason, terminate = false, exitSignal = null) {
        if (done) return
        done = true
        clearTimeout(timer)
        signal.removeEventListener('abort', interrupt)
        if (terminate || !windows) killTree(child)
        if (terminate) child.unref()
        resolve({ rawExitCode: code, reasonCode: reason, exitSignal })
      }
      const interrupt = () => finish(null, 'interrupted', true)
      const timer = setTimeout(() => finish(null, 'timeout', true), timeout)
      child.once('error', () => finish(null, 'missing_tool'))
      child.once('exit', (code, sig) => finish(code, code === 0 ? 'ok' : 'check_failed', false, sig))
      signal.addEventListener('abort', interrupt)
      if (signal.aborted) interrupt()
    })
  } finally { closeSync(fd) }
}
