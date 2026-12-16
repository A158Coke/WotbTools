import { assetProvider } from '../../scene/assetProvider.js'

export type Assets = { datasetId: string; contentDigest: string; release: string; manifestSha256: string }

export async function readViewerAssets(signal: AbortSignal): Promise<Assets> {
  const v = await assetProvider.json<Record<string, string>>('/version.json', { signal })
  return { datasetId: v.dataset_id, release: v.release, manifestSha256: v.manifest_sha256, contentDigest: v.content_digest }
}
