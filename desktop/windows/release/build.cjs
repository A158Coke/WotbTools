const fs = require('node:fs')
const { join, resolve } = require('node:path')
const { execFileSync } = require('node:child_process')
const { build, Platform, Arch } = require('electron-builder')
const yaml = require('js-yaml')
const { base, installation, product, compare, previewPublisher, verifyPreview, installerUrl, filename, channel, requireValue, checkConfig, hashes, verifyBinary, verifyInstaller } = require('./policy.cjs')

const host = resolve(__dirname, '..')
const root = resolve(host, '../..')
const { electronVersion, runtimeHash, checkPublicApp } = require('./runtime.cjs')
const write = (path, value) => fs.writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' })

async function main() {
  const [mode, output, archive] = process.argv.slice(2)
  requireValue(process.platform === 'win32' && ['candidate', 'preview', 'signed'].includes(mode), 'Expected Windows candidate or signed build')
  const stable = mode === 'signed'
  const signed = mode !== 'candidate'
  const pin = process.env.WINDOWS_CERT_SHA256
  const trusted = stable ? channel(base, pin, process.env.WINDOWS_PUBLISHER) : null
  const track = stable ? 'stable' : mode
  const { appId: id, product: name, name: packageName, data } = installation(track)
  const thumbprint = process.env.WINDOWS_CERT_SHA1
  if (signed) requireValue(/^[a-fA-F0-9]{40}$/.test(thumbprint), 'Configure protected Windows certificate store')
  if (signed) {
    process.env.SIGNTOOL_PATH = join(process.env['ProgramFiles(x86)'], 'Windows Kits/10/bin/10.0.26100.0/x64/signtool.exe')
    requireValue(fs.existsSync(process.env.SIGNTOOL_PATH), 'Pinned Windows SDK SignTool missing')
  }
  // Recreate the old one-click folder name for the candidate upgrade test.
  const legacyBaseline = !signed && process.argv[5] === '--test-baseline'
  const version = legacyBaseline ? '0.0.1' : require('../package.json').version
  requireValue(!signed || (stable ? compare(version, '1.0.0') >= 0 : compare(version, '1.0.0') < 0), 'Preview must precede stable 1.0.0')
  const file = stable ? filename(version) : 'WoTBTools-' + track + '-' + version + '-x64-Setup.exe'
  const source = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
  requireValue(source === process.env.BUILD_COMMIT, 'Unexpected source')
  requireValue((await hashes(archive)).sha256 === runtimeHash, 'Wrong Electron archive')
  const dist = join(root, 'frontend/dist')
  requireValue(fs.readFileSync(join(dist, 'windows-trust.json')).equals(
    fs.readFileSync(join(root, 'frontend/public/windows-trust.json'))), 'Website trust policy missing or stale')
  const { verifyPreviewDist, verifyPackagedCompareDist } = await import('../verify-preview-dist.mjs')
  const { identity, compareAssets } = verifyPreviewDist(dist, source, '--windows-login')
  requireValue(!fs.existsSync(join(dist, 'map-3d-local')), 'Local maps are not distributable')
  const out = resolve(output)
  fs.mkdirSync(out)
  const projectDir = join(out, 'project')
  fs.mkdirSync(join(projectDir, 'release'), { recursive: true })
  const hostModules = ['hosted-entry', 'hosted', 'hosted-policy', 'protocol', 'desktop-auth', 'desktop-callback',
    'desktop-config', 'desktop-ipc', 'desktop-preload', 'desktop-print', 'desktop-return', 'desktop-store', 'desktop-transport']
  for (const name of hostModules) {
    fs.copyFileSync(join(host, name + '.cjs'), join(projectDir, name + '.cjs'))
  }
  for (const name of ['updates.cjs', 'policy.cjs', 'manual.cjs']) fs.copyFileSync(join(__dirname, name), join(projectDir, 'release', name))
  fs.cpSync(dist, join(projectDir, 'ui'), { recursive: true })
  fs.copyFileSync(join(root, 'common/assets/icon.ico'), join(projectDir, 'icon.ico'))
  fs.copyFileSync(join(host, 'package-lock.json'), join(projectDir, 'package-lock.json'))
  write(join(projectDir, 'package.json'), {
    ...require('../package.json'), version, name: packageName, main: 'hosted-entry.cjs', author: product, description: 'WoTBTools Windows Desktop',
    windowsLogin: true, windowsRelease: { appId: id, data, track, trusted, source, arch: 'x64' },
  })
  const { stageSecurity, verifySecurity } = await import('../build-security-manifest.mjs')
  const security = stageSecurity(dist, projectDir, 'windows-login', source)
  execFileSync('cmd.exe', ['/d', '/c', 'npm ci --omit=dev --ignore-scripts --no-audit'], { cwd: projectDir, stdio: 'inherit' })
  const destination = join(out, 'builder')
  if (!signed) process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false'
  const compression = signed ? 'normal' : 'store'
  const startedAt = performance.now()
  await build({
    projectDir, targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64), publish: 'never',
    config: {
      appId: id, productName: name, electronVersion, electronDist: resolve(archive), npmRebuild: false,
      directories: { output: destination }, compression, asar: false, forceCodeSigning: signed,
      publish: [{ provider: 'generic', url: stable ? base : 'https://assets.wotbtools.com/windows/preview/x64/' }],
      win: {
        icon: join(projectDir, 'icon.ico'), signAndEditExecutable: true, signExecutable: signed,
        verifyUpdateCodeSignature: true,
        ...(signed ? { signtoolOptions: { certificateSha1: thumbprint, publisherName: [stable ? trusted.publisher : previewPublisher],
          signingHashAlgorithms: ['sha256'], rfc3161TimeStampServer: 'http://timestamp.digicert.com' } } : {}),
      },
      nsis: { artifactName: file, oneClick: legacyBaseline, allowToChangeInstallationDirectory: !legacyBaseline,
        perMachine: false, allowElevation: false,
        deleteAppDataOnUninstall: false, runAfterFinish: false, differentialPackage: false,
        include: join(__dirname, stable ? 'installer.nsh' : 'preview.nsh'), installerLanguages: ['en_US', 'zh_CN'] },
    },
  })
  console.log(`Windows NSIS ${track} ${version} (${compression}) built in ${((performance.now() - startedAt) / 1_000).toFixed(1)}s`)
  const unpacked = join(destination, 'win-unpacked')
  const resources = join(unpacked, 'resources')
  for (const name of hostModules) {
    const file = name + '.cjs'
    requireValue(fs.readFileSync(join(resources, 'app', file)).equals(fs.readFileSync(join(host, file))),
      'Packaged host module differs: ' + file)
  }
  verifySecurity(join(resources, 'app'), 'windows-login', source, security)
  console.log('Verified Windows security manifest', source, require('node:crypto').createHash('sha256').update(security).digest('hex'))
  verifyPackagedCompareDist(join(resources, 'app/ui'), compareAssets)
  checkPublicApp(join(resources, 'app'))
  const app = require(join(resources, 'app/package.json'))
  requireValue(app.windowsLogin && app.windowsRelease.source === source && app.version === version, 'Wrong packaged host')
  const installer = join(destination, file)
  const record = {
    schemaVersion: 1, appId: id, version, releaseId: (stable ? 'windows' : track) + '-x64-' + version, channel: track,
    os: 'win32', arch: 'x64', minimumOs: 'Windows 10 22H2', electronVersion, bridgeVersion: 1,
    source, ...identity, file, ...await hashes(installer), createdAt: new Date().toISOString(),
    notes: 'https://github.com/A158Coke/WotbTools/commit/' + source,
  }
  const native = yaml.load(fs.readFileSync(join(destination, 'latest.yml'), 'utf8'))
  const built = native.files?.[0]
  requireValue(native.version === version && native.files.length === 1 && built.url === file &&
    native.path === file && native.sha512 === record.sha512 && built.sha512 === record.sha512 &&
    (built.size === undefined || built.size === record.size), 'Builder feed differs from signed installer')
  if (stable) {
    checkConfig(yaml.load(fs.readFileSync(join(resources, 'app-update.yml'), 'utf8')), trusted)
    await verifyBinary(join(unpacked, product + '.exe'), version, trusted, false)
    record.publisher = trusted.publisher
    record.url = installerUrl(version)
    record.pin = trusted.pin
    await verifyInstaller(installer, record, trusted)
  } else if (signed) {
    await verifyPreview(join(unpacked, name + '.exe'), version, pin, false)
    await verifyPreview(installer, version, pin, true)
    record.publisher = previewPublisher
    record.pin = pin
    record.notice = '预览版 / 非 Windows 公共信任签名。系统可能警告或阻止安装。请独立核对指纹和摘要，不要关闭系统保护。正式版发布后，请从官网下载更高版本并手动覆盖安装。'
  }
  const artifacts = join(out, 'artifacts')
  fs.mkdirSync(artifacts)
  fs.copyFileSync(installer, join(artifacts, file))
  if (track === 'preview') {
    fs.writeFileSync(join(artifacts, 'NOTICE.txt'), [
      record.notice, record.notes, record.file, 'SHA-256 ' + record.sha256,
      'Certificate SHA-256 ' + record.pin, '请勿关闭 SmartScreen 或安装自签根证书。',
    ].join('\n'))
  }
  write(join(artifacts, 'release.json'), record)
  console.log(JSON.stringify(record))
}
main().catch(error => { console.error(error); process.exitCode = 1 })
