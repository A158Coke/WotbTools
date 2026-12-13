export interface CompareIdentity {
  dataset: string
  release: string
  manifestSha256: string
  contentDigest: string
}

export type CompareRequest =
  | { kind: 'summary'; origin: string; sides: [CompareIdentity, CompareIdentity] }
  | { kind: 'tank' | 'map'; resourceId: number }

export interface CompareMessage {
  id: number
  request: CompareRequest
}

export type CompareResponse =
  | { id: number; value: unknown }
  | { id: number; error: string }
