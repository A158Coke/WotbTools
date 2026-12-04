const fs = require('node:fs')
const { join, resolve } = require('node:path')
const { execFileSync } = require('node:child_process')
const { build, Platform, Arch } = require('electron-builder')
const yaml = require('js-yaml')
const { base, appId, product, filename, channel, requireValue, checkConfig, hashes, verifyBinary, verifyInstaller, signedBytes } = require('./policy.cjs')

const host = resolve(__dirname, '..')
const root = resolve(host, '../..')
const electronVersion = '45.6.1'
const runtimeHash = 'e7677a96d51a3c6f4eb6b3d9fc68600f50720e31b9d9ce2f5afab1bbe091348d'
const write = (path, value) => fs.writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' })

async function main() {
  const [mode, output, archive] = process.argv.slice(2)
  requireValue(process.platform === 'win32' && ['candidate', 'signed'].includes(mode), 'Expected Windows candidate or signed build')
  const signed = mode === 'signed'
  const trusted = signed ? channel(base, process.env.WINDOWS_CERT_SHA256) : null
  const thumbprint = process.env.WINDOWS_CERT_SHA1
  if (signed) requireValue(/^[a-fA-F0-9]{40}$/.test(thumbprint), 'Configure protected Windows certificate store')
  if (signed) {
    process.env.SIGNTOOL_PATH = join(process.env['ProgramFiles(x86)'], 'Windows Kits/10/bin/10.0.26100.0/x64/signtool.exe')
    requireValue(fs.existsSync(process.env.SIGNTOOL_PATH), 'Pinned Windows SDK SignTool missing')
  }
  const version = require('../package.json').version
  const file = filename(version)
  const source = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
  requireValue(source === process.env.BUILD_COMMIT, 'Unexpected source')
  requireValue((await hashes(archive)).sha256 === runtimeHash, 'Wrong Electron archive')
  const dist = join(root, 'frontend/dist')
  const identity = JSON.parse(execFileSync(process.execPath, [join(host, 'verify-preview-dist.mjs'), dist, source, '--windows-login']))
  requireValue(!fs.existsSync(join(dist, 'map-3d-local')), 'Local maps are not distributable')
  const out = resolve(output)
  fs.mkdirSync(out)
  const projectDir = join(out, 'project')
  fs.mkdirSync(join(projectDir, 'release'), { recursive: true })
  for (const name of ['hosted-entry', 'hosted', 'hosted-policy', 'protocol', 'desktop-auth', 'desktop-callback',
    'desktop-config', 'desktop-ipc', 'desktop-preload', 'desktop-print', 'desktop-return', 'desktop-store', 'desktop-transport']) {
    fs.copyFileSync(join(host, name + '.cjs'), join(projectDir, name + '.cjs'))
  }
  for (const name of ['updates.cjs', 'policy.cjs']) fs.copyFileSync(join(__dirname, name), join(projectDir, 'release', name))
  fs.cpSync(dist, join(projectDir, 'ui'), { recursive: true })
  fs.copyFileSync(join(root, 'common/assets/icon.ico'), join(projectDir, 'icon.ico'))
  fs.copyFileSync(join(host, 'package-lock.json'), join(projectDir, 'package-lock.json'))
  write(join(projectDir, 'package.json'), {
    ...require('../package.json'), main: 'hosted-entry.cjs', author: product, description: 'WoTBTools Windows Desktop',
    windowsLogin: true, windowsRelease: { appId, trusted, source, arch: 'x64' },
  })
  execFileSync('cmd.exe', ['/d', '/c', 'npm ci --omit=dev --ignore-scripts --no-audit'], { cwd: projectDir, stdio: 'inherit' })
  const destination = join(out, 'builder')
  if (!signed) process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false'
  await build({
    projectDir, targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64), publish: 'never',
    config: {
      appId, productName: product, electronVersion, electronDist: resolve(archive), npmRebuild: false,
      directories: { output: destination }, compression: 'normal', asar: false, forceCodeSigning: signed,
      publish: [{ provider: 'generic', url: base }],
      win: {
        icon: join(projectDir, 'icon.ico'), signAndEditExecutable: true, signExecutable: signed,
        verifyUpdateCodeSignature: true,
        ...(signed ? { signtoolOptions: { certificateSha1: thumbprint, publisherName: [trusted.publisher],
          signingHashAlgorithms: ['sha256'], rfc3161TimeStampServer: 'http://timestamp.digicert.com' } } : {}),
      },
      nsis: { artifactName: file, oneClick: true, perMachine: false, allowElevation: false,
        deleteAppDataOnUninstall: false, runAfterFinish: false, differentialPackage: false,
        include: join(__dirname, 'installer.nsh'), installerLanguages: ['en_US'], multiLanguageInstaller: false },
    },
  })
  const unpacked = join(destination, 'win-unpacked')
  const resources = join(unpacked, 'resources')
  const app = require(join(resources, 'app/package.json'))
  requireValue(app.windowsLogin && app.windowsRelease.source === source && app.version === version, 'Wrong packaged host')
  const installer = join(destination, file)
  const record = {
    schemaVersion: 1, appId, version, releaseId: 'windows-x64-' + version, channel: signed ? 'stable' : 'candidate',
    os: 'win32', arch: 'x64', minimumOs: 'Windows 10 22H2', electronVersion, bridgeVersion: 1,
    source, ...identity, file, ...await hashes(installer), createdAt: new Date().toISOString(),
    notes: 'https://github.com/A158Coke/WotbTools/commit/' + source,
  }
  const native = yaml.load(fs.readFileSync(join(destination, 'latest.yml'), 'utf8'))
  const built = native.files?.[0]
  requireValue(native.version === version && native.files.length === 1 && built.url === file &&
    native.path === file && native.sha512 === record.sha512 && built.sha512 === record.sha512 &&
    (built.size === undefined || built.size === record.size), 'Builder feed differs from signed installer')
  if (signed) {
    checkConfig(yaml.load(fs.readFileSync(join(resources, 'app-update.yml'), 'utf8')), trusted)
    await verifyBinary(join(unpacked, product + '.exe'), version, trusted, false)
    record.publisher = trusted.publisher
    record.url = trusted.base + version + '/' + file
    record.pin = trusted.pin
    const sign = (action, input) => execFileSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-File',
      join(__dirname, 'sign-record.ps1'), action], { input, encoding: 'utf8' }).trim()
    record.certificate = sign('certificate')
    record.signature = sign('sign', signedBytes(record).toString('base64'))
    await verifyInstaller(installer, record, trusted, undefined, true)
  }
  const artifacts = join(out, 'artifacts')
  fs.mkdirSync(artifacts)
  fs.copyFileSync(installer, join(artifacts, file))
  write(join(artifacts, 'release.json'), record)
  console.log(JSON.stringify(record))
}
main().catch(error => { console.error(error); process.exitCode = 1 })
