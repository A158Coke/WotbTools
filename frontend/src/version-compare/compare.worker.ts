import type { PyodideInterface } from 'pyodide'
import { ComparisonModuleNames } from './moduleNames.js'
import { unzipSync } from 'fflate'
import engineArchive from './engine/sources.zip?url'
import bridgeSource from './worker_bridge.py?raw'
import { loadPackIdentity, stageInputs } from './assetInputs'
import type { AssetEntry, InputPack } from './assetInputs'
import type { CompareMessage, CompareRequest, CompareResponse } from './protocol'
import type { DiffSummary, DiffTankDetail } from '../composables/useVersionDiffPage.js'
import { encyclopediaParameterRows, hasVehicleModelChange, onlyPairedConfig } from '../components/version-diff/versionDiffParameterRows.js'

type SummaryRequest = Extract<CompareRequest, { kind: 'summary' }>

function writeFile(runtime: PyodideInterface, path: string, bytes: Uint8Array | string) {
  runtime.FS.mkdirTree(path.slice(0, path.lastIndexOf('/')))
  runtime.FS.writeFile(path, bytes)
}

async function startRuntime() {
  const indexURL = new URL(`${import.meta.env.BASE_URL}compare-python/`, self.location.href)
  const moduleUrl = new URL('pyodide-module.js', indexURL).href
  const [runtimeModule, sourceResponse] = await Promise.all([
    import(/* @vite-ignore */ moduleUrl) as Promise<typeof import('pyodide')>,
    fetch(engineArchive),
  ])
  if (!sourceResponse.ok) throw new Error(`Compare engine archive: HTTP ${sourceResponse.status}`)
  const runtime = await runtimeModule.loadPyodide({ indexURL: indexURL.href })
  const sources = unzipSync(new Uint8Array(await sourceResponse.arrayBuffer()))
  for (const [path, bytes] of Object.entries(sources)) writeFile(runtime, `/compare/${path}`, bytes)
  writeFile(runtime, '/compare/tools/worker_bridge.py', bridgeSource)
  runtime.runPython('import sys; sys.dont_write_bytecode = True; sys.path.insert(0, "/compare/tools"); import worker_bridge as bridge')
  return runtime
}

function result<T>(runtime: PyodideInterface, expression: string): T {
  return JSON.parse(runtime.runPython(`bridge.encode(${expression})`)) as T
}

async function compare(request: SummaryRequest, id: number) {
  if (import.meta.env.MODE === 'windows-testing') self.postMessage({ id, stage: 'runtime' })
  const [runtime, snapshots] = await Promise.all([
    startRuntime(),
    Promise.all(request.sides.map(identity => loadPackIdentity(request.origin, identity))),
  ])
  if (import.meta.env.MODE === 'windows-testing') self.postMessage({ id, stage: 'inputs' })
  const packs = request.sides.map((identity, side): InputPack => {
    const root = side === 0 ? '/datasets/from' : '/datasets/to'
    const { version, manifest } = snapshots[side]
    writeFile(runtime, `${root}/version.json`, new Uint8Array(version))
    writeFile(runtime, `${root}/manifest.json`, new Uint8Array(manifest))
    runtime.globals.set('identity_json', JSON.stringify(identity))
    const entries = result<AssetEntry[]>(runtime, `bridge.snapshot_inputs(${side}, bridge.json.loads(identity_json))`)
    return { root, identity, entries }
  })
  const names = new ComparisonModuleNames()
  await stageInputs(request.origin, packs, (path, bytes) => {
    writeFile(runtime, path, bytes)
    names.collect(path, bytes)
  })
  if (import.meta.env.MODE === 'windows-testing') {
    // stageInputs has verified each logical destination, including content shared across sides.
    self.postMessage({ id, stage: 'compute', logicalFrom: packs[0].entries.length, logicalTo: packs[1].entries.length,
      distinctInputs: new Set(packs.flatMap(p => p.entries.map(entry => entry.sha256))).size })
  }
  runtime.runPython('resources = bridge.compare()')
  for (const pack of packs) {
    for (const entry of pack.entries) {
      if (entry.path !== 'index.json') runtime.FS.unlink(`${pack.root}/${entry.path}`)
    }
    pack.entries = []
  }
  return { runtime, packs, origin: request.origin, names }
}

let context: Awaited<ReturnType<typeof compare>> | undefined

function summarize(runtime: PyodideInterface, names: ComparisonModuleNames) {
  const summary = result<DiffSummary>(runtime, 'resources["summary.json"]')
  for (const row of summary.tanks || []) {
    if (row.status !== 'changed' || !row.detail) continue
    if (!Number.isSafeInteger(row.id) || row.id < 0) throw new Error('Invalid tank ID in comparison summary')
    const detail = result<DiffTankDetail>(runtime, `resources["tanks/${row.id}.json"]`)
    const fallback = names.forTank(row.id)
    if (fallback) row.moduleNames = fallback
    const parameters = encyclopediaParameterRows(row, detail, onlyPairedConfig(detail.configs))
    row.parameterCategories = [...new Set(parameters.flatMap(change => change.category ? [change.category] : []))]
    row.modelChanged = hasVehicleModelChange(detail)
    row.parameterContent = parameters.length ? 'parameters' : row.modelChanged ? 'model' : 'none'
  }
  return summary
}

async function handle({ request, id }: CompareMessage): Promise<unknown> {
  if (request.kind === 'summary') {
    context = await compare(request, id)
    const summary = summarize(context.runtime, context.names)
    context.names.clear()
    return summary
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
  const { id } = event.data
  const publish = (reply: CompareResponse) => self.postMessage(reply)
  pending = pending.then(async () => {
    try {
      publish({ id, value: await handle(event.data) })
    } catch (error) {
      publish({ id, error: error instanceof Error ? error.message : String(error) })
    }
  })
})
