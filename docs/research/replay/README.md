# WoT Blitz Replay Protocol Research Archive

本目录记录 WotBTools 对 WoT Blitz `.wotbreplay` 的逆向研究。

> Base scope: Blitz `11.19.0_china` / `11.19.0_china_apple`.
>
> Focused newer-version controls are documented separately; currently this includes
> the 11.20 China Apple Assault full-capture / no-capture single-base controls in `assault-base-state.md`.
>
> Base canonical corpus: 34 unique arenas / 476 settled players.
>
> Current research gate: **P0=0 / P1=0**.
>
> Status: **CORE PROTOCOL RESEARCH COMPLETE / PRODUCTION-USABLE FOR CURRENT 11.19 OBSERVED AND CONTROLLED SURFACES**.

这里的 complete 不表示拿到了全部 Wargaming 私有变量名，也不表示单 POV replay 是 omniscient telemetry。它表示当前 WotBTools 高价值 replay surfaces 已经没有已知 P0/P1 语义 blocker；剩余工作属于 P2/P3 私有符号、低频 enum、实现收敛和未来版本回归。

## 权威读取顺序

后续实现、审查和研究必须按以下优先级读取：

1. **`WOTB_REPLAY_PROTOCOL_11_19_BILINGUAL_COMPLETE_REFERENCE.md`** — 中英双语顶层综合参考；同时区分 protocol truth 与 `main` 当前实现状态。
2. 当前 focused closure 文档，例如 `recorder-camera-state.md`、`type10-movement-transform-closure.md`、
   `method38-0200-device-not-pierced-closure.md`、`assault-base-state.md`、method36 / HP /
   ammo / component 专项 closure。**当 focused closure 明确标记旧解释为 SUPERSEDED/REJECTED 时，以 focused closure 为准，直到综合参考完成下一次 consolidation。**
3. `inventory.md` — canonical fact ledger。
4. `research-completion-audit-11.19.md` — completion gate / remaining-boundary audit。
5. `WOTB_REPLAY_PROTOCOL_11_19_COMPLETE_REFERENCE.md` — 较早英文综合参考；若与 1–4 冲突，以 1–4 为准。
6. `protocol.md` 和早期 broad probe notes — 研究轨迹与历史上下文。
7. `external-wot-blitz-agent-cross-validation.md` — 外部 WoT-Blitz-Agent 研究的 clean-room 交叉验证与待本地闭合候选；**external evidence 不能单独提升 canonical evidence grade**。2026-10-02 已按对方后续证据修订，且**固定了两个不可混淆的快照**（2026-10-02 交叉验证时的线上产物快照 = `v0.3.8` / `f35baa46`（当前生产 pin 以 `deploy/agent/source.json` 为准）；研究引文 = commit `e37e6a7d` + 各文档 blob 号）：§3 记录上游已显式整理 supersede 链并统一为 method8 hash6 两点 AABB 编码的当前结论，但 WotbTools 仍保持 **EXTERNAL_CANDIDATE**，必须本地复现后才能提升；§6 记 method27 args\[21..33) 为**弹道末段速度方向向量**（其受控裁决 0/79 位置、79/79 方向），§5 按载荷长度分族并撤回 24/25B 的"模块损伤百分比"，§7 记搭载选择为**分层证据**（仅 comp blob 为确定性，末档取顶级属启发式），§10 队列逐项加注（标注 ≠ 本地闭合）。

### 核心 Focused Closure 专题索引

以下专题文档被外部契约、功能文档或顶层索引直接引用（同目录其余专项包型与字段研究文档按文件名检索）：

| 文档 | 覆盖主题 |
|---|---|
| [`method07-current-shell.md`](method07-current-shell.md) | Avatar method `0x07`（`a0=0/1`）服务器确认的当前弹种（区分于 Type28 客户端按键） |
| [`supremacy-base-state.md`](supremacy-base-state.md) | Supremacy 基地实时归属与占领进度状态机（Avatar method48 `wrapper12`） |
| [`actual-hp-type5-settlement.md`](actual-hp-type5-settlement.md) | 实际对局 HP（Type5 物化快照 + `PlayerResults` 结算还原） |
| [`field120-gun-marks.md`](field120-gun-marks.md) | `PlayerResults field120` 战车击毁环数（Gun Marks）闭合证据 |
| [`avatar-method19-vehicle-misc-status.md`](avatar-method19-vehicle-misc-status.md) | Avatar method19 车辆杂项状态（`updateVehicleMiscStatus` 族：修履带进度 / 被点亮等） |
| [`turret-direction.md`](turret-direction.md) | 炮塔相对方向（Type7 `propId=2`）受控旋转实验定案与车体 `hullYaw` 证据 |
| [`visibility.md`](visibility.md) | 录像者视角点亮/失察事件流门禁证据（区分 AoI 实体流与真实可见性） |
| [`capture-probe.md`](capture-probe.md) | Type31/Type7 非占点时间线的负控证据（旧结论已由 `supremacy-base-state.md` 取代） |

