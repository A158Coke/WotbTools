export interface ModelPartConfig {
  id?: number
  turret_local?: number | null
  gun_local?: number | null
  turret_node?: number | null
  gun_node?: number | null
  model_has_turret?: boolean | null
  model_mapping_error?: string
}

export function modelPartNumber(name: string): number {
  return Number(name.match(/^(?:turret|gun)_(\d+)(?:_|$)/)?.[1])
}

const reportedMissingCollisionParts = new Set<string>()

export function selectModelPart<T>(
  parts: readonly T[], cfg: ModelPartConfig | null | undefined, kind: "turret" | "gun",
  layer: "visual" | "collision", tankId: number | string | null | undefined, partNumber: (part: T) => number,
): T | undefined {
  const context = "tank " + (tankId ?? "?") + " config " + (cfg?.id ?? "?")
    + " (turret_local=" + (cfg?.turret_local ?? "?") + ", gun_local=" + (cfg?.gun_local ?? "?") + ")"
  if (cfg?.model_mapping_error) throw new Error(cfg.model_mapping_error)
  const node = kind === "gun" ? cfg?.gun_node : cfg?.turret_node
  if (node == null || !Number.isSafeInteger(node) || node <= 0) {
    throw new Error(context + ": missing authoritative " + kind + "_node in models.pb metadata")
  }
  const matches = parts.filter(part => partNumber(part) === node)
  if (matches.length === 1) return matches[0]
  const expected = kind + "_" + String(node).padStart(2, "0")
  if (matches.length > 1) throw new Error(context + ": duplicate " + layer + " " + expected)
  if (kind === "turret" && parts.length === 0 && cfg?.model_has_turret === false) return undefined
  const message = context + ": missing " + layer + " " + expected + "; available [" + parts.map(partNumber).join(", ") + "]"
  if (layer === "visual") throw new Error(message)
  // Some client collision scenes have no batches for this module. Keep the other exact plates.
  if (!reportedMissingCollisionParts.has(message)) {
    reportedMissingCollisionParts.add(message)
    console.error(message)
  }
  return undefined
}

export function requireModelConfig<T>(configs: readonly T[] | null | undefined, index: number | null | undefined, tankId?: number): T {
  if (index == null && configs?.length === 1) return configs[0]
  if (index != null && Number.isSafeInteger(index) && index >= 0 && configs?.[index]) return configs[index]
  throw new Error("tank " + (tankId ?? "?") + ": unresolved configuration " + (index ?? "?")
    + " among " + (configs?.length ?? 0) + " client configurations")
}
