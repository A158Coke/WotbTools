/// <reference lib="webworker" />
import { loadAgentWasmModule, parseAgentResultFromBytes } from '../api/agent-replay-facets.js'
import type { ParseMessage, ParseRequest } from './parseWorkerProtocol.js'

const post = (message: ParseMessage) => (self as DedicatedWorkerGlobalScope).postMessage(message)

self.onmessage = async (event: MessageEvent<ParseRequest>) => {
  const diagnostic = import.meta.env.MODE === 'windows-testing' && event.data.observe
  const started = diagnostic ? performance.now() : 0
  try {
    await loadAgentWasmModule()
  } catch (error) {
    post({ type: 'fatal', error: error instanceof Error ? error.message : String(error) })
    return
  }
  if (diagnostic) {
    post({ type: 'ready', initMs: performance.now() - started })
    // Internal cancellation test. The real WASM engine is loaded; only shutdown or abort can release this worker.
    if (event.data.hold) return
  }
  const { files } = event.data
  for (let index = 0; index < files.length; index++) {
    const { name, bytes } = files[index]
    const at = diagnostic ? performance.now() : 0
    const timing = () => diagnostic ? { parseMs: performance.now() - at } : {}
    try {
      const result = await parseAgentResultFromBytes(new Uint8Array(bytes))
      post({ type: 'file', index, file: { name, result, error: null, ...timing() } })
    } catch (error) {
      post({ type: 'file', index, file: { name, result: null, error: error instanceof Error ? error.message : String(error), ...timing() } })
    }
  }
  post({ type: 'done' })
}
