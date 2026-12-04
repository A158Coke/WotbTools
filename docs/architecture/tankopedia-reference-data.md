# Tankopedia 应用级参考数据

## 决策

Tankopedia 是应用级不可变参考数据。10 个 classpath 资源文件 `tankopedia-tier1.json` 至 `tankopedia-tier10.json` 在每个 JVM 进程内仅加载一次，由所有后端消费者共享。

应用级统一入口为：

```java
TankopediaReferenceData.tankopedia()
```

`Tankopedia.load()` 仅作为旧调用方的兼容外观保留，必须返回同一个共享实例，不得重新读取 classpath 资源。

## 原因

Tankopedia 既不是单场回放局部状态，也不是单个功能域的私有状态。战局回放（Battle Playback）、AI 复盘、回放结算映射、车辆详情以及其他后端流程都消费同一份静态车辆参考事实，例如：

- 权威展示名；
- 等级（tier）；
- 车种（vehicle class）；
- 系别/国家（nation）；
- 数据无歧义时的单车均伤（alpha damage）；
- Tankopedia 基础血量（base HP）；
- 人工维护的补充信息（`extraInfo`）。

在 helper 或 service 内各自加载副本不仅带来不必要的内存与初始化开销，更重要的是会让功能工具分散持有参考数据生命周期，容易导致 Playback、AI 与车辆详情之间出现语义漂移。

## 生命周期与不可变性

目标生命周期如下：

```text
classpath tankopedia-tier*.json
        ↓ 仅加载一次
TankopediaReferenceData
        ↓ 共享不可变 Tankopedia
Playback / AI / 回放服务 / 车辆详情 / 其他消费者
```

构建发布后的 Tankopedia 状态完全不可变：

- 按 `tankId` 查询的映射表不可变；
- 已知车辆名称集合不可变；
- 按 `tankId` 查找为 O(1)；
- 任何请求或回放处理流程都不会重新加载 JSON 资源；
- 调用方无法修改共享参考数据。

该引用为进程内共享，生命周期与 JVM 一致。更新 Tankopedia 文件后在下一次应用部署或重启时生效；系统刻意不支持运行时热修改。

## 职责边界

`Tankopedia` 负责车辆参考事实的解析与查询。

`TankopediaReferenceData` 负责应用级生命周期以及唯一共享实例。

业务功能代码拥有 Tankopedia 事实的业务解释权。例如，Battle Playback 可将 Tankopedia 基础血量作为敌车开局临时展示值，但 Tankopedia 本身不决定 HP 权威或可见性语义。

`ReplayDisplayNames` 只是展示层外观，可在解析兼容/展示向字段时使用共享参考数据，但不得自持懒加载或静态 Tankopedia 实例，也不得演变为结构化车辆事实的通用访问 API。

## 新代码约定

需要结构化 Tankopedia 事实的新后端代码应直接调用：

```java
TankopediaReferenceData.tankopedia().info(tankId)
```

不要仅为了暴露另一个 Tankopedia 字段而在 `ReplayDisplayNames` 上新增方法。

既有 `Tankopedia.load()` 调用方由于已解析到同一共享应用引用，可按需逐步整理；新代码应优先显式使用 `TankopediaReferenceData`，使生命周期归属在代码审查中清晰可见。

## 搜索别名不属于参考数据

`common/tank_aliases.json` 是 WotBTools 的**搜索元数据**，而非游戏事实数据，其维护归属与生命周期独立于上述参考数据文件：

