const { appId, base, previewBase, previewPublisher, compare, requireValue, verifyEnvelope } = require('./policy.cjs')

const website = 'https://wotbtools.com/download/windows'
const trustUrl = 'https://wotbtools.com/windows-trust.json'
function previewTarget(record, pin) {
  const name = 'WoTBTools-preview-' + record.version + '-x64-Setup.exe'
  requireValue(record.schemaVersion === 1 && record.channel === 'preview' && record.appId === appId &&
    record.arch === 'x64' && record.os === 'win32' && compare(record.version, '1.0.0') < 0 &&
    record.releaseId === 'preview-x64-' + record.version && record.file === name &&
    record.publisher === previewPublisher && /^[a-f0-9]{64}$/.test(record.pin) &&
    /^[a-f0-9]{64}$/.test(record.sha256) && Number.isSafeInteger(record.size) && record.size > 0 &&
    /^[a-f0-9]{40}$/.test(record.source) && record.source === record.frontendSource, 'Invalid preview identity')
  const url = new URL(record.url)
  requireValue(url.protocol === 'https:' && !url.username && !url.password && url.href === record.url &&
    record.url.length <= 2048 && (record.delivery === 'share' ||
      (record.delivery === 'aliyun' && record.url === previewBase + name)), 'Invalid preview download location')
  return verifyEnvelope(record, pin)
}

async function read(url) {
  const response = await fetch(url, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15000) })
  requireValue(response.ok, 'No announcement')
  const chunks = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.length
    requireValue(bytes <= 65536, 'Announcement too large')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString())
}

// This client can only open the fixed website. It never runs a downloaded file or
// adopts a replacement signing identity from an announcement.
async function announcement(current, pin, get = read) {
  const trust = await get(trustUrl)
  requireValue(trust.enabled === true && ['preview', 'stable'].includes(trust.channel), 'Downloads closed')
  const stable = trust.channel === 'stable'
  const { enabled, ...record } = await get((stable ? base : previewBase) + 'download.json')
  requireValue(enabled === true && record.channel === trust.channel && record.appId === appId &&
    record.publisher === trust.publisher && record.pin === trust.pin, 'Announcement unavailable')
  if (!stable) previewTarget(record, pin)
  else {
    // The official site independently authorizes the new record key for migration notices.
    const { verify } = require('node:crypto')
    const { signedBytes } = require('./policy.cjs')
    requireValue(compare(record.version, '1.0.0') >= 0 && verify('sha256', signedBytes(record),
      { key: Buffer.from(trust.spki, 'base64'), format: 'der', type: 'spki' }, Buffer.from(record.signature, 'base64')),
    'Invalid migration notice')
  }
  return compare(record.version, current) > 0 ? { stable, version: record.version } : null
}

function manualMenu({ app, dialog, shell }, pin) {
  const current = app.getVersion()
  return { label: '检查更新（预览版 ' + current + '）', async click() {
    let message
    try {
      const next = await announcement(current, pin)
      message = next ? '发现' + (next.stable ? '正式版 ' : '预览版 ') + next.version +
        '。保存工作并退出后，从官网下载并手动覆盖安装。无需先卸载。' : '当前已是最新版本。'
    } catch { message = '暂时无法确认新版本，请到官网查看。' }
    const choice = await dialog.showMessageBox({ message, buttons: ['关闭', '打开官网下载页'], cancelId: 0 })
    if (choice.response === 1) await shell.openExternal(website)
  } }
}
module.exports = { previewTarget, announcement, manualMenu, website, trustUrl }
