


export interface AgentPlaybackMeta {
  map_id: number
  map_name: string
  winner_team: number
  friendly_team: number
  author_eid: number
  t_start: number
  samples: number
  duration: number
}

export interface AgentPoseKeyframes {
  t: number[]
  pos: number[]
  yaw: number[]
  pitch: number[]
  roll?: number[]
}

export interface AgentDetachedTurretTrack {
  eid: number
  vehicle_eid: number
  coverage: number[]
  pose_kf: AgentPoseKeyframes & { roll: number[] }
}

export interface AgentVehicleTrack {
  eid: number
  account_id: number
  nickname: string
  tank_id: number
  tank_name: string
  team: number
  is_author: boolean
  max_hp: number
  pos: number[]
  hull_yaw: number[]
  hull_pitch: number[]
  hull_roll?: number[]
  turret_yaw: number[]
  gun_pitch: number[]
  hp: Array<[number, number]>
  death_t: number | null
  killer_eid: number
  death_times?: number[]
  resurrection_times?: number[]
  shell_ids: number[]
  turret_index: number | null
  gun_index: number | null
  config_idx?: number | null
  burst_size?: number | null
  turret_local?: number | null
  gun_local?: number | null
  coverage: number[]
  pose_kf?: AgentPoseKeyframes
  loadout_items?: number[][]
  equipment?: number[]
  loadout?: AgentVehicleLoadout | null
}

export interface AgentLoadoutItem {
  index: number
  kind: 'consumable' | 'provision' | 'ability'
  wire_code: number
  state: number
  payload_raw: number[]
  logical_id?: string | null
}

export interface AgentVehicleLoadout {
  equipment: number[]
  equipment_count: number
  equipment_ids: number[]
  items: number[][]
  consumables: AgentLoadoutItem[]
  abilities: AgentLoadoutItem[]
  provisions: AgentLoadoutItem[]
}

export interface AgentConsumableEvent {
  clock: number
  eid: number
  wire_code: number
  logical_item_id?: string | null
  state: number
  state_name?: string
  duration_s?: number | null
  ends_at?: number | null
  ever_activated?: boolean
  slot?: number | null
  body_clock: number
  param: number
}

export interface AgentModuleCrewState {
  clock: number
  vehicle_eid: number
  state_code: number
  component_code: number
  component: string
  state: string
  related_eid: number
}

export interface AgentVehicleEquipment {
  calibrated_shells?: boolean
  enhanced_armor?: boolean
  improved_pitch_limits?: boolean
  raw?: number[]
}

export interface AgentPlaybackShot {
  t_fire: number
  shooter_eid: number
  target_eid?: number
  from: [number, number, number]
  to: [number, number, number]
  flight_secs: number
  via?: [number, number, number][]
  leg_secs?: number[]
  shell_speed: number
  hit: boolean
  /** 命中结果位图（method38 作者专属；他人缺省/0）。命中特效分型优先用它：
   *  0x0008 跳弹 / 0x0010|0x0040|0x0100|0x1000 击穿族 / 其余未穿。
   *  缺位图时 `game_hit_result` 兜底：4 = moduleDamageHit（模块损伤/瘫痪，
   *  11.22.0 客户端定名）属穿透/伤害族。 */
  hit_flags?: number
  ricochet: boolean
  game_hit_result: number
  damage: number
  is_kill: boolean
  is_author: boolean
  shell_kind?: string
  shooter_name?: string
  target_name?: string
}

export interface AgentKillEvent {
  t: number
  killer_eid: number
  victim_eid: number
  cause: number
  assister_eid?: number
  death_reason?: number
}

export interface AgentAoiPresence {
  eid: number
  t_in: number
  t_out?: number
  hp_raw?: number
}

export interface AgentSupremacyBaseTransition {
  clock: number
  base_id: number
  owner_team?: number | null
  capturing_team?: number | null
  capture_progress?: number | null
}

export interface AgentSupremacyPointsSample {
  clock: number
  team: number
  points: number
}

export interface AgentAssaultBaseTransition {
  clock: number
  progress: number
}

export interface AgentReloadEvent {
  clock: number
  eid: number
  phase: number
  duration_s: number | null
  count: number | null
}

export interface AgentReloadEffectiveEvent {
  clock: number
  eid: number
  duration_s: number
}

/** 装填状态快照（上游 `reload_states`，arena subtype 15/17 的无 f2 条目）：
 *  `duration_s` = 该状态下下一发的装填节奏时长（单发=完整装填；弹夹/弹鼓=当前生效的
 *  装填间隔：满弹为夹内间隔、空夹为整夹/补槽时长）；`count` = 该时刻已装填发数。
 *  开局列表 = 本方全队满弹清单，所以“整场未开火的本方车”也有可信装填遥测。 */
