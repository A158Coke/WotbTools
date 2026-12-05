import type { PyodideInterface } from 'pyodide'
import assetReleaseSource from './engine/asset_release.py?raw'
import mapIndexSource from './engine/map_index.json?raw'
import versionDiffSource from './engine/version_diff.py?raw'
import bridgeSource from './worker_bridge.py?raw'
import { loadPackIdentity, stageInputs } from './assetInputs'
import type { AssetEntry, InputPack } from './assetInputs'
import type { CompareMessage, CompareRequest, CompareResponse } from './protocol'

type SummaryRequest = Extract<CompareRequest, { kind: 'summary' }>

function writeFile(runtime: PyodideInterface, path: string, bytes: Uint8Array | string) {
  runtime.FS.mkdirTree(path.slice(0, path.lastIndexOf('/')))
  runtime.FS.writeFile(path, bytes)
}

async function startRuntime() {
  const indexURL = new URL(`${import.meta.env.BASE_URL}compare-python/`, self.location.href)
  const moduleUrl = new URL('pyodide.mjs', indexURL).href
  const { loadPyodide }: typeof import('pyodide') = await import(/* @vite-ignore */ moduleUrl)
  const runtime = await loadPyodide({ indexURL: indexURL.href })
  writeFile(runtime, '/compare/engine/asset_release.py', assetReleaseSource)
  writeFile(runtime, '/compare/engine/version_diff.py', versionDiffSource)
  writeFile(runtime, '/compare/engine/worker_bridge.py', bridgeSource)
  writeFile(runtime, '/compare/map_index.json', mapIndexSource)
  runtime.runPython('import sys; sys.dont_write_bytecode = True; sys.path.insert(0, "/compare/engine"); import worker_bridge as bridge')
  return runtime
}

function result<T>(runtime: PyodideInterface, expression: string): T {
  return JSON.parse(runtime.runPython(`bridge.encode(${expression})`)) as T
}

async function compare(request: SummaryRequest) {
  const [runtime, snapshots] = await Promise.all([
    startRuntime(),
    Promise.all(request.sides.map(identity => loadPackIdentity(request.origin, identity))),
  ])
  const packs = request.sides.map((identity, side): InputPack => {
    const root = side === 0 ? '/datasets/from' : '/datasets/to'
    const { version, manifest } = snapshots[side]
    writeFile(runtime, `${root}/version.json`, new Uint8Array(version))
    writeFile(runtime, `${root}/manifest.json`, new Uint8Array(manifest))
    runtime.globals.set('identity_json', JSON.stringify(identity))
    const entries = result<AssetEntry[]>(runtime, `bridge.snapshot_inputs(${side}, bridge.json.loads(identity_json))`)
    return { root, identity, entries }
  })
  await stageInputs(request.origin, packs, (path, bytes) => writeFile(runtime, path, bytes))
  runtime.runPython('resources = bridge.compare()')
  for (const pack of packs) {
    for (const entry of pack.entries) {
      if (entry.path !== 'index.json') runtime.FS.unlink(`${pack.root}/${entry.path}`)
    }
    pack.entries = []
  }
  return { runtime, packs, origin: request.origin }
}

let context: Awaited<ReturnType<typeof compare>> | undefined

async function handle(request: CompareRequest): Promise<unknown> {
  if (request.kind === 'summary') {
    context = await compare(request)
    return result(context.runtime, 'resources["summary.json"]')
  }
  if (!context) throw new Error('Version comparison has not completed')
  const { runtime, origin, packs } = context
  const { resourceId } = request
  if (!Number.isSafeInteger(resourceId) || resourceId < 0) throw new Error('Invalid comparison resource ID')
  if (request.kind === 'tank') {
    return result(runtime, `resources["tanks/${resourceId}.json"]`)
  }
  const entries = result<AssetEntry[][]>(runtime, `bridge.map_inputs(${resourceId})`)
  const written: string[] = []
  try {
    await stageInputs(origin, packs.map((pack, side) => ({ ...pack, entries: entries[side] })), (path, bytes) => {
      writeFile(runtime, path, bytes)
      written.push(path)
    })
    return result(runtime, `bridge.compare_map(${resourceId})`)
  } finally {
    for (const path of written) runtime.FS.unlink(path)
  }
}

// The Python interpreter and temporary map files are owned by this worker.
// Queue detail requests so they cannot overlap while fetching their inputs.
let pending = Promise.resolve()
self.addEventListener('message', (event: MessageEvent<CompareMessage>) => {
  const { id, request } = event.data
  const publish = (reply: CompareResponse) => self.postMessage(reply)
  pending = pending.then(async () => {
    try {
      publish({ id, value: await handle(request) })
    } catch (error) {
      publish({ id, error: error instanceof Error ? error.message : String(error) })
    }
  })
})
