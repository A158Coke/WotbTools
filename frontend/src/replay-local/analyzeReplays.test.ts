import { describe, expect, it } from 'vitest'
import { analyzeReplays } from './analyzeReplays.js'
import { createTankopedia } from './compute/index.js'
import type { AgentBattleResult } from '../api/agent-replay-facets.js'
import type { ParsedReplayFile } from './parseWorkerProtocol.js'
import batches from './__golden__/batches.json'
import wasmResults from './__golden__/wasm-results.json'
import javaPreview from './__golden__/java-preview.json'
import tier7 from '../../../common/tankopedia-tier7.json'
import tier8 from '../../../common/tankopedia-tier8.json'
import tier9 from '../../../common/tankopedia-tier9.json'
import tier10 from '../../../common/tankopedia-tier10.json'

const tankopedia = createTankopedia([tier7, tier8, tier9, tier10])
const wasm = wasmResults as unknown as Record<string, AgentBattleResult & { error?: string }>
const previews = javaPreview as unknown as Record<string, { failures: string[][] }>

function parsedFiles(paths: readonly string[]): ParsedReplayFile[] {
  return paths.map((path) => {
    const name = path.slice(path.lastIndexOf('/') + 1)
    const out = wasm[name]
    if (out.error) return { name, result: null, error: out.error }
    return { name, result: structuredClone(out), error: null }
  })
}

function normalizeFailures<T extends { failures: string[][] }>(preview: T): T {
  return { ...preview, failures: preview.failures.map(([name]) => [name]) }
}

describe('客户端全链路 ↔ 服务端 Java 全链路（golden）', () => {
  it.each(Object.entries(batches as Record<string, string[]>))('%s', (name, paths) => {
    const preview = analyzeReplays(parsedFiles(paths), tankopedia)
    const actual = JSON.parse(JSON.stringify({
      ...preview,
      // 录像者摘要是批次客户端字段，Java 基线只用于比对原有字段。
      battles: preview.battles.map(({ recorder, ...battle }) => battle),
    }))
    const expected = structuredClone(previews[name]) as typeof actual
    expected.playerColumns.splice(expected.playerColumns.findIndex((c: { key: string }) => c.key === 'rank') + 1, 0, { key: 'gun_marks', num: true })
    for (const battle of expected.battles) {
      const marks = new Map(wasm[battle.sourceName].players.map(p => [p.account_id, p.gun_marks ?? null]))
      for (const player of battle.players) player.cells.gun_marks = marks.get(player.accountId) ?? null
    }
    expect(normalizeFailures(actual)).toStrictEqual(normalizeFailures(expected))
  })
})

describe('批次录像者结算', () => {
  it('按来源下标和账号 ID 取结算；同名文件及更高伤害选手不改变录像者', () => {
    const [first, second] = parsedFiles(['random-battle-example.wotbreplay', 'tournament-14-14-example.wotbreplay'])
    second.name = first.name
    const result = first.result!
    const recorder = result.players.find(p => p.account_id === result.author_account_id)!
    recorder.damage_dealt = 0
    const preview = analyzeReplays([first, { name: 'bad', result: null, error: 'broken' }, second], tankopedia)
    expect(preview.battles.map(b => [b.sourceId, b.sourceName, b.recorder?.damage])).toEqual([
      ['r0', first.name, 0],
      ['r2', first.name, 3637],
    ])
    expect(preview.battles[0].recorder).toMatchObject({
      accountId: recorder.account_id, tankId: recorder.tank_id, survived: true, survivalSeconds: 280, singleLife: true,
    })
    expect(preview.battles[1].recorder).toMatchObject({ survived: false, survivalSeconds: 104, singleLife: true })
  })

  it('缺账号时不依赖昵称车型猜测，仍保留地图', () => {
    const [file] = parsedFiles(['random-battle-example.wotbreplay'])
    file.result!.author_account_id = 0
    const [battle] = analyzeReplays([file], tankopedia).battles
    expect(battle.recorder).toBeNull()
    expect(battle.mapName).toBe('rift')
  })

  it('缺失存活与伤害字段保留未知，未确认的模式不算单命', () => {
    const [file] = parsedFiles(['tournament-14-14-example.wotbreplay'])
    const result = file.result!
    result.arena_bonus_type = 99
    const recorder = result.players.find(p => p.account_id === result.author_account_id)!
    Object.assign(recorder, { damage_dealt: undefined, survived: undefined })
    expect(analyzeReplays([file], tankopedia).battles[0].recorder).toMatchObject({
      tankId: recorder.tank_id, damage: null, survivalSeconds: null, survived: null, singleLife: false,
    })
  })
})