## 生产契约的权威关系

研究与生产文档不在同一语义层，读取与同步顺序固定为：

```text
raw evidence / focused closure（本目录）
    -> consolidated research reference（bilingual complete reference）
    -> production canonical contract（docs/reference/replay-data.md / replay-parsed-fields.md）
    -> code / tests
```

- production contract 是当前实现与生产语义的 canonical；研究结论只有被 production contract 吸收后才进入生产语义。
- focused closure 明确标 SUPERSEDED/REJECTED 时，以 closure 为准，并把 production contract 的同步作为待办；不能用旧 production 文本反向覆盖新证据。
- 生产契约已按 current 11.19 controlled evidence 维护，不再视为 11.18-era 文档；其中未证明的语义仍标 UNKNOWN。

### 2026-10-18 camera-state correction

`recorder-camera-state.md` supersedes the older Type23/Type31 labels still present in pre-consolidation broad references:

```text
Type23 old: recorder projectile/shot lifecycle toggle
Type23 now: recorder ARCADE/SNIPER scope-control state

Type31 old: aiming-circle/gun-marker size
Type31 now: scoped-camera automatic zoom/FOV-like raw trajectory
```

The old primary semantics are `REJECTED / SUPERSEDED` for the current 11.19 corpus. Exact Type31 physical units/private symbol and the Type23 high-bit meaning remain bounded P2 work.

`docs/reference/replay-data.md` 是当前 production contract，已按 11.19 controlled evidence 维护；若其中某条 Type4 / Type10 tail / legacy direct-damage 解释与 focused closure 冲突，以 focused closure 为准并尽快同步 production contract。

## 研究原则

