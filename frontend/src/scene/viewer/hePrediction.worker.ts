import { createPrediction, type PredictionInput } from './hePrediction.js'

export type Work = {
  epoch: number
  input?: PredictionInput
  eye: number[]
  order: Uint32Array
  deferred: Uint32Array
  mobile: boolean
}
export type Result = {
  epoch: number; ids: Uint32Array; values: Float32Array
  end: number; done: boolean; initial: boolean; previewDone: boolean
}

let input: PredictionInput
// Yield between batches without a main-thread round trip. A newer view
// replaces the running task at a batch boundary.
const channel = new MessageChannel()
let active: Work
self.onmessage = ({ data }: MessageEvent<Work>) => {
  active = data
  if (data.input) input = data.input
  const refine = createPrediction(input, data.eye)
  const { order, epoch } = data
  const preview = data.mobile ? 32 : 64
  const levels = [
    { points: order, from: 0, end: 12 },
    { points: order, from: 12, end: preview },
    { points: data.deferred, from: 0, end: 12 },
    { points: order, from: preview, end: 200 },
    // 薄面/被遮挡 fallback 点同样要爬满精化梯子：12 方向粗值在真实车体上会系统性
    // 偏低（实测背板 v12=0 vs v800=0.58 满刻度），且相机不动就永远停在粗值——
    // 用户看到"刚加载一套着色、转一下变另一套"。200 方向与精化值差距 <0.3% 满刻度。
    { points: data.deferred, from: 12, end: 200 },
    { points: order, from: 200, end: 800 },
  ]
  let pass = 0, offset = 0
  function step() {
    if (active !== data) return
    const { points, from, end } = levels[pass]
    const initial = pass === 0
    const ids = points.slice(offset, offset + Math.ceil(8192 / (end - from)))
    const values = Float32Array.from(ids, id => refine(id, end))
    offset += ids.length
    if (offset >= points.length) {
      pass++
      offset = 0
    }
    const result: Result = { epoch, ids, values, end, initial, done: pass === levels.length, previewDone: initial && offset === 0 }
    self.postMessage(result)
    if (!result.done) channel.port2.postMessage(epoch)
  }
  channel.port1.onmessage = event => { if (event.data === epoch) step() }
  step()
}
