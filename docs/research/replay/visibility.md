# 可见性证据笔记（真理性门禁 A）：录像者客户端视角的「点亮/失察」是否有可靠事件流证据

> 日期：2026-08-13。探针：`java/wotb-core/src/test/java/com/wotb/core/VisibilitySignalProbeTest.java`（原 2026-08 服务端 Java parser 时期 `@Tag("probe")` 探针，已于 2026-10-02 随服务端解析器退役删除，不再适用于当前 `main`）。
> 运行记录：`java/visibility-probe-run.log`（5 样本完整输出）。
> 状态：**VERDICT = PARTIAL** —— 事件流中**不存在**可直接证明「录像者客户端当前点亮该敌人」的标志位；
> 但存在两类**可靠交火锚点**（录像者命中某敌 / 某敌命中录像者 + 相机朝向），可作部分可信的点亮时刻证据。

## 1. 样本与方法

| 样本 | 模式(arenaBonusType) | 地图 | 时长 | 录像者 | 录像者存活 |
|---|---|---|---|---|---|
| common/fixtures/replays/random-battle-example.wotbreplay | 1 随机战 7v7 | rift | 302.7s | CHRD-A158布丁(3115055801) | 存活 |
| java/wotb-core/target/probe/p1.wotbreplay | 2 训练房 7v7 | malinovka | 203.4s | 同上 | 阵亡 201.2s |
| java/wotb-core/target/probe/p2.wotbreplay | 4 supremacy | neptune | 170.5s | 同上（team 1） | 存活 |
| java/wotb-core/target/probe/p3.wotbreplay | 4 supremacy | neptune | 145.2s | 同上（team 2） | 阵亡 115.0s |
| java/wotb-core/target/probe/p4.wotbreplay | 4 supremacy | malinovka | 231.9s | 同上 | 存活 |

> 说明：p1–p4 是历次探针产物（gitignored target/），与 docs 中「团队样本 9034890693886323 = p3」一致；
> common/data/（gitignored 本地样本目录）当前不存在；提交夹具 = 随机战样本。

方法：对每样本解析 data.wotreplay 全量包流（类型/时钟/负载），结合 updateArena2 的 eid→账号→队伍映射、
battle_results 权威结算（阵亡时刻/存活），逐候选信号量化。

## 2. 结论总表

| # | 候选信号 | 证据摘要 | 判定 |
|---|---|---|---|
| 1 | type 4 EntityLeave / type 5 enterWorld / type 33 enter-confirm | 本方 7 车开局 0.2–0.9s 全部 enterWorld 且**从不 leave**；敌方首 enterWorld ≈ 首 type-10 包 ≈ 首次移动（Δ0.1–0.2s），1–4 次重进/1–4 次 leave；leave≠阵亡（存活者也有 leave、阵亡者未必有 leave、leave 可晚于阵亡）；enter/leave 与录像者交火无相关性（engaged=0–8%）；距离无固定半径（42–451m） | **排除**（服务器实体流生命周期，非点亮） |
| 2 | type 7 propId=4（文档标注"双态"） | 非双态：每车 50–470 个切换点、值 ∈ {0,1,2,3,258,259,514,515,1026,1027,1282,1283,1538,1539,2051,2306,2307,2562,2563,…}（低位 1/2 + 2^k 位掩码），0.1–0.5s 间隔连续翻转；与位置流出现/消失不同步（dtToPosStart 0.5–200+s 散布）；propId=0（count 26–254, 切换 25–253）同样高频翻转；propId=8 极少（1–3 个） | **排除**（引擎/状态位掩码，非双态可见性） |
| 3 | type 23（录像者开火）/ type 26（敌方炮弹来袭）+ 伤害事件 | **录像者命中锚点**：5 样本共 35 次 recorder-attacker direct-HP 伤害，全部打敌方；**83%（29/35）锚点时刻 type-39 相机 yaw 指向目标**（夹角<40°，含最近样本±0.25s）→「录像者看向并命中 X」是可靠锚点；type 26 = 来袭炮弹告警（28 个 vs 2 次被命中，非 1:1），payload 无攻击者 eid，仅能靠后续伤害归因 | **候选**（交火锚点可作部分可信点亮时刻；「当下点亮」仍非直接证明——盲射命中旧位置的极端情形存在） |
| 4 | 随录像者观察状态变化的流 | type 31/23 窗口 = 录像者存活期（止于阵亡 115.0s/201.2s）；type 39 阵亡后冻结仍发（f0/f1 旋转）；type 35 全局 tick 跨存活；观战镜头实体 13185652（仅 p3）阵亡后 8 次瞬移；Type32 现已证明为同时覆盖 mobile/static materialized entity 的 length-prefixed auxiliary blob，不能由个别敌方时间窗口直接命名为可见性事件 | **Type32 排除为直接可见性信号；其余候选分别保留原判定** |
| 5 | type 10 位置 gap≤5s 聚类 → OBSERVED/LOST（当前 PR） | 5 样本 PR 会发出 2–9 个 LOST/场；敌方首包≈首移动（Δ0.5–3.4s）；gap 含大量非可见性来源：静止（无包）、阵亡后死车（fixture 283127381 有 105.8s gap 而它 97.4s 已阵亡）、断包 | **排除**（服务器流间隔，非点亮；与 2026-08-12 结论一致） |
| 6 | type 8 sub=0/1（13B/19B 短事件） | sub=0 挂在受击方 eid、sub=1 挂在攻击方 eid 且 args 含对方 eid，时间=伤害时刻 → 伤害/命中 UI 通知；sub=7 挂在场景实体 283723061 → 非车辆 | **排除**（伤害通知，非点亮） |

