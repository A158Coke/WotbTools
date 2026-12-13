/** 版本比较页的「并驾齐驱系数」摘要行（`summary.equalizer[]`）。 */
export interface DiffEqualizerFactor {
  old?: number | null
  new?: number | null
}

export interface DiffEqualizerRow {
  id: number | string
  name?: string
  tier?: number
  nation?: string
  type?: string
  premium?: boolean
  collector?: boolean
  factors: Record<string, DiffEqualizerFactor>
  detail?: string | null
}

export interface DiffEqualizerMeta {
  comparable?: boolean
  from?: { source?: string | null; clientVersion?: string | null; tanks?: number }
  to?: { source?: string | null; clientVersion?: string | null; tanks?: number }
}