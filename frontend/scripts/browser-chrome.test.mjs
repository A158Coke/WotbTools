import { describe, expect, it, vi } from 'vitest'
import { CdpClient } from './browser-chrome.mjs'

class Socket extends EventTarget {
  send(payload) { this.command = JSON.parse(payload) }
  close() { this.dispatchEvent(new Event('close')) }
  receive(payload) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(payload) })) }
}

describe('CDP disconnect during teardown', () => {
  it('rejects outstanding commands if Chrome closes before replying', async () => {
    const socket = new Socket()
    const client = new CdpClient(socket)
    const closing = client.send('Browser.close')
    const inFlight = client.send('Runtime.evaluate')
    socket.close()
    await expect(closing).rejects.toThrow('CDP websocket closed during Browser.close')
    await expect(inFlight).rejects.toThrow('CDP websocket closed during Runtime.evaluate')
    expect(client.pending.size).toBe(0)
    await expect(client.send('Target.createTarget')).rejects.toThrow('CDP websocket closed before Target.createTarget')
  })

  it('rejects pending and later commands for a detached target', async () => {
    const socket = new Socket()
    const client = new CdpClient(socket)
    const pending = client.send('Runtime.evaluate', {}, 'closed-tab')
    socket.receive({ method: 'Target.detachedFromTarget', params: { sessionId: 'closed-tab' } })
    await expect(pending).rejects.toThrow('CDP session detached during Runtime.evaluate')
    await expect(client.send('Runtime.evaluate', {}, 'closed-tab')).rejects.toThrow('CDP session detached before Runtime.evaluate')
    expect(client.pending.size).toBe(0)
  })

  it('continues to receive replies for another target and for browser commands', async () => {
    const socket = new Socket()
    const client = new CdpClient(socket)
    const active = client.send('Runtime.evaluate', {}, 'open-tab')
    const activeId = socket.command.id
    const browser = client.send('Target.getTargets')
    const browserId = socket.command.id
    socket.receive({ method: 'Target.detachedFromTarget', params: { sessionId: 'closed-tab' } })
    socket.receive({ id: activeId, result: { value: 1 } })
    socket.receive({ id: browserId, result: { targetInfos: [] } })
    await expect(active).resolves.toEqual({ value: 1 })
    await expect(browser).resolves.toEqual({ targetInfos: [] })
    expect(client.pending.size).toBe(0)
  })

  it('times out a command if the websocket stays open without a reply', async () => {
    vi.useFakeTimers()
    try {
      const client = new CdpClient(new Socket())
      const command = client.send('Runtime.evaluate', {}, 'unresponsive-tab')
      const rejection = expect(command).rejects.toThrow('CDP response timeout: Runtime.evaluate')
      await vi.advanceTimersByTimeAsync(90_000)
      await rejection
      expect(client.pending.size).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a response that arrives before disconnection', async () => {
    const socket = new Socket()
    const client = new CdpClient(socket)
    const closing = client.send('Browser.close')
    socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ id: socket.command.id, result: {} }) }))
    socket.close()
    await expect(closing).resolves.toEqual({})
    expect(client.pending.size).toBe(0)
  })
})