## 3. 逐候选信号的量化证据

### 3.1 type 4 / type 5 / type 33 —— 服务器实体流生命周期（排除）

语义判定依据（跨 5 样本一致）：

- **本方 7 车**：type5=1@[0.45–0.96s]，type33=1@[0.00–0.22s]，**type4=0**，type-10 从 0.7–1.0s 连续到战斗末。
- **敌方 7 车**：type5 首包 = type-10 首包（如 p2 敌方首进 33.82–54.85s 对应首位置 33.92–54.95s；
  fixture 敌方首进 71.32–142.12s 对应首位置 71.41–142.22s），1–4 次重进；type4=1–4 次。
- **leave ≠ 阵亡**：fixture 存活敌 283127373 leave=2；阵亡敌 283127381 leave=0；283127369 leave@200.42 晚于其阵亡 171.4s。
- **enter/leave 与录像者交火不相关**（S9）：ENTER engaged=0–2/15–25（≤8%），LEAVE engaged=0–1/1–12。
- **距离无固定 AoI 半径**：ENTER 时坦克距离 42–451m（中位 121–169m）、相机距离 27–427m（中位 120–206m），
  同一敌可在 46m（明显在视野内）与 451m 处"进入世界"，→ 非距离/视野驱动。
- **重进与位置流 gap 恢复对齐**（fixture）：283127377 重进@136.12≈gap 末 136.2；283127382 重进@164.41/220.92/244.12
  ≈ 其 3 个 gap 末；但 p1 敌 12183255 位置流**零 gap**却 5 进 4 出 → enter/leave 独立于位置流间隔。

结论：type 5/33/4 是 BigWorld 实体在客户端空间的进入/离开（服务器决定何时向该客户端下发实体数据），
**不是**录像者视角的"点亮/失察"。敌方静止时服务器不下发位置、客户端也不建实体——回放里该敌完全"不存在"，
这与「当前点亮」无关（敌在眼前静止也"不存在"）。

### 3.2 type 7 propId 0/4/8 —— 非双态位掩码（排除）

- propId=4：每车 count 25–472、切换 24–471 次；值在 {0,1,2,3,258,259,514,515,1026,1027,1282,1283,1538,1539,
  2051,2306,2307,2562,2563} 等间跳变——相邻值仅差 1/2（位 0/位 1）或 2^k（256/512/1024/2048），且 0.1–0.5s 连续翻转
  → 引擎/档位/炮闩等状态位掩码。若为点亮双态，同一战每车至多几次翻转且应与位置出现/消失同步；
  实测 201 次翻转与 posStart 时间差从 0.5s 到 200+s 均匀散布，**不同步**。
- propId=0：每车 count 10–254、切换 9–253 次，firstVal=1、lastVal=0 → 高频翻转标志，非"存活/点亮"。
- propId=8：每车 1–3 个，值 8961/10497/2236674 等 → 一次性事件（非流式）。
- propId=3（HP，u16）在敌方实体上存在（受击同步、阵亡归 0）——这是"受击/存活"信号，不是点亮。

### 3.3 交火锚点（候选，可作部分可信点亮时刻）

**锚点 A：录像者命中敌 X（recorder-attacker direct-HP damage @t）** → 5 样本共 35 次，全部对敌方。

| 样本 | 锚点数 | 相机数据 | 相机指向目标(<40°) |
|---|---|---|---|
| fixture | 11 | 11 | 8 (73%) |
| p1 | 6 | 6 | 5 |
| p2 | 6 | 6 | 6 |
| p3 | 7 | 7 | 7 |
| p4 | 5 | 5 | 3 |
| 合计 | **35** | 35 | **29 (83%)** |