- **开发者人工维护**：单条编辑以及经人工复核的客户端简/全称导入均在仓库内维护。批量导入必须具备精确的车辆与 key 匹配以及完整的来源溯源记录（见下文）。资产刷新或 Tankopedia 同步绝不会重新生成该文件；禁止由 LLM 或社区 API 猜测车辆别名。
- **按需稀疏与可选**：文档将规范十进制 `tank_id` 映射到非空别名字符串数组。无别名的车辆直接省略——**缺失的 `tank_id` 等价于 `aliases = []`**，因此不得存储空数组，向 `tank_cache.json` 新增车辆也无需改动别名文件。空对象 `{}` 合法；导入快照只收录经核验且与规范英文名不同的名称。
- **仅用于搜索**：别名只用于扩大 Tankopedia 搜索召回范围，绝不进入车辆身份、界面展示名或排序名、回放车辆名、导出文件、HTTP 契约或 `tank_cache.json` 上游 schema。别名只影响发现，不影响身份。
- **不区分语言域**：单一扁平数组同时容纳中文、英文及其他社区常用拼写；搜索召回不依赖当前 UI 语言。
- **纯前端构建期传输**：该数据集在构建时由 `frontend/src/utils/tankopediaQuery.js` 引入（`normalizeTankCache` 投影 `aliases`；`selectTanks` 优先排序精确匹配规范名的结果，其次按 `max(规范名, 别名)` 相关性打分并以规范名打破平局），机制与 `common/map_names.json` 一致。没有后端端点、数据库表或第二个资产源，Web 与 Android 内嵌前端分发完全一致的数据。
- **CI 严格失败（fail closed）**：`common/python/validate_tank_aliases.py`（由 `common/python/tests/test_validate_tank_aliases.py` 守卫）会拒绝非法 JSON、重复的 `tank_id` 键、非对象根节点、无效或未知 `tank_id`、非数组值、空数组、非字符串或空白别名，以及同一车辆内忽略大小写的重复别名。跨车重复别名保持为 warning，因为两辆车可能合法共用同一个社区简称。
- **对照完整车辆名录校验**：`tank_id` 对照覆盖**全部等级**的 `common/tank_ids.json` 校验，因此任意等级的 Tankopedia 车辆都可以配置别名（见下一节）。

`tank_cache.json`（资产面）与 `tankopedia-tier{1..10}.json`（本文所述参考数据）仍是车辆事实数据；别名文件仅作为其旁的附加搜索元数据存在。

### 经人工复核的国服客户端名称

2026-10-17 导入来自国服 Android 客户端（`com.netease.wotb`），版本为 `11.21.0.155_7380044 release/11.21.0 WOTB_Android_Windows_china`，贡献了 **471 辆车的 552 个官方别名**。其 `Strings/zh-Hans.yaml` 语言码为 `zh_ne`。当官方简称与全称不同时两者均保留；去除首尾空白并省略忽略大小写的重复项（含与规范英文名相同者）。官方名称中有区分意义的标点必须保留：例如 `T-34*` 是 `4657`（Type T-34）的国服名称，用于区别 `1`（T-34）与 `2849`（T34）。Tankopedia 将字面 `*` 查询视为限定符：仅对包含 `*` 的名称/别名计分。对于不含 `*` 的查询，带 `*` 别名可补足规范名未命中的召回（例如 `Mk I重型坦克` 或 `重型坦克` 仍可命中 `Mk I*重型坦克`）；若规范名本身已命中，则保留规范名相关性，不因带 `*` 别名而抬高排序，从而在保持常规召回的同时确保 `t34*` 精准定位 Type T-34。其他示例：`6929`（Maus）包含 `“鼠”式`，`10113`（Carro 45t）包含 `45t战车` 与 `45t战斗战车`。

此外补充了 1 条经人工复核的键盘拼写 `T-22中型`（拉丁字母 `T`，U+0054），以补充官方的 `Т-22中型`（西里尔字母 `Т`，U+0422）；两者均映射到 `19969`（T-22 medium），官方拼写予以保留。因此当前维护数据集包含 **471 辆车的 553 个别名**。这是显式登记的搜索别名，不引入全局西里尔/拉丁字母归一化规则。

精确匹配规范英文名的查询（去除首尾空白、忽略大小写）优先于别名模糊匹配。例如，查询 `AMX M4 45` 会将 `6977` 排在 `4417`（AMX M4 mle. 54）之前，即使后者的别名 `AMX M4 54` 在模糊分词总分上更高；非精确匹配继续按模糊相关性与规范名平局规则排序。