export interface AgentReloadStateEvent {
  clock: number
  eid: number
  duration_s: number
  count: number
}

export interface AgentArmorStateTrack {
  eid: number
  t: number[]
  state: number[]
}

export interface AgentAuthorShellEvent {
  t: number
  shell_id: number
}

export interface AgentDestructibleArea {
  eid: number
  x: number
  z: number
}

export interface AgentDestructibleEvent {
  clock: number; area_eid: number; prop: number; slot: number
  fall_dir: number; body_len: number; args: number[]
}

export interface AgentPlaybackFacet {
  version: number
  meta: AgentPlaybackMeta
  vehicles: AgentVehicleTrack[]
  shots: AgentPlaybackShot[]
  kills: AgentKillEvent[]
  periods: Array<{ clock: number; period: number; remaining_s: number; duration_s: number }>
  visibility: AgentAoiPresence[]
  supremacy_bases?: AgentSupremacyBaseTransition[]
  supremacy_points?: AgentSupremacyPointsSample[]
  assault_objective_present?: boolean
  assault_bases?: AgentAssaultBaseTransition[]
  consumables?: AgentConsumableEvent[]
  module_crew_states?: AgentModuleCrewState[]
  reloads?: AgentReloadEvent[]
  reload_states?: AgentReloadStateEvent[]
  reload_effective?: AgentReloadEffectiveEvent[]
  author_shell_timeline?: AgentAuthorShellEvent[]
  armor_states?: AgentArmorStateTrack[]
  detached_turrets?: AgentDetachedTurretTrack[]
  destructible_areas?: AgentDestructibleArea[]
  destructible_events?: AgentDestructibleEvent[]
  chat_channels?: AgentChatChannel[]
  chat_messages?: AgentChatMessageEvent[]
  notifications?: AgentNotificationEvent[]
  chat_events?: AgentChatEvent[]
  module_damage_events?: AgentModuleDamageEvent[]
  module_repair_events?: AgentModuleRepairEvent[]
  module_repair_progress?: AgentModuleRepairProgress[]
  track_repair_events?: AgentModuleRepairEvent[]
  track_repair_progress?: AgentModuleRepairProgress[]
  damage_events?: AgentDamageEvent[]
  markers?: AgentBattleMarkerEvent[]
  /** 客户端 GAME_MODE_DATA 的模式内部名（如 `regular` / `rating` / `pure_equalizer`）。 */
  game_mode?: string
  /** Tier Equalizer（并驾齐驱）逐车原始系数（客户端 TIER_EQUALIZER_DATA）。
   * `vehicle_id` 是客户端战斗局部编号域，不是实体 eid；缺省 = 非该模式/无广播。 */
  tier_equalizer?: AgentTierEqualizerEntry[]
}

export interface AgentTierEqualizerEntry {
  vehicle_id: number
  armor_factor: number
  piercing_power_factor: number
}

export interface AgentDamageEvent {
  t: number
  victim_eid: number
  damage: number
  hp: number
  source_eid: number
  cause: number
}

export type AgentChatEventKind = 'message' | 'command' | 'join' | 'leave' | 'channel_created' | 'other'

export interface AgentChatEvent {
  t: number
  kind: AgentChatEventKind
  raw_type: number
  channel: number
  sender: string
  text?: string
  command?: number
  target?: number
  command_name?: string
}

export interface AgentModuleRepairProgress {
  vehicle_eid: number
  component_code: number
  clock: number
  progress_pct: number
  remaining_s: number
}

export interface AgentModuleRepairEvent {
  vehicle_eid: number
  component_code: number
  broken_at: number
  clock: number
  state?: 'auto_repaired_to_damaged' | 'full_repaired_clear'
}

export interface AgentModuleDamageEvent {
  clock: number
  victim_eid: number
  component_code: number
  component: string
  state_code: number
  state: 'damaged' | 'critical' | 'no_change' | 'unknown'
}

export interface AgentChatChannel {
  channel_name: string
  id: number
  db_id?: number
  owner?: number
  flags?: number
  is_system?: boolean
  is_read_only?: boolean
  is_secured?: boolean
}

export interface AgentChatMessageEvent {
  t: number
  tag: number
  seq: number
  text: string
}

export interface AgentNotificationEvent {
  t: number
  subject: number
  code: number
}

export interface AgentBattleMarkerEvent {
  t: number
  entity_id: number
  account_id: number
  marker_type: number
  at?: [number, number, number]
  target_eid?: number
}
