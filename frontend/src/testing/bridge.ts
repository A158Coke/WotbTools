import type { createReplayAutomation } from './replayAutomation.js'

export type Target = {
  selectionId: number; inputId: string; round: number; expectedReplaySha256: string; natural: boolean
}
export type Owner = {
  selectionId: number; inputId: string; sourceId: string; attempt: number
  replaySha256: string | null; sessionEpoch: number; rendererEpoch: number
}
export type Command = { commandId: string; action: 'pause' | 'resume' | 'shutdown'; reason?: string }
export type Task = {
  scenario: 'single' | 'quick-switch' | 'full-playback' | 'manual'
  authMode: 'local-replay-test-capability'
  quality: string; speed: number; quickObserveReplaySeconds: number
  activityPolicy: 'continuous-test' | 'product-default'
  instrumentationProfile: 'passive' | 'detailed'
  replays: { inputId: string; size: number; sha256: string }[]
}
export type Emit = (event: string, payload?: object, owner?: Owner | null) => void
export type Bridge = {
  connect(): Promise<{ task: Task; targets: Target[]; runId: string }>
  read(id: string): Promise<{ bytes: ArrayBuffer; name: string; lastModified: number }>
  record(row: { event: string; owner: Owner | null; payload: object; producerSeq: number; producerMonoMs: number; utc: string }): void
  subscribe(callback: (command: Command) => void): () => void
}

export let replayLab: ReturnType<typeof createReplayAutomation> | undefined

export async function connectReplayLab(create: typeof createReplayAutomation) {
  if (import.meta.env.MODE !== 'windows-testing') return
  const bridge = (window as Window & { wotbReplayLab?: Bridge }).wotbReplayLab
  if (!bridge || location.protocol !== 'wotbtools:' || location.host !== 'app' || window.top !== window) {
    throw new Error('Internal Windows preload required')
  }
  const setup = await bridge.connect()
  if (setup.task.authMode !== 'local-replay-test-capability') throw new Error('Unexpected task')
  replayLab = create(bridge, setup.task, setup.targets)
}