字段解析新增入口：[Assault wrapper8 字段解析契约](assault-base-state.md#field-decoding-contract--字段解析契约)
记录 nested field1..4、raw/canonical 映射、缺失字段与非法输入处理、字节示例和测试位置；
面向维护者的摘要同步到[回放解析字段字典](../../reference/replay-parsed-fields.md)。

- Evidence grades: `PROVEN / VERY STRONG PARTIAL / PARTIAL / UNKNOWN / SUPERSEDED / REJECTED`.
- `PROVEN` 必须依赖当前 replay 行为；历史 PC/WoT/BigWorld 只做 architecture cross-check。
- numeric IDs 全部 version + entity-class scoped。
- UNKNOWN 默认 raw-preserve，不为了业务完整度强行命名。
- single POV / AoI 是真实信息边界。
- controlled replay 优先于相关性猜测。
- non-blocking != low-value。

## Current P0/P1 closure summary

```text
P0 = 0
P1 = 0

Type10 movement / physical units      CLOSED
Type10 vertical/airborne movement     CLOSED
Type10 trailing byte == onGround      REJECTED and corrected
method36 high-value targeting roles   CLOSED
method38 0x0200 positive sample       CLOSED
recorder ARCADE/SNIPER timing         CLOSED for 11.19
scoped auto-zoom raw trajectory       CLOSED behaviorally for 11.19
```

### Type10 movement

Current 49-byte layout:

```text
0x00 entityId
0x04 spaceId
0x08 attachment/parent entity ID
0x0C position x,y,z
0x18 position/filter-error x,y,z
0x24 hull yaw,pitch,roll
0x30 trailingStateRaw  // semantic UNKNOWN; NOT onGround
```

Canonical population: `1,287,221 / 1,287,221` Type10 packets are 49 bytes.

Controlled speed calibration:

```text
Kanonenjagdpanzer 105 forward  15.8364 unit/s -> 57.011 km/h
Kanonenjagdpanzer 105 reverse   5.5804 unit/s -> 20.089 km/h
```

Therefore `1 Type10 position unit ~= 1 meter` is PROVEN controlled for current 11.19.

Rhm airborne controlled replay independently gives a ballistic Type10-Y trajectory with ~`-9.74 unit/s²` vertical acceleration, while the trailing byte remains `1` for `369/369` recorder samples. Therefore `offset 0x30 == onGround` is REJECTED.

### method38 resultFlags16

```text
0x0001 direct terminal shell kill                                      PROVEN
0x0002 target already dead before attack                               PROVEN sample / low-N
0x0004 fire started                                                     PROVEN
0x0008 ricochet                                                         PROVEN controlled
0x0010 positive material/vehicle penetration by projectile              PROVEN
0x0020 projectile non-penetration / material stop                       PROVEN controlled
0x0040 zero-DF/spaced layer pierced by projectile                       PROVEN controlled
0x0080 zero-DF/spaced layer not pierced                                 PROVEN controlled
0x0100 internal device/module pierced/involved by projectile            PROVEN
0x0200 internal device/module not pierced by projectile                 PROVEN controlled
0x0400 chassis/track damaged by projectile                              PROVEN
0x0800 Gun damaged by projectile                                        PROVEN
0x1000 positive-DF material explosion branch                            PROVEN controlled
0x2000 zero-DF/spaced layer explosion branch                            PROVEN controlled low-N
0x4000 component/device involved by explosion                           PROVEN controlled
0x8000 component/device damaged by explosion                            PROVEN controlled
```

`0x0200` closure comes from the controlled Quby -> Maus replay: first 15 projectiles aimed at the Gun/barrel, second 15 at the Fuel Tank, with `30/30` recorder method29 launches paired same-clock to method38. The critical Gun-phase sample is `0x0240 = 0x0200 | 0x0040`; the same phase also contains `0x0100 + component36`, while the Fuel Tank control repeatedly produces `0x0110 + component33`.

### Components / crew

```text
31 Engine
32 Ammo Rack
33 Fuel Tank
34 Right Track
35 Left Track
36 Gun
37 Turret Rotator
38 Observation Device
39 Commander
40 Driver
41 Gunner
42 UNKNOWN/unobserved
43 Loader
```

### method16 lifecycle

```text
4  damaged/degraded operational
5  critical/disabled
18 automatic critical self-repair -> damaged
19 full repair/clear
10 crew injured/shell-shocked
22 crew healed/clear
```

### Targeting / recorder camera

```text
Type23 low31=1 = ARCADE/default mode                    PROVEN current 11.19
Type23 low31=0 = SNIPER/scoped mode                     PROVEN current 11.19
Type23 high bit                                          UNKNOWN raw-preserve
Type31 = scoped-camera auto zoom/FOV-like raw trajectory PROVEN relationship / VERY STRONG behavior
Type31 smaller raw value = deeper zoom                   VERY STRONG
Type31 exact unit / optical multiplier                   PARTIAL/UNKNOWN
Type39 f5 = turret/gun relative yaw family               PROVEN relationship
Type39 f6 = local gun pitch                              PROVEN relationship

method36.root.field1 = turret/gun relative yaw           PROVEN
method36.root.field2 = gun pitch                         PROVEN
method36.root.field3 = max horizontal angular speed      PROVEN controlled
method36.root.field4 = max vertical angular speed        PROVEN controlled
method36.root.field5 = aiming-time physical scalar       PROVEN
method36.field6.field1 = dynamic gun dispersion/bloom    PROVEN
```

The old `Type23 = shot lifecycle` and `Type31 = aiming-circle/gun-marker size` labels are `REJECTED / SUPERSEDED`. Gun damage makes method36 `field6.field1 ×2`; Reticle Calibration makes both aiming-time and bloom scalars exactly `×0.70` and they restore at the end boundary.

### HP / death

```text
causeFlag 0 = direct/default
causeFlag 1 = fire
causeFlag 2 = ramming
causeFlag 3 = world/self-environment
causeFlag 4 = UNKNOWN
causeFlag 5 = drowning
```

Controlled drowning proves positive-HP terminal death and `deathReason=5 = DROWNING`; therefore `death == HP<=0` is REJECTED.

### Ammunition / special modifiers

```text
Type28 = recorder ammo selection state       PROVEN
method17 = shell descriptor/inventory        PROVEN
modifier 1 = Precision Fire                  PROVEN
modifier 2 = Tungsten Shells                 PROVEN
[1,2] on one hit                             PROVEN
```

## Remaining bounded research

Not P0/P1 blockers:

```text
Type23 0x80000000 high-bit exact meaning
Type31 exact physical unit / private symbol / optical multiplier
post-death recorder-vs-observer camera ownership
component42 exact private identity
method38 rawState0 exact enum symbol
method16 sparse transition-code private names
method36 remaining static coefficient exact names/units
Vehicle prop7/8/9 complete namespaces
method17 init/feed-tail exact fields
unobserved cause/death enum values
Type10 trailingStateRaw exact semantic
Type10 positionError exact generation rule
observer/cosmetic/platform private names
future-version numeric stability
```

## Maintenance rule

任何新的 current-version PROVEN 事实必须同步：focused closure + bilingual complete reference + inventory；若影响 completion gate，再同步 completion audit。UNKNOWN 必须继续 raw-preserve/version-gate。
