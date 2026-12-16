import type { createReplayAutomation } from './replayAutomation.js'
import type { start as startScenario } from './scenarios/lab.js'

export type Target = {
  selectionId: number; inputId: string; round: number; expectedReplaySha256: string; natural: boolean
}
export type Owner = {
  selectionId: number; inputId: string; sourceId: string; attempt: number
  replaySha256: string | null; sessionEpoch: number; rendererEpoch: number
}
export type Command = { commandId: string; action: 'pause' | 'resume' | 'shutdown'; reason?: string }
export type Task = {
  schemaVersion?: 1
  scenario: 'single' | 'quick-switch' | 'full-playback' | 'manual'
  authMode: 'local-replay-test-capability'
  quality: string; speed: number; quickObserveReplaySeconds: number
  activityPolicy: 'continuous-test' | 'product-default'
  instrumentationProfile: 'passive' | 'detailed'
  replays: { inputId: string; size: number; sha256: string }[]
}
export type Emit = (event: string, payload?: object, owner?: Owner | null) => void
export type Bridge = {
  connect(): Promise<{ task: Task | (Parameters<typeof startScenario>[1] & {
    schemaVersion: 2; authMode: Task['authMode']
  }); targets: Target[]; runId: string
    capabilities?: { taskSchemas: number[]; scenarios: string[] } }>
  read(id: string): Promise<{ bytes: ArrayBuffer; name: string; lastModified: number }>
  record(row: { event: string; owner: Owner | { subjectId: string } | null; payload: object; producerSeq: number; producerMonoMs: number; utc: string }): void
  subscribe(callback: (command: Command) => void): () => void
}

export let replayLab: ReturnType<typeof createReplayAutomation> | undefined
export let scenarioLab: Awaited<ReturnType<typeof startScenario>> | undefined

export async function connectReplayLab(create: typeof createReplayAutomation, start: typeof startScenario) {
  if (import.meta.env.MODE !== 'windows-testing') return
  const bridge = (window as Window & { wotbReplayLab?: Bridge }).wotbReplayLab
  if (!bridge || location.protocol !== 'wotbtools:' || location.host !== 'app' || window.top !== window) {
    throw new Error('Internal Windows preload required')
  }
  const setup = await bridge.connect()
  if (setup.task.authMode !== 'local-replay-test-capability') throw new Error('Unexpected task')
  if (setup.task.schemaVersion === 2) {
    if (!setup.capabilities?.taskSchemas.includes(2) || !setup.capabilities.scenarios.includes(setup.task.scenario)) {
      throw new Error('Scenario handshake failed')
    }
    scenarioLab = await start(bridge, setup.task)
  } else replayLab = create(bridge, setup.task, setup.targets)
}
