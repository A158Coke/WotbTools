import { datasetAssetUrl } from './useVersionDiff.js'
import type { DiffPair } from './useVersionDiff.js'

export interface ComparisonReleaseMismatch {
  side: 'from' | 'to'
  expected?: string
  actual?: string | null
}

export async function findComparisonReleaseMismatches(pair: DiffPair) {
  const mismatches: ComparisonReleaseMismatch[] = []
  for (const side of ['from', 'to'] as const) {
    const { dataset, release, manifestSha256 } = pair[side]
    try {
      const response = await fetch(datasetAssetUrl(dataset, '/version.json'), { cache: 'no-cache' })
      if (!response.ok) {
        mismatches.push({ side, expected: release, actual: null })
        continue
      }
      const doc = await response.json()
      if (doc.release !== release || doc.manifest_sha256 !== manifestSha256) {
        mismatches.push({ side, expected: release, actual: doc.release })
      }
    } catch {
      mismatches.push({ side, expected: release, actual: null })
    }
  }
  return mismatches
}