其中 4 次相机未指向（夹角 44–136°）的样本多发生在后期（录像者远程狙 / 目标在掩体边缘 / 相机数据冻结段）。
锚点语义：录像者此刻**瞄准并命中** X → X 的位置当时对录像者可见（或数秒内可见后盲射命中旧位）。
**不能证明"当前点亮"的极端情形**：目标失察后数秒内静止不动、录像者朝旧位盲射命中——命中只能证明"位置已知"。

**锚点 B：敌 Y 命中录像者（recorder-victim damage + type26 告警）** → fixture 2/2、p1 6/8、p2 3/4、p3 7/8、p4 3/4
的 type26 在 ±3s 内有录像者受击；但 type26 数量 = 被命中次数的 2.4–14 倍（多为近失/队友区炮弹），payload 无攻击者 eid，
攻击者需由伤害事件归因。该锚点证明"有人朝录像者开火"，**不**证明录像者点亮了对方。

**锚点 C：type 23（录像者开火，0=在飞/1=落地）** → 5 样本 113 次开火，仅 21 次（19%）在 [-0.5s,+2.0s] 窗口内匹配到
recorder-attacker 直接伤害（余为未命中/跳弹/未击穿或非 direct-HP）。开火时刻 + 相机朝向同样构成"录像者瞄准某方向"证据，
但目标 eid 只能靠命中归因。

### 3.4 随录像者观察状态变化的流（部分候选）

- type 31（散布衰减流）与 type 23：仅存在于录像者存活窗口（p3 止于 115.0s=录像者阵亡；p1 止于 189.93s≈阵亡 201.2s 前最后一次开火）。
- type 39（相机 7 floats@120Hz）：阵亡后冻结（p3 后 5 元组冻结、f0/f1 观战旋转）；字段映射见 `docs/research/replay/protocol.md`。
- Type32 的旧“25B 事件字节 + 8B double”切法已 **SUPERSEDED**。完整 corpus 证明其结构为
  `entityId + flag + bodyLength + variable body`，并同时覆盖 Type5 mobile/static entity family；个别敌方实体窗口与交火贴合
  只是时间相关，不能证明点亮/失察。→ 排除为可直接消费的可见性信号，body 语义另见 `type32-entity-effects.md`。
- 观战镜头实体 13185652（仅 p3）：0.2s 出生点 → 1.1s 后静止 (0,0,0) → 录像者 115.0s 阵亡后 119.1/120.9/126.3/133.3/134.1/
  134.5/135.5/144.4s 在队友间瞬移（观战镜头切换）。是录像者状态（存活/阵亡）的独立佐证，与点亮无关。

### 3.5 当前 PR 的 gap≤5s observedIntervals（排除，量化）

| 样本 | 敌方 gap>5s 数 | PR 将发出的 LOST 数 | 反例 |
|---|---|---|---|
| fixture | 7/7 敌 | 9 | 283127381 gap=105.8s 而 97.4s 已阵亡（死车流中断，非失察）；各敌首包≈首移动 |
| p1 | 3/7 | 3 | 敌 12183255 位置流零 gap 但客户端 5 进 4 出 |
| p2 | 3/7 | 3 | 同上模式 |
| p3 | 2/7 | 2 | — |
| p4 | 4/7 | 5 | 283127381 类反例 |

LOST 事件对"敌人静止/死车/断包"全部误报，对"录像者实际失察"无法验证——**不得作为可见性**。

## 3.6 多样本复跑（2026-08-13，common/data 扩充后：6 个 11.18 样本 + 9 个 9.4–10.1 旧版样本）

- 旧版样本（9.4.0/9.8.x/10.1.0，2022–2023）可解包但 eid→账号映射为空（withT5=0/withPos=0），不参与可见性判定；仅作编码稳定性佐证（type-7 valueLen=2 自 9.4.0 起一致）。
- 现代样本（11.18.0）gap 聚类误报 LOST 交叉验证：fixture=9、1535(malinoka mode2)=3、1555(neptune mode4)=3、1600(neptune mode4)=2、1604=5、Maus(holland mode4)=（见 vis-run2.log）——每场必有误报；
- 敌方首包≠交火交叉验证：全部现代样本 engBeforePos=false（首包早于或晚于首次交火、部分敌全程无交火却有位置流）；
- ENTER/LEAVE 与交火相关率跨样本维持 0–8%（ENTER engaged 0–2/19–25、LEAVE engaged 0–1/5–12）。
- 结论不变：**VERDICT=PARTIAL**（无客户端点亮标志；gap 聚类=伪上帝视角已多模式坐实；仅交火锚点部分可信）。

## 4. 六条验收对照

