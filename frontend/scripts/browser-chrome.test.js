import { EventEmitter } from 'node:events'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn: mocks.spawn, spawnSync: vi.fn() }))
import { CdpClient, launchChromeForCdp } from './browser-chrome.mjs'
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); mocks.spawn.mockReset() })
describe('Chrome startup failure', () => {
  it('reports bounded sanitized stderr and removes the profile after an early exit', async () => {
    const child = Object.assign(new EventEmitter(), { pid: 123456, exitCode: null, signalCode: null, stderr: new EventEmitter(), kill: vi.fn() })
    let profile
    mocks.spawn.mockImplementation((_exe, args) => {
      profile = args.find(arg => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length)
      setTimeout(() => { child.stderr.emit('data', Buffer.from(`${'x'.repeat(17000)} token=secret ${profile} https://example.com/private`)); child.exitCode = 7 }, 0)
      return child
    })
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true)
    let error
    try { await launchChromeForCdp('fake-chrome') } catch (caught) { error = caught }
    expect(error.message).toContain('exitCode=7 signal=null profile=present portFile=missing')
    expect(error.message).toContain('token=<redacted> <profile> <url>')
    expect(error.message).not.toContain('secret')
    expect(error.message.length).toBeLessThan(17000)
    expect(existsSync(profile)).toBe(false)
    if (process.platform !== 'win32') expect(kill).toHaveBeenCalledWith(-child.pid, 'SIGTERM')
  })
  it('reports spawn failures without leaving the temporary profile', async () => {
    const child = Object.assign(new EventEmitter(), { pid: undefined, exitCode: null, signalCode: null, stderr: new EventEmitter() })
    let profile
    mocks.spawn.mockImplementation((_exe, args) => {
      profile = args.find(arg => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length)
      setTimeout(() => child.emit('error', Object.assign(new Error('missing'), { code: 'ENOENT' })), 0)
      return child
    })
    const error = await launchChromeForCdp('missing-chrome', { retryStartupTimeout: true }).catch(caught => caught)
    expect(mocks.spawn).toHaveBeenCalledTimes(1)
    expect(error.message).toContain('Chrome spawn failed: ENOENT')
    expect(error.message).toContain('profile=present portFile=missing')
    expect(existsSync(profile)).toBe(false)
  })
  it('keeps normal GPU protections and uses a headed isolated profile for desktop comparisons', async () => {
    const child = Object.assign(new EventEmitter(), { stderr: new EventEmitter() })
    let args
    mocks.spawn.mockImplementation((_exe, options) => {
      args = options
      setTimeout(() => child.emit('error', new Error('mock startup')), 0)
      return child
    })
    await expect(launchChromeForCdp('test-browser', { desktopBenchmark: true })).rejects.toThrow()
    expect(args).toContain('--remote-debugging-address=127.0.0.1')
    expect(args.some(arg => arg.startsWith('--user-data-dir='))).toBe(true)
    expect(args.filter(arg => /headless|no-sandbox|ignore-gpu-blocklist|disable-gpu|swiftshader/.test(arg))).toEqual([])
  })
  it('cleans up a timed-out process and its profile', async () => {
    vi.useFakeTimers()
    const child = Object.assign(new EventEmitter(), { pid: 123457, exitCode: null, signalCode: null, stderr: new EventEmitter(), kill: vi.fn() })
    let profile
    mocks.spawn.mockImplementation((_exe, args) => { profile = args.find(arg => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length); return child })
    vi.spyOn(process, 'kill').mockImplementation(() => true)
    const outcome = launchChromeForCdp('fake-chrome').catch(error => error)
    await vi.advanceTimersByTimeAsync(33000)
    const error = await outcome
    expect(error.message).toContain('Chrome did not publish DevToolsActivePort within 30s')
    expect(error.message).toContain('exitCode=null signal=null profile=present portFile=missing')
    expect(existsSync(profile)).toBe(false)
  })

  it.each([false, true])('retries with a fresh profile and preserves desktopBenchmark=%s', async desktopBenchmark => {
    vi.useFakeTimers()
    const profiles = []
    const send = vi.fn().mockResolvedValue({})
    vi.spyOn(CdpClient, 'connect').mockResolvedValue({ send, dispose: vi.fn() })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({ json: async () => ({ webSocketDebuggerUrl: 'ws://test' }) })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(process, 'kill').mockImplementation(() => true)
    mocks.spawn.mockImplementation((_exe, args) => {
      const profile = args.find(arg => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length)
      const child = Object.assign(new EventEmitter(), { pid: 123457, exitCode: null, signalCode: null, stderr: new EventEmitter() })
      if (profiles.length === 1) {
        expect(existsSync(profiles[0])).toBe(false)
        writeFileSync(join(profile, 'DevToolsActivePort'), '5432\n')
        send.mockImplementation(async (method) => {
          if (method === 'Browser.close') child.exitCode = 0
          return {}
        })
      }
      profiles.push(profile)
      return child
    })
    const result = launchChromeForCdp('fake-chrome', { retryStartupTimeout: true, desktopBenchmark })
    await vi.advanceTimersByTimeAsync(33_000)
    const browser = await result
    expect(profiles).toHaveLength(2)
    for (const [, args] of mocks.spawn.mock.calls) {
      expect(args).toContain('--remote-debugging-address=127.0.0.1')
      if (desktopBenchmark) {
        expect(args.filter(arg => /headless|no-sandbox|ignore-gpu-blocklist|disable-gpu|swiftshader/.test(arg))).toEqual([])
      } else {
        expect(args).toContain('--headless=new')
      }
    }
    expect(profiles[1]).not.toBe(profiles[0])
    expect(send).toHaveBeenCalledWith('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: join(profiles[1], 'downloads') })
    await browser.close()
    expect(existsSync(profiles[1])).toBe(false)
  })

  it('returns an error and cleans up both profiles when the startup retry also times out', async () => {
    vi.useFakeTimers()
    const profiles = []
    mocks.spawn.mockImplementation((_exe, args) => {
      profiles.push(args.find(arg => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length))
      return Object.assign(new EventEmitter(), { pid: 123457, exitCode: null, signalCode: null, stderr: new EventEmitter() })
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(process, 'kill').mockImplementation(() => true)
    const outcome = launchChromeForCdp('fake-chrome', { retryStartupTimeout: true }).catch(error => error)
    await vi.advanceTimersByTimeAsync(66_000)
    const error = await outcome
    expect(error.message).toContain('Chrome did not publish DevToolsActivePort within 30s')
    expect(error.message).toContain('exitCode=null signal=null profile=present portFile=missing')
    expect(profiles).toHaveLength(2)
    expect(profiles.some(profile => existsSync(profile))).toBe(false)
  })
})
