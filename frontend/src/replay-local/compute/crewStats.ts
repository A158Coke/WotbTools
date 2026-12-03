
// Steam 11.22.0 wotblitz.exe, 0x1a8f4da–0x1a8f4f2 and 0x1a8f66e–0x1a8f693.
export function crewPerformanceFactor(mastery: number): number {
  return 0.57 + 0.43 * mastery
}

export function degressiveStat(crew: number): number {
  return 1 / crewPerformanceFactor(crew) - 1
}

export function progressiveStat(crew: number): number {
  return crewPerformanceFactor(crew) - 1
}

const CONDITIONAL_CREW_SKILLS = new Set([
  'surrounded_by_enemy', 'battle_rage', 'desperado', 'deadly_accuracy', 'close_combat_master',
  'lucky_shot', 'skilled_ranging', 'armour_piercing', 'sniper',
])

export function isConditionalCrewSkill(id: string): boolean {
  return CONDITIONAL_CREW_SKILLS.has(id)
}