| 验收 | 现状 | 判定 |
|---|---|---|
| ①录像者客户端视角相关 | 无直接视角标志；仅 type 23/26/31/39/32 属录像者客户端流（存活窗口内） | 部分（锚点级） |
| ②区分从未/当前/失去/重新观察 | 无法从事件流区分；enterWorld 只反映服务器实体流 | 不满足 |
| ③两模式一致 | 5 样本（随机/训练/supremacy）类型集与结论一致 | 满足（一致性无助于可见性） |
| ④不因静止/断包误报 | gap 聚类必然误报（见 3.5 反例） | 不满足 |
| ⑤解释 recreate/离场/阵亡/战斗结束 | type 4/5/33 可解释实体进出世界；leave≠阵亡；type 31 止于录像者阵亡；type 13/14 定战斗结束 | 满足（生命周期，非可见性） |
| ⑥自动化测试 | VisibilitySignalProbeTest 可重复运行输出全部证据（原 2026-08 服务端 Java parser 时期探针，已于 2026-10-02 随服务端解析器退役删除，不再适用于当前 `main`） | 满足 |

## 5. 结论

**VERDICT: PARTIAL** —— 事件流中不存在可直接证明「录像者客户端当前点亮该敌人」的标志位
（type 4/5/33 与 type-10 gap 均为服务器实体流生命周期，type 7 propId=4/0 为状态位掩码，type 8 sub 0/1 为伤害通知）；
**能可靠提供的是交火锚点**：录像者命中敌 X（35 次/5 样本，83% 相机指向目标）与敌命中录像者（type 26+伤害归因），
可构造「部分可信点亮时刻集合」，但覆盖稀疏（每战 5–11 个时刻），且无法证明"当下点亮"（盲射旧位极端情形）。

如需完整时间线可见性，唯一可靠路径是**游戏内录屏标注点亮时刻**做 ground truth，再用其校准候选信号
（enterWorld/leave、Type32 raw body、相机朝向+视野几何）。

## 6. 需要用户补充的样本/录屏

1. **录像者客户端录屏**（含小地图/标记开关），时长覆盖一次完整战斗，**逐秒标注每个敌方车辆"点亮/失察"精确时刻**
   （≥2 场：一场随机 7v7、一场 supremacy；最好含录像者阵亡后的观战段）。用于验证：
   (a) enterWorld/leave 是否与点亮边界一致；(b) Type32 body 是否存在经实体类型区分后才成立的点亮/失察/命中字段；
   (c) 相机朝向+视野内目标是否=点亮。
2. **同一场战斗的双方视角回放**（若可得）：对照"我方视角下 X 何时可见"与"X 视角下我何时可见"，区分团队点亮与个人点亮。
3. 任意第三方法/地图的原始回放（含 common/data 本地样本即可，越多越好），用于交叉验证 enterWorld≈首移动规律的稳健性。

## 7. 运行方式

> 注：`VisibilitySignalProbeTest` 属于 2026-08 服务端 Java parser 时期探针，已于 2026-10-02 随服务端解析器退役删除，以下 Maven 复跑命令不再适用于当前 `main`，仅保留作当时实验记录。

```powershell
cd java
$env:JAVA_HOME="$env:USERPROFILE.jdksjdk-21.0.1"
mvn -s settings.xml -pl wotb-core test -Dtest=VisibilitySignalProbeTest -Dsurefire.failIfNoSpecifiedTests=false
```

- 无样本时自动跳过（Assumptions.assumeTrue）。
- 建议加 `-pl wotb-core`：wotb-web 当前处于并行编辑中（MapOverview DTO 正在被改），全 reactor 可能编译失败；
  本探针不依赖 wotb-web。
- 输出写入 stdout（surefire report 同步），完整运行日志保留在 `java/visibility-probe-run.log`。

## 8. 附注：过程中发现的生产代码问题（仅报告，未改）

- `EventStreamReader.extractArenaSnapshots`（历史 Java 实现，2026-10-02 已退役；updateArena sub 47 存活名册）在 5 样本上全部返回 0 条：
  子类型 47 的负载布局（`49 000000 ffffffff… 0000 <double> …`）与解析假设不符，解析在 quirky-length 阶段失败。
  这不影响本门禁结论（存活名册与点亮无关），但若团队后续要权威死亡时间线，需在上游 Rust Core
  （pin `deploy/agent/source.json`）侧确认该布局（原 Java 解析器已退役，不再修复）。
- `java/wotb-core/src/test/java/com/wotb/core/TurretDirectionProbeTest.java`（并行门禁 B 产物；原 2026-08 服务端 Java parser 时期探针，已于 2026-10-02 随服务端解析器退役删除，不再适用于当前 `main`）当时有两处编译错误
  （缺 `import java.util.Set`；`.orElse(0).floatValue()` 对 double 解引用），已做最小修复（只补 import 与类型转换，
  未动其逻辑），以恢复 testCompile。
