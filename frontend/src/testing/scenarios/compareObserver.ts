import type { Source } from '../../scene/viewer/armorComparisonLayer.js'
import type { ArmorComparisonChoice } from '../../scene/viewer/armorComparisonModel.js'
import type { DiffSummary } from '../../composables/useVersionDiffPage.js'
import type { CompareRequest } from '../../version-compare/protocol.js'

export type ComparisonStage = { stage: string; logicalFrom?: number; logicalTo?: number; distinctInputs?: number }

export type ComparisonObserver = {
  request(worker: Worker, id: number, request: CompareRequest): void
  stage(worker: Worker, stage: ComparisonStage): void
  stopped(worker: Worker, pending: number): void
  summary(data: DiffSummary, verified: boolean): void
  detail(kind: 'tank' | 'map', detail: unknown): void
  failed(reason: string): void
  frame(canvas: HTMLCanvasElement, sources: [Source, Source], choice: ArmorComparisonChoice,
    split: number, triangles: number[], camera: { x: number; y: number; z: number }): void
  released(canvas: HTMLCanvasElement): void
}

export let comparisonLab: ComparisonObserver | undefined
export function observeComparison(observer?: ComparisonObserver) {
  comparisonLab = observer
}