英文参考名录来自 commit `6766effe57cf396d2b8cbeca8255cb2bfb773eb5` 处的 `common/tank_ids.json`：**738 辆车**，BlitzKit 游戏版本 `11.21.0.1235_7376187`，`tanks.pb` SHA-256 为 `c8a085787a76a4fcdb5f31c5d6a3e42720ba937d62c1653b2ee1e0778f03243e`。提取过程复用了 [WoT-Blitz-Agent 客户端提取工具](https://github.com/fanypcd/WoT-Blitz-Agent/blob/8dcec2c6463f23116871157ef6d64985875efd67/tools/extract_vehicles.py) 及其同 commit 的 `data/tank_id_bridge.json`，**同时**按规范 `tank_id` 与 `nation/model_code` 关联，再按每辆车的 `shortUserString` / `userString` 解析完整本地化 key；不回退至裸 key，也不使用模糊匹配或机翻名称。

738 辆参考车辆中，708 辆取得精确核验匹配，30 辆跳过（25 辆无对应本地化字符串、5 辆未出现在客户端车辆索引中）。核验结果与英文名一致的车辆不生成别名，缺失名称不建占位符。`九七中战` 合法同时归属 `2145` 与 `4401`，校验器对这一对报告 1 条跨车 warning 并放行。

**存储决策**：将这份体量精简、经人工复核的搜索配置以 `common/tank_aliases.json` 保存在 Git 中，使审查与回滚与 Web/Android 发布保持原子一致，无需后端表、资产服文件或第二套运行时映射。原始 APK、完整语言包、车辆 XML 索引及中间映射报告均不入库，仅在此记录其来源溯源信息。本快照的源文件 SHA-256 如下：

| 解包客户端内源路径 | SHA-256 |
|---|---|
| `Strings/zh-Hans.yaml` | `08cbef0d23224647746fd614ebcc0b5716b04c101c0ef53bd7e86cdd752e73cb` |
| `XML/item_defs/vehicles/china/list.xml` | `00a2d6480b63b3af5585a6ad2ffa9384a36fa0d0bb70dadedf932b453180b4a3` |
| `XML/item_defs/vehicles/european/list.xml` | `d01f9f15b345b22d3b951dcc683382d2171b3932ebf01b83e34800ae75aa9be5` |
| `XML/item_defs/vehicles/france/list.xml` | `4788522019915fc7fada976c28dfab9434a55befd02955f610ed47f5957a3272` |
| `XML/item_defs/vehicles/germany/list.xml` | `58776bd3102e34aa7a0bc762dc90c9a554f8e14302af41cdab1b0d2fc11530a3` |
| `XML/item_defs/vehicles/japan/list.xml` | `472a2118fb3f3c24462abbe4e109b7c50c290f751a98af4a06ceb40a42227799` |
| `XML/item_defs/vehicles/other/list.xml` | `5d8219ff4aecb50038353aa2717552bbeff72fc72057b621df9a8617ab92abec` |
| `XML/item_defs/vehicles/uk/list.xml` | `4aea16b497d98b10d181114182f376dbc6b475a151e2ca5763666cb8de4007bf` |
| `XML/item_defs/vehicles/usa/list.xml` | `cc1b957742687a9bab3f1eaeb76876ce613d31d27d3e3cc79fe2d9c2fa10a01f` |
| `XML/item_defs/vehicles/ussr/list.xml` | `5fd6c699b026cd58d68a82ea6754b3bc27aed93f4061baf23a2cdb7d7de51a90` |
| `version.txt` | `cebb290ac669bd9bd0bbc6b2be4bccd8fe40a3e6a90ee9aeabf93bc294a23012` |

后续复核导入流程：

1. 使用上游提取工具在本地解包官方客户端，记录客户端版本、工具修订号及输入文件哈希，并在本地保留解包源供核验。
2. 对照上游 bridge 与仓库当前已提交的英文名录交叉校验客户端车辆 ID 与 `nation/model_code`，仅解析精确的简称/全称本地化 key；对缺失或不匹配记录跳过并报告数量，绝不编造名称。
3. 将核验后的简/全称**合并**入现有数组，保留手工添加的社区别名；去除首尾空白、按单车忽略大小写去重并省略与规范英文名相同的值；保留 `T-34*` 等官方名称限定符（模糊归一化下可能折叠的拼写仍用于区分不同车辆）；对照真实搜索行为核查碰撞，不随意删除已核验名称；允许合法共用的中文名称；按 `tank_id` 数值升序排列以保持 diff 可读。切勿用新客户端快照整文件覆盖，也不要仅因某版客户端缺项就删除已有别名。
4. 更新本溯源章节，运行 `python3 common/python/validate_tank_aliases.py`、`python3 -m unittest discover -s common/python/tests -p test_validate_tank_aliases.py`，以及针对性的 `frontend/src/utils/tankopediaQuery.test.js` 搜索集成测试；审查数据 diff 后再提 PR。Android 内嵌数据集同样需要按常规版本流程更新。

## 完整车辆名录（`common/tank_ids.json`）

分等级数据文件（`tankopedia-tier{1..10}.json`）与资产面的 `tank_cache.json` 覆盖全部等级。`common/tank_ids.json` 是面向别名校验器及其维护流程生成的离线参考名录，仅包含车辆 ID 与权威名称：

```json
{
  "meta": {
    "source": "blitzkit production definitions",
    "source_game_version": "11.21.0.1235_7376187",
    "source_hashes": { "tanks": "c8a0857…" },
    "generated_at": "…",
    "count": 738
  },
  "vehicles": { "1": "T-34", "9297": "FV215b 183" }
}
```

- **仅保存 `tank_id` ↔ 权威名称**：不含等级、数值或图片。车辆事实保存在分等级文件（1–10 级）与资产面 `tank_cache.json`（全等级）；本名录只是关联键参考，不是属性数据源，禁止从中读取车辆属性。
- **自动生成、禁止手改**：由 `common/python/_tankopedia_roster.py:roster_payload` 从生成分等级文件的同一份 BlitzKit 稳定快照的*未过滤* `parse_tanks` 结果构建，确保名录与分等级文件对应同一游戏版本。
- **随既有数据同步刷新**：`Data / Tankopedia Update` 工作流（`.github/workflows/update-tankopedia.yml`，手动触发）将其与分等级文件一同写出并随自动化 PR 提交；本地运行 `python common/python/update_tankopedia.py` 或 `sync_tankopedia_snapshot.py` 行为一致。不维护第二套拉取脚本或第二个上游。
- **严格失败（fail closed）**：`validate_roster` 拒绝空名录或数量跌幅超过 `MIN_TIER_COUNT_RATIO`（与分等级数据共用阈值）。`common/python/tests/test_update_tankopedia_roster.py` 中的 `RosterTest` 额外断言：仓库已提交的分等级文件中的每辆车都必须以**完全相同的名称**出现在已提交名录中，且名录覆盖量不少于分等级文件总量。反向不作强断言，允许名录来自更新的快照。
- **覆盖规模**：游戏版本 `11.21.0.1235` 下共 **738 辆车**（1–10 级），与当前全等级属性库对齐。它与 `tank_cache.json` 源自同一套 BlitzKit 客户端定义，因而两者种群保持同步；上游已发布但本名录尚未刷新到的新车在数据同步前会被校验拒绝，这正是预期的 fail-closed 行为。

### 如何新增别名

1. 在完整名录中查找 `tank_id`（按规范名子串匹配，覆盖全等级）：

   ```bash
   python -c "import json,sys;[print(i, n) for i, n in json.load(open('common/tank_ids.json',encoding='utf-8'))['vehicles'].items() if sys.argv[1].lower() in n.lower()]" 183
   ```

   ```text
   9297 FV215b 183
   ```

2. 编辑 `common/tank_aliases.json`。整个文件是单层扁平对象；向已有 `tank_id` 追加或新增键，绝不写入空数组：

   ```json
   {
     "9297": [
       "183",
       "大白兔",
       "死星",
       "Death Star"
     ],
     "24577": [
       "268 四代"
     ]
   }
   ```

   以下写法会被 CI 拒绝（每行代表一类独立违规）：

   ```json
   {
     "9297": [],                      // 空数组 —— 应直接省略该键
     "4481": "起重机",                 // 值必须为数组
     "6225": [183],                   // 别名必须为字符串
     "13569": ["", "   "],            // 空白别名
     "385": ["907", "907"],           // 单车内忽略大小写重复
     "999999999": ["foo"],            // 未知 tank_id
     "012": ["bar"]                   // tank_id 必须为规范十进制字符串
   }
   ```

   （实际文件为纯 JSON，不含注释。）别名无需翻译也不进 locale：同一扁平数组保存所有拼写，`zh` 界面同样可以搜到 `Death Star`。

3. 本地校验后提 PR：

   ```bash
   cd common/python && python validate_tank_aliases.py
   ```

   ```text
   tank_aliases.json OK: 2 vehicles, 5 aliases
   ```

   `WARNING: TANK_ALIASES_CROSS_TANK_DUPLICATE` 属于提示信息：允许两辆车共用同一个社区简称，排序由搜索相关性决定；其他任何违规都会抛出异常并令 CI 失败。

## 与 Battle Playback 的交互

Battle Playback 的 HP 权威规则见 `docs/features/battle-playback-hp-authority.md`。

对于首次收到可信回放 HP 之前的敌方车辆，Playback 可从该共享参考读取 Tankopedia 基础血量并以 `TANKOPEDIA_BASE_PROVISIONAL` 暴露。一旦该车出现可信回放 HP，Playback 永久切换为回放权威；共享 Tankopedia 保持参考数据定位，绝不允许覆盖回放事实。

## 配车器（Configurator）属性计算

Web 与 Android 的车辆配置与对比共用 `frontend/src/replay-local/compute/characteristics.ts`。Windows Steam 11.22.0 构建 `11.22.0.1379_7407169` 在 `wotblitz.exe` VA `0x1a8f4da` 与 `0x1a8f68b` 处按 `0.57 + 0.43 × mastery` 计算乘员效能（先将基础熟练度与加算补给点转为比例）。车库分别使用车长系数计算视野（`0x1a8f233`）、炮手系数计算瞄准与散布项（`0x1a8fbbc`、`0x1a8feaf`）以及炮塔转速（`0x1a9081b`）、装填手系数计算装填（`0x1a8fcf5`），以及驾驶员系数计算各类地形阻力（`0x1a912a8`、`0x1a912c0`、`0x1a912e0`）。配车器在时间、速度与阻力计算中采用相同的乘员系数。

对于常规主炮，肾上腺素（Adrenaline）将装填时间除以所选数据集的 `1 + gunReloadSpeedIncrease / 100`；条件技能触发时，Rage 与 Adrenaline Rush 各自将时间乘以 `1 − level × perLevel`。回放 `20260902_2045__Anonyme_J39_Type_5_Exp_3354568815024678.wotbreplay` 中 Zetsu 的 `0x23` 更新实测：双补给为 `12.494454 s`，开启 Adrenaline 为 `10.679021 s`，任一 VII 级条件技能触发为 `9.931490 s`。在 `20260930_2127__Anonyme_GB48_FV215b_183_581811140883713611.wotbreplay` 中，仅开 Adrenaline 为 `17.024527 s`，血量跌破 15% 时为 `15.832809 s`，两项效果同时激活时击杀触发为 `14.724513 s`。这些更新验证了时间乘数的独立叠加规律。两项技能同时生效时，Zetsu 在展示取整前算得 `9.236285 s`；DPM 与射速均基于未取整时间计算。

上述证据覆盖共享乘员乘数与所列常规主炮效果。其他修正项（包括完整车库瞄准时间算法及兼职乘员）的端到端精确对齐仍需进一步客户端证据；已发布模块数据目前仅列出主职责。同一审查亦对照 11.22.0 物品定义核验了输弹机（gun rammer）、通风（ventilation）、燃油（fuel）、火药（gunpowder）、履带齿（grouser）装备与准星校准（Reticle Calibration）的单项系数；组合与条件叠加效果仍需单独验证。

## 测试与不变量

回归测试须持续守卫以下不变量：

1. `TankopediaReferenceData.tankopedia()` 在应用生命周期内始终返回同一实例。
2. 兼容方法 `Tankopedia.load()` 返回完全相同的共享实例。
3. 重复访问不会重新加载 classpath 资源。
4. 对外发布的集合（如已知车名集合）保持不可变。
5. Tankopedia 既有查询语义保持稳定。

## AI 自由文本车名匹配

完整的 ID/名称库继续完整提供给花名册与车辆查询。`TankNameCorrector` 在其自由文本匹配索引中排除了坐标形名称（`A1`–`K10`，含 `D1`、`D2`、`B1`）以及经复核的多义英文普通词/人名（含 `Agent`、`Wind`、`Fury`、`Explorer`、`Ranger`、`Outcast`、`IS`）。无论是规范拼写还是指向这些多义车名的别名均予排除，即便紧邻玩家昵称也不触发（括号本身不足以证明车辆上下文）。对应文本片段保持原样，不产生纠错或检测记录。无歧义车型名称保留既有纠错规则；所有车辆名称依然可通过 Tankopedia ID 与花名册查询正常解析。
