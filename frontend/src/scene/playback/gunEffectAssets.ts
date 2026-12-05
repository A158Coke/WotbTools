import { assetProvider } from '../assetProvider.js'

export interface GunEffectIndex {
  schema: 1
  vehicles: Record<string, { recoil?: Record<string, unknown>; guns?: Record<string, string>; muzzles?: Record<string, unknown> }>
  effects: Record<string, { effect?: string; customDefaultEffect?: string }>
}

export async function loadGunEffectIndex(signal: AbortSignal): Promise<GunEffectIndex | null> {
  try {
    const index = await assetProvider.json<GunEffectIndex>('/gun-effects/index.json', { signal })
    return index?.schema === 1 && index.vehicles && index.effects ? index : null
  } catch {
    return null
  }
}

export function mountedGunEffect(index: GunEffectIndex, tankId: number,
  turretLocal: number | null | undefined, gunLocal: number | null | undefined) {
  if (turretLocal == null || gunLocal == null) return undefined
  const tag = index.vehicles[tankId]?.guns?.[`${turretLocal}:${gunLocal}`]
  const refs = tag ? index.effects[tag] : undefined
  // The authored registry has both fields; use the custom default only when
  // the primary effect is absent (its appearance-state selector is unknown).
  const file = refs?.effect ?? refs?.customDefaultEffect
  return file && /^[A-Za-z0-9_.-]+\.glb$/.test(file) ? file : undefined
}

export function muzzlePoint(value: unknown): [number, number, number] | undefined {
  if (Array.isArray(value) && value.length === 3
    && value.every(part => typeof part === 'number' && Number.isFinite(part))) {
    return [value[0], value[1], value[2]]
  }
  return undefined
}
