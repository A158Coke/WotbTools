const fs = require('node:fs')
const { join } = require('node:path')
const { pipeline } = require('node:stream/promises')
const { requireValue, checkConfig, verifyRecord, checkUpdate, verifyInstaller } = require('./policy.cjs')

async function get(url, signal) {
  const response = await fetch(url, { redirect: 'error', signal, cache: 'no-store' })
  requireValue(response.status === 200, 'Release unavailable')
  return response
}
async function metadata(url, signal) {
  const response = await get(url, AbortSignal.any([signal, AbortSignal.timeout(30000)]))
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    requireValue(size <= 65536, 'Oversized metadata')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString())
}

// Keep the exact previous signed version outside the installation. Recovery is manual,
// never an exception to the forward-only network update rule.
async function saveRecovery(directory, current, trusted, signal, inspect) {
  const record = verifyRecord(await metadata(trusted.base + current + '/release.json', signal), trusted)
  requireValue(record.version === current, 'Wrong recovery version')
  fs.mkdirSync(directory, { recursive: true })
  const path = join(directory, record.file)
  if (!fs.existsSync(path)) {
    const temp = path + '.part.exe'
    try {
      const response = await get(record.url, signal)
      let bytes = 0
      await pipeline(response.body, async function* (body) {
        for await (const chunk of body) {
          bytes += chunk.length
          requireValue(bytes <= record.size, 'Oversized recovery file')
          yield chunk
        }
      }, fs.createWriteStream(temp), { signal })
      await verifyInstaller(temp, record, trusted, inspect)
      fs.renameSync(temp, path)
    } finally {
      fs.rmSync(temp, { force: true })
    }
  }
  await verifyInstaller(path, record, trusted, inspect)
  return path
}

function configure(updater, trusted, target, inspect) {
  updater.autoDownload = false
  updater.autoInstallOnAppQuit = false
  updater.allowPrerelease = false
  updater.allowDowngrade = false
  updater.disableWebInstaller = true
  updater.disableDifferentialDownload = true
  updater.verifyUpdateCodeSignature = async (names, file) => {
    try {
      requireValue(names.length === 1 && names[0] === trusted.publisher, 'Wrong publisher')
      await verifyInstaller(file, target(), trusted, inspect)
      return null
    } catch { return 'Windows release verification failed' }
  }
}

function updateMenu({ app, dialog, shell }, trusted, directory, dependencies = {}) {
  const { inspect, resources = process.resourcesPath } = dependencies
  const recovery = join(directory, 'Recovery')
  const pending = join(recovery, 'pending.json')
  const current = app.getVersion()
  let active
  const notify = message => dialog.showMessageBox({ message })
  const confirm = async (message, action) => (await dialog.showMessageBox({
    message, buttons: ['取消', action], defaultId: 0, cancelId: 0,
  })).response === 1
  async function check() {
    if (active) return notify('正在检查或下载更新。')
    const controller = active = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15 * 60 * 1000)])
    let token, progress = 0
    const cancel = () => token?.cancel()
    signal.addEventListener('abort', cancel)
    try {
      try {
        const config = require('js-yaml').load(fs.readFileSync(join(resources, 'app-update.yml'), 'utf8'))
        checkConfig(config, trusted)
      } catch {
        return notify('更新配置缺失或与受信发布者不一致。请从官网核对安装包。当前应用仍可使用。')
      }
      const { NsisUpdater, CancellationToken } = dependencies.updater ?? require('electron-updater')
      const updater = new NsisUpdater()
      updater.on('error', () => {})
      updater.on('download-progress', event => { progress = Math.round(event.percent) })
      controller.progress = () => progress
      let target
      configure(updater, trusted, () => target, inspect)
      const allowed = new Set([trusted.base + 'latest.yml'])
      updater.netSession.webRequest.onBeforeRequest((details, reply) => {
        const url = new URL(details.url)
        url.search = ''
        reply({ cancel: signal.aborted || !allowed.has(url.href) })
      })
      const result = await updater.checkForUpdates()
      signal.throwIfAborted()
      requireValue(result, 'Update check unavailable')
      if (!result.isUpdateAvailable) return notify('没有可安装的新版本。当前版本 ' + current)
      target = checkUpdate(result.updateInfo, current, trusted)
      allowed.add(target.url)
      if (!await confirm('发现 Windows x64 ' + target.version + '。将同时保存当前版本的修复安装包。', '下载')) return
      const previous = await saveRecovery(recovery, current, trusted, signal, inspect)
      token = new CancellationToken()
      signal.throwIfAborted()
      const [file] = await updater.downloadUpdate(token)
      // The updater can reuse a cached installer without invoking its signature hook.
      await verifyInstaller(file, target, trusted, inspect)
      signal.throwIfAborted()
      if (!await confirm('已验证 ' + target.version + '。请先保存工作并结束回放。恢复包位于 ' + previous, '退出并安装')) return
      const latest = checkUpdate(await metadata(trusted.base + 'latest.yml', signal), current, trusted)
      requireValue(latest.sha256 === target.sha256 && latest.version === target.version, 'Release withdrawn')
      await verifyInstaller(file, target, trusted, inspect)
      signal.throwIfAborted()
      fs.writeFileSync(pending, JSON.stringify({ current, target: target.version, previous }))
      updater.quitAndInstall(false, true)
    } catch {
      if (!controller.signal.aborted) await notify('更新未完成。请检查网络、磁盘空间和发行配置后重试。可从官网获取已验证的安装包。')
    } finally {
      signal.removeEventListener('abort', cancel)
      active = null
    }
  }
  async function started() {
    if (!fs.existsSync(pending)) return
    let state
    try { state = JSON.parse(fs.readFileSync(pending, 'utf8')) } catch { state = {} }
    if (state.target === current) fs.rmSync(pending)
    else await notify('上次升级未确认完成。当前版本 ' + current + '。可重试或从恢复目录重新安装升级前版本。')
  }
  return { started, items: [
    { label: '检查更新 (' + current + ')', click: check },
    { label: '更新进度 / 取消下载', click: async () => {
      const job = active
      if (!job) return notify('当前没有更新任务。')
      if (await confirm('新版本下载进度 ' + (job.progress?.() ?? 0) + '%', '停止更新')) job.abort()
    } },
    { label: '打开升级恢复目录', click: () => { fs.mkdirSync(recovery, { recursive: true }); void shell.openPath(recovery) } },
  ] }
}
module.exports = { updateMenu, configure }
