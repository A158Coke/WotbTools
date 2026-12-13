import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, statfsSync, writeFileSync, renameSync, unlinkSync } from 'node:fs'
import { createServer } from 'node:net'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

const winps = join(process.env.SystemRoot ?? '', 'System32/WindowsPowerShell/v1.0/powershell.exe')
const flags = ['-NoProfile', '-NonInteractive']

export function sharingConflict(error) {
  return process.platform === 'win32' && error.syscall === 'rename' &&
    ['EPERM', 'EBUSY', 'EACCES'].includes(error.code)
}

export function atomicText(file, text) {
  const temp = file + '.' + randomUUID() + '.tmp'
  writeFileSync(temp, text, { flag: 'wx' })
  // A Windows reader can briefly omit FILE_SHARE_DELETE. Keep the old snapshot intact
  // and bound the retry time even if the path really is unwritable.
  for (let delay = 5; ; delay *= 2) {
    try { renameSync(temp, file); return } catch (error) {
      if (!sharingConflict(error) || delay > 320) {
        unlinkSync(temp)
        throw error
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay)
    }
  }
}

export function atomicJson(file, value) {
  atomicText(file, JSON.stringify(value) + '\n')
}

export function prepareDirectory(runRoot, runId, task) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('requires-windows-x64')
  mkdirSync(runRoot, { recursive: true })
  const disk = statfsSync(runRoot)
  if (disk.bavail * disk.bsize < (task.telemetryMiB + task.cacheMiB + 64) * 1048576) throw new Error('insufficient-space')
  const dir = join(runRoot, runId)
  // Apply the ACL at creation, before even the private manifest is written.
  execFileSync(winps, [...flags, '-Command', [
    "$ErrorActionPreference='Stop'",
    '$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User',
    '$acl=[Security.AccessControl.DirectorySecurity]::new()',
    '$acl.SetAccessRuleProtection($true,$false)',
    "$acl.SetAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))",
    'if (Test-Path -LiteralPath $env:LAB_DIRECTORY) {throw "run-already-exists"}',
    '$null=[IO.Directory]::CreateDirectory($env:LAB_DIRECTORY,$acl)',
    '$actual=[IO.Directory]::GetAccessControl($env:LAB_DIRECTORY)',
    "if(-not $actual.AreAccessRulesProtected -or $actual.Access.Count -ne 1 -or $actual.Access[0].IdentityReference.Translate([Security.Principal.SecurityIdentifier]) -ne $sid){throw 'run-acl'}",
  ].join('; ')], { env: { ...isolatedEnv(runRoot), LAB_DIRECTORY: dir }, windowsHide: true, timeout: 15000 })
  for (const sub of ['control', 'profile', 'tmp', 'logs', 'crashes', 'failures']) mkdirSync(join(dir, sub))
  return dir
}

export function isolatedEnv(dir) {
  const env = { TEMP: join(dir, 'tmp'), TMP: join(dir, 'tmp') }
  for (const key of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'ComSpec', 'USERPROFILE', 'LOCALAPPDATA',
    'APPDATA', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData', 'SystemDrive', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return env
}

export function launchJob(dir, executable, entry, onMessage, onExit, playwright = false) {
  const helper = spawn(winps, [...flags, '-File', join(import.meta.dirname, 'windows-job.ps1'),
    '-Supervisor', String(process.pid), '-Executable', executable, '-Entry', entry, '-TaskFile', join(dir, 'task.private.json'),
    ...(playwright ? ['-Playwright'] : [])],
  { stdio: 'pipe', cwd: dir, windowsHide: true, env: isolatedEnv(dir) })
  const lines = createInterface({ input: helper.stdout })
  helper.stdin.on('error', () => {}) // A closed pipe is independently handled by 'close'.
  helper.stderr.resume()
  lines.on('line', line => {
    try { onMessage(JSON.parse(line)) } catch { onExit('job-protocol') }
  })
  helper.once('error', () => onExit('job-start'))
  helper.once('close', code => onExit(code === 0 ? 'job-closed' : 'job-error'))
  return () => {
    helper.stdin.end('close\n')
    const deadline = setTimeout(() => helper.kill(), 3000)
    deadline.unref()
    helper.once('close', () => clearTimeout(deadline))
  }
}

// One random, authenticated, local pipe. The renderer cannot reach it or learn its key.
export async function openChannel({ pipe, key }, observe, fail) {
  const clients = new Map()
  const sockets = new Set()
  const server = createServer(socket => {
    sockets.add(socket)
    socket.setEncoding('utf8')
    let producer, pending = ''
    const timeout = setTimeout(() => socket.destroy(), 5000)
    socket.on('data', chunk => {
      pending += chunk
      if (pending.length > 2 ** 20) return socket.destroy()
      let end
      while ((end = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, end)
        pending = pending.slice(end + 1)
        try {
          const record = JSON.parse(line)
          if (!producer) {
            if (record.key !== key || !['host', 'windows'].includes(record.producer) ||
                clients.has(record.producer)) return socket.destroy()
            clearTimeout(timeout)
            producer = record.producer
            clients.set(producer, socket)
            observe(producer, { hello: true, pid: record.pid })
          } else {
            observe(producer === 'host' && record.producer === 'renderer' ? 'renderer' : producer, record)
          }
        } catch (error) {
          if (producer) fail(error)
          return socket.destroy()
        }
      }
    })
    socket.on('error', () => socket.destroy())
    socket.on('close', () => {
      sockets.delete(socket)
      clearTimeout(timeout)
      if (producer) {
        clients.delete(producer)
        observe(producer, { disconnected: true, partial: pending.length > 0 })
      }
    })
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen('\\\\.\\pipe\\' + pipe, resolve))
  return {
    send(value) {
      const socket = clients.get('host')
      return !!socket && socket.writable && socket.writableLength < 65536 && socket.write(JSON.stringify(value) + '\n')
    },
    close() {
      server.close()
      for (const socket of sockets) socket.destroy()
    },
  }
}
