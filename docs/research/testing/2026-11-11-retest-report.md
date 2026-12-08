# 测试效力复测（2026-11-11 baseline / 2026-11-16 复审更新，Issue #827 Step 0）

本文是 Issue #827 的 baseline 重建设，替代 `2026-11-test-effectiveness.md`（基线 `1cefa174c`，dated 证据）作为当前参照；不修改旧文档的历史结论。2026-11-16 复审修复了等价重命名、变异有效性分类、分类器正则切块与台账区间计数四处口径问题（见「评审跟进」）。

## 工具（已提交，可重复）

| 脚本 | 作用 |
|---|---|
| `scripts/testing/classify-source-text-tests.mjs` | 结构化扫描 frontend/src 全部 `*.test.*`，按用例粒度分类「引用生产源码文本」的断言；输出逐例清单 JSON。用例切块会跳过注释、字符串与正则字面量（源码守卫常用的 `/...\{.../` 不再截断用例体）；边界未闭合的用例记入 `parseAnomalies`，不静默判成非文本测试；Windows CRLF 检出统一归一为 LF。仍非完整 AST，逐例处置需人工复核（见台账）。 |
| `scripts/testing/source-text-probes.mjs` | 对每个「生产源文件 → 读取方测试集合」执行语义变异探针（FLIP_CMP / NUM_OFF，变异点必须落在注释/字符串区间外）与等价重命名探针。变异先过解析校验：不可解析的变异记 invalid，不计入捕获率；vitest 非零退出但无断言失败（转换/收集错误、超时）记 invalid/inconclusive。等价重命名按 TypeScript symbol 的绑定身份，只改声明与同 symbol 引用（保留关键字、属性键、字符串与对外导出名）；内置 `from` 负面控制自检（整词替换会破坏 import，绑定重命名不会）。固定 seed=827；未变异基线必须全绿否则跳过该源并如实记录。 |
| `scripts/testing/source-text-inventory.json` | 分类器输出快照（当前树；2026-12-08 重新生成，671 扫描 / 80 读取源 / 217 文本断言）。 |
| `scripts/testing/probe-matrix-*.json` | 探针原始矩阵；各组来源提交见下表，不代表同一棵树。 |

历史矩阵复现使用生成该矩阵时的 runner。干净 checkout → `node scripts/testing/classify-source-text-tests.mjs` → `node scripts/testing/source-text-probes.mjs --inventory ... --out ...`。探针在独立检出上运行（会临时改写生产源文件），不要在未提交工作区运行。

快照口径：当前 inventory 固定到 `133e7ef8d38d3000c00c92f4fe63de12ecf60cfe` 的树（Wave 1–3 已改写 / 删除文本守卫后的树，且已合并最新 main）。inventory 重跑为 **444 个测试文件 / 69 个读取生产源码 / 231 个文本断言用例**（parseAnomalies=0；含 `.toContain`、`stripComments(readSrc(...))` 包装器与 `[read(...), ...].join()` 数组聚合读取变量）；矩阵使用 seed=827；各组来源独立记录，不能把跨提交数字汇总为当前 head 的测量结果。历史基线用同一分类器在历史提交 67fdb2be 的树上重建为 `scripts/testing/source-text-inventory-wave0.json`（300 个文本用例），只用于历史台账对齐，不与当前 231 例直接比较。

## 规模与裁剪说明

- 本轮每源文件探针上限：语义 6、重命名 3（旧审计为 40+15，按本会话运行时长裁剪；脚本可用 `--max-semantic/--max-rename` 调高，结论梯度见 Known Risks）。原审计「每模块簇 ≥20 语义 + 10 重命名」的下限在 per-source 视角下由 scene 簇聚合近似覆盖（scene 簇含 ~26 个源文件）。
- 探针范围：`src/scene/` 读取的生产源、`.css`、`.vue`。数据契约（读 `.json` 产物）、`api/*` 与 ownership/config 守卫不在范围。

## Inventory 结果（PR #957 head，2026-11-16）

- 扫描 444 个测试文件；69 个读取生产源码；其中 **231 个用例**的断言引用源码文本（parseAnomalies=0）。
- 集中地：`components/AgentArmorView.dom-contract.test.js`（57）、`scene/sceneryMaterials.test.js`（52）、`scene/playbackScene.occlusion.test.js`（15）、`scene/groundPass.test.js`（13）、`vehicle-models/extractor.test.js`（7）、`app/navigationPressedFeedback.test.js` / `scene/pickDebug.test.js` / `styles/light-theme-source-regression.test.js`（各 5）等。完整清单见 `scripts/testing/source-text-inventory.json` 与台账草稿 `2026-11-11-disposition-ledger-draft.md`。
- 旧审计 251 例、早期分类器快照 181 例与重建后的历史基线 300 例不是同一口径：181 与 300 是**同一历史树（67fdb2be）**上的分类器前后结果，181→300 的增量来自漏判修正（正则切块截断用例体、缺 `.toContain`、`stripComments(readSrc(...))` 包装器与 `[read(...), ...].join()` 数组聚合读取未登记）；251 是更早审计的独立口径，不与二者直接比较。当前树 231 例则是 Wave 1–3 改写/删除文本守卫后的剩余（部分文件如 tankViewer.distance/cameraPreset 已是混合行为测试）。三组数字只在各自口径内使用。

## 探针 Baseline（seed=827，按来源提交区分）

| 矩阵 | 来源 | 证据边界 |
|---|---|---|
| scene | 快照提交 `9831be9cdb01da2dfa4e1d800e7d23a0230ffc71` | 保留该提交的原始矩阵；不代表后续结果卡尺寸修复的同树测量。 |
| css | 快照提交 `38703d3db7d7dc447db8edd884ab73931b9717d1` | 保留旧基线，未在当前 head 重跑。 |
| vue | 运行提交 `133e7ef8d38d3000c00c92f4fe63de12ecf60cfe` | 本轮完整重跑 20 个源及实际读取方测试；覆盖更新后的 AgentArmorView 源与断言。 |

Vue 矩阵由 `source-text-probes.mjs` 写出 `sourceCommit`、inventory SHA-256，以及逐源/读取方文件的 SHA-256（按运行时文件原始字节，包括换行）；变异 index 对应这些字节解码后的源码字符串。重跑验证 20 个源的未变异基线通过，114 个 NUM_OFF 位置均指向数字，invalid/inconclusive 均为 0。脚本的 provenance 输出已随本 PR 提交；抽样复跑首个源（AppSidebar）与已提交矩阵逐字段一致（仅耗时 `ms` 与键序不同）。

快照提交表示该提交保存的原始证据，不倒推其运行时工作区 SHA。读取方路径集合不变不能证明源码/断言内容不变，也不能据此沿用旧测量作为当前结果。

| 簇 | 探测源 | 跳过（baselineRed） | 语义捕获（有效变异） | invalid | inconclusive | 等价重命名误报 |
|---|---|---|---|---|---|---|
| scene | 42 | 0 | **11/213（5.2%）** | 34 | 0 | **14/126（11.1%）** |
| css | 4 | 0 | 1/24（4.2%） | 0 | 0 | 0/0（.css 跳过重命名探针） |
| vue | 20 | 0 | **0/114（0.0%）** | 0 | 0 | 0/0（模板引用不在同一 AST，跳过） |

逐源矩阵：`scripts/testing/probe-matrix-{scene,css,vue}.json`。要点：

- 本表是 **Wave 1–3 改写后的剩余源码文本断言** 的效力，不是新行为测试的效力；scene 探测源 42、文本用例 231（含 `.toContain`、包装器读取变量与数组聚合读取），与旧 24.6% 不可直接对比。
- **组件源（.vue）仍零捕获（0/114）**：模板/样式内的字面量语义没有读取方文本守卫（新增的 `.toContain` 读取方均未被语义变异杀死）。
- scene 被杀最多的源：`heSplash.ts` 3/5、`viewer/viewerMath.ts` 3/6、`viewer/trajectoryCard.ts` 2/5；`groundPass.js` / `playback/renderer.ts` / `viewer/armorShaders.ts` 各 1；其余源本轮 0 捕获（`materialDispose.ts` 6 个语义候选全部 parse-invalid，记 0/0——**无有效证据，不解释为受保护**）。接线类语义（调用存在性）多数存活。
- 等价重命名误报 14/126（11.1%）：`playback/cameraRuntime.ts` 2/3，`groundPass.js` / `materialDispose.ts` / `penetration.js` / `playback/labelsRuntime.ts` / `playback/mapAssets.ts` / `playback/mapWorld.ts` / `playback/renderer.ts` / `playback/vehicleRuntime.ts` / `sceneryAssembly.ts` / `tankViewer.js` / `viewer/judgment.ts` / `viewer/trajectoryCard.ts` 各 1/3——说明这些读取方测试仍依赖局部标识符的**名字**（例如源码正则里出现变量名），不是行为断言；`AgentArmorView.dom-contract.test.js` 的 `kernel` 是多个 scene 源的聚合文本，其文本守卫同时关联轨迹/结果卡等源，是新增误报的主要来源（聚合读取的过近似见 Known Risks）。含 shorthand / 无别名 export 的候选已整条跳过，不进入分母。
- **invalid 34 个变异**（parse 校验失败，未计入捕获率）：`materialDispose.ts` 6、`sceneryAssembly.ts` 4、`playback/mapWorld.ts` 3，`playback/battleRuntime.ts` / `sceneryInstancing.ts` / `viewer/equipmentState.ts` 各 2，其余 15 个源各 1（`groundGeometryData` / `heSplash` / `armorHighlight` / `labelsRuntime` / `mapAssets` / `pickReport` / `renderer` / `vehicleRuntime` / `viewer/aimInput` / `viewer/armorShaders` / `viewer/dataLoader` / `viewer/diagnosticProbe` / `viewer/resultCardPosition` / `viewer/shotReplay` / `viewer/trajectoryCard`）。全部是 FLIP_CMP 命中 TS 泛型/类型实参（`<T>` 被当作比较符），解析校验正确拒收；这些位点不进入分母，也不记为“存活”。
- 各组快照内的读取方基线均记录为全绿（baselineRed=0、inconclusive=0）；这些记录属于上表各自来源，不是当前 head 的 66 源同树运行。

## 评审跟进（2026-11-16）

- **等价重命名改为 TypeScript symbol 绑定重命名**：只改声明与同 symbol 引用，属性名 / 对外导出名 / import 关键字 / 字符串不动。shorthand（`{ name }`）与无别名 `export { name }` 的 checker symbol 不是变量绑定，必须在 symbol 相等判断**之前**用 `getShorthandAssignmentValueSymbol` / `getExportSpecifierLocalTargetSymbol` 解析，命中即保守跳过整条绑定；`export { local as publicName }` 只改 local、保留对外名。内置 `from` 负面控制（整词替换会产出 `import * as THREE from__r 'three'` 且 parse 失败）+ shorthand / 无别名 export / 有别名 export 三个独立反例，见矩阵 `selfCheck.negativeControl` 与 `selfCheck.bindingSafety`。
- **变异有效性分类**：变异先过 TS/SFC 解析校验；不可解析记 invalid，vitest 非零退出但无断言失败（转换/收集错误、超时）记 invalid/inconclusive；只有真实断言失败计 killed。本轮 scene invalid=34、inconclusive=0。
- **分类器**：用例切块跳过注释 / 字符串 / 正则字面量；`setSpeed 只接受档位表内的值`（正则里含 `\{`）重新分类为 `textAssertion=true`（`usesVars=[src]`）；新增 `.toContain` / `.toContainEqual`，识别 `stripComments(readSrc(...))` 这类包装器读取变量（`lblSrc` / `vehSrc` 等），并识别 `[read('a'), read('b')].join(...)` 数组聚合读取——数组里每个目标都登记到接收变量（`kernel`），否则整个文件的源码守卫会漏采（`AgentArmorView.dom-contract.test.js` 29→57 例）。历史树重建 181→300，当前树 231；`light-theme-source-regression` 2→5，`groundPass.test` 历史树上 5→13。未闭合边界会进 `parseAnomalies`（当前 0）；Windows CRLF 检出归一为 LF。
- **台账统计**：对齐基线改为用**修正后的分类器**在历史提交 67fdb2be 的树上重建的快照 `source-text-inventory-wave0.json`（300 个文本用例，保留历史行号）；映射使用完整 baseline cases（含改写后的行为测试），floor 距离超出容差即未映射，不再先过滤 `textAssertion` 再向前借 case。review 指定三例已加断言：`1128→sceneryMaterials:1127`、`1306→sceneryMaterials:1305`、`1375→sceneryMaterials:1373`。当前台账：R=136 / K=160 / D=79（处置覆盖），唯一 case=373，跨处置冲突=2，未映射单行=0，映射到行为 case 128 行（单列人工确认），scope 缺口 17 / 300。详见重新生成的 `2026-11-11-ledger-stats.md`。
- **Wave 2 被删守卫接替**：新增真实 extras 解析链路（`resolveSceneryExtras` → `makeTexResolvers` → 装配，含漏登记负向对照）、GLB 根四元数三轴断言、prewarm 等待未完成 GLB Promise、roster reset 后旧行不被 stale 投影写入。

## Wave 1 Pilot 结果（seek 游标语义）

- 新增 `scene/playback/battleRuntime.seek.test.ts`（运行生产代码：真实 createBattleRuntime + 真实 transientFeedback3d）：seek 编排后不补播历史（壁钟反馈清空）、seek 后新事件仍触发且恰好一次（伤害 hpLoss=30 / 击毁 bursts=1）。
- `seekPointer.test.js`：删除已接替的源码文本守卫（transient/battle 内部实现断言），保留一条带 F3 标注的 façade glue Integration Contract 守卫；`buildBoundary 空边界`改为 createBoundaryBand 行为测试。
- **故障注入验证**：移除 `battleRuntime.clearEffects()` 中的 `transients.clear()` → 新测试立即变红（`hasActive()` 预期 false 实际 true），还原后复绿。证明新测试对 PR #411 P0 故障模式有真实捕获能力。
- 台账 validation_status：`seekPointer:59/66/79` 置 DONE（见 ledger-stats 重新生成）。

## Wave 2 sceneryMaterials 拆解结果

- `sceneryMaterials.test.js` 删除 23 个源码文本用例（含 1 个 describe 块），其余按 F3 窄化为带标注的 Integration Contract / K-shader 公式守卫；接替者为 10 个新行为测试文件（`sceneryMaterials.materials.test.ts`、`mapWorld.behavior.test.ts`、`groundPass.behavior.test.ts`、`playback/{battleRuntime.fx,hudFeed.behavior,labelsRuntime.gating,markers.toneMapped,sessionLifecycle.prewarm,util.behavior,vehicleRuntime.pose}.test.ts`），均直接 import 生产模块、不读源码；本批无生产代码改动。
- **故障注入验证（5 项，临时改生产源 → 跑接替测试 → 还原）**：

  | # | 注入 | 接替测试 | 结果 |
  |---|---|---|---|
  | 1 | `sessionLifecycle.startPlayback` 删 `deps.prewarmShaders()` | sessionLifecycle.prewarm | 变红 |
  | 2 | `mapWorld` 会话拆除不 dispose IBL 环境贴图 | mapWorld.behavior | 变红 |
  | 3 | `hudFeed.updateScore` team 1 阵亡不计分 | hudFeed.behavior | 首轮**存活**（fixture 只有 team 2 阵亡）→ 补 team 1 阵亡 fixture 后变红 |
  | 4 | `applyGlbToggle(false)` 不释放悬挂克隆几何 | vehicleRuntime.pose | 变红 |
  | 5 | 悬挂部件恒不挂载（`collectSuspensionParts` → null） | vehicleRuntime.pose | 变红 |

- 台账 `sceneryMaterials.test` 56 行回填 DONE / PARTIAL（PARTIAL = 宿主闭包无注入点，窄化保留接线子句）。

## 台账

逐例处置（改写 / 保留 / 删除 + 接替者）见 `2026-11-11-disposition-ledger.md`（人工映射全文）；统计与 D 项门禁见 `2026-11-11-ledger-stats.md`（由 `scripts/testing/ledger-stats.mjs` 自动生成，稳定 ID）。

## Known Risks / 诚实降级

- 分类器仍为结构化扫描而非完整 AST：fixture 读取（如 `texture-bake.test.js` 读 bake-report.json）会进入清单，由台账人工剔除；`it.each` 按块计 1 例。用例切块已跳过注释/字符串/正则，但模板字符串里的 `${}` 仍按字符串整体处理。
- 数组聚合读取（如 `kernel = [read(a), read(b)].join()`）按「用例引用接收变量 → 关联数组内所有源」归类，属于**过近似**：单个断言无法区分它实际针对哪个源，探针可能把只改写其他源文本的变异记为 killed（或 reverse：断言匹配到别的源而存活）。矩阵已按此口径重跑；此类来源的逐源捕获率只能当上限/排序用，不能当单源精确效力。
- 小样本探针（6+3）对单源的检测率方差大，单源数字只用于排序优先级；簇级汇总才可与旧基线对比。探针只跑「读取生产源码文本」的读取方测试，**不评估新行为测试**；捕获率是剩余文本守卫的下限估计。
- 语义探针只含两类算子（比较符翻转、数值偏移），少于旧审计的 40 个手工语义改动；解析不可表示的变异记 invalid，不进入分母。
- 等价重命名只在单文件内按 TS symbol 重命名；`.vue` 跳过（模板引用不在同一 AST），跨文件导出名不改。shorthand / 无别名 export / 新名冲突的绑定整条 fail-closed 跳过，**不进入 rename 分母**；有别名 export 只改 local、保留对外名（见 `selfCheck.bindingSafety`）。
- Windows 上通过 `shell:true` 调用 vitest；超时/转换错误与断言失败已分开记录（invalid/inconclusive），不再把非零退出一律计 killed。
- baselineRed 的源仍会被跳过（本轮 0）；其守卫效力无法用本工具评估，台账需单独标注。

## 受控场景探针试跑

在独立检出 `50103803f87005358c7e0c5a3b611cb434182cb6` 上，运行 `probe-manifest.json` 的四个固定样本。Before 只运行旧文本测试，After 只运行现有 renderer 行为测试。每侧都验证基线与源码恢复后的状态。

| 样本 | Before | After |
|---|---|---|
| 空遮挡也绘制世界深度 | 捕获 | 捕获 |
| RT 第 89 帧收缩 | 捕获 | 捕获 |
| RT 第 91 帧收缩 | 捕获 | 捕获 |
| 遮挡计数局部绑定等价重命名 | 误报 | 通过 |

该试跑覆盖 Scene 的两条行为。语义捕获为 3/3 → 3/3，等价改名误报为 1/1 → 0/1。CSS、Vue 与 Issue 全范围改善验收待完整审计。

## HEIGHT_BLEND 像素证据

以 `50103803f` 的生产 `makeGroundMaterial` 与新增合成纹理夹具运行 `pnpm run test:shader-check`。Windows Headless Chrome 158、WebGL 2、ANGLE SwiftShader 下，普通与 scaled/logdepth 分支的两组中心像素均为 `[26,51,77,255]` 和 `[77,26,102,255]`，与独立算得的字节值一致，读回允许 1 个量化单位。

| 单独注入的故障 | 第一组样本 RGBA | 浏览器 gate |
|---|---|---|
| `uHbSoft` 改为 float | [64,64,64,255] | 失败 |
| 交换 softness 的前两项 | [51,26,77,255] | 失败 |
| 归一化分母漏最后一层 | [43,85,128,255] | 失败 |
| 关闭 HEIGHT_BLEND | [0,0,0,255] | 失败 |
| 固定取第一层 | [255,0,0,255] | 失败 |

恢复源码后两个分支与两组样本再次通过。所有权守卫仍校验布景模块没有接管该 uniform。该记录属于定向故障证据。

## 装甲渲染与宿主接线证据

冻结 Scene 样本在 `50103803f` 运行旧 oracle，在 `e11019e43` 运行接替者，后者已移除对应空遮挡与 RT 收缩文本用例。固定样本的结果为语义捕获 **6/7 → 7/7**，等价改名误报 **1/1 → 0/1**，无已捕获的语义故障丢失。新增捕获是面积条件中断仍沿用旧 streak。Before 矩阵 SHA-256 为 `6936512b84924744cd9a1bfbdc07a9e0d0d1dd75d03e16fd17b18a6b5749d202`，After 为 `631828648f9f0b02b664d99c1fc31d833d07d1f5597e4df524b0a3bac2f09f7a`。

- `armorHighlight.lifecycle.test.ts` 和 `battleMarkerRuntime.wiring.test.ts` 运行实际目标与遮挡根选取、门控与主 pass 顺序。逐一破坏偏好、录像者模式、开镜、混合门控、记录瞄准点、地形遮挡根与宿主调用均失败。
- `recorderCameraRuntime.scheduling.test.ts` 和 `sceneState.renderSettings.test.ts` 捕获开镜不预热、关闭开镜或退出录像者不释放、公开设置关闭不释放。移除作用域变化的反射刷新调用也会失败，保留图层转换验证。
- `tankScene.context.test.ts` 捕获缺失 context lost 监听、清理遗漏及目标代际未失效；`browser-armor-mobile.mjs armor-context-lost-init` 在 Chrome 实跑通过。
- `occlusionTracer.behavior.test.ts` 在飞行结束时间点检查释放，捕获将 `>=` 改为 `>`。`sessionLifecycle.prewarm.test.ts` 捕获等待挂载期间代际切换后仍继续构建。
- 距离与相机预设测试直接走生产 binder。破坏相机方向或丢弃用户取景会失败。名册旧冲突来自历史 D 范围边界把两个 R case 纳入，现按旧 ID 排除，`hudFeed.roster.test.ts` 捕获缺失死亡判据与未清旧会话行。
### 其余生命周期故障复核

`battleRuntime.seek.test.ts` 由真实 `installTransport().seekTo` 驱动。断开射击游标重定或 transient rewind 分别使行为测试失败，恢复后不补播历史且新射击和反馈只发生一次，替代原 seek 源码接线断言。

`mapWorld.lifecycle.test.ts` 捕获地图销毁遗漏，`MapPreview3DPane.wiring.test.js` 捕获缺少地图会话加载，`vehicleRuntime.failure.test.ts` 捕获半装载模型诊断丢失，`heatmap.lifecycle.test.ts` 捕获已释放主热图引用未清空。逐个恢复源码后相关测试通过。

## 剩余 R 项行为接替（2026-12-08，main `cfd3f76bf`）

历史回填的 5 个 R 用例已从源码文本守卫替换为运行生产代码的接替者，并完成故障注入抽查。分类器在新树上的快照为 **671 扫描测试文件 / 80 读取生产源码 / 217 文本断言用例（parseAnomalies=0）**；`source-text-inventory.json` 已按该树重新生成（原 2026-11-18 快照为 524/78/234）。

| 历史 case | 子句 | 接替者 | 故障注入 → 结果 |
|---|---|---|---|
| `BattlePlayback.coordinate:17` | marker/collision/transient 锚点走 2.5D 浮雕投影 | `composables/usePlaybackProjectionWiring.test.ts`（投影/选择）+ `components/BattlePlayback.integration.hud.test.js`（真实宿主浮字） | 宿主浮字锚点：浮雕 `top=225.59` vs 平面 `367.57`；把宿主改回平面映射注入 → 变红；选择以回退 ID `8` 调用仍选 `7`，命中框外回退 `8`；旁路 relief → 3 条用例变红（0.625 vs 0.198） |
| `BattlePlayback.coordinate:29` | 标注输入逆投影 + 文字正向放置 | 同上（运行 `semanticPoint` / `textInputStyle`） | 关闭 `reliefUnproject` 分支 → 语义点回退平面映射，断言变红 |
| `BattlePlayback.integration:1182` | marker 真实位置 + renderBox 尺寸 | 同上（`markerStyle` 的 left/top/width/height） | 宽度/高度改用 `collisionFootprint` → 宽度断言变红（5.09px vs 10px） |
| `PlaybackVehicleLabel:160` | HP/reload 同宽 token | `browser-playback-layout.mjs` 的 `3d-damage-overlay`（真实组件 computed style） | 初始两轨同为 64px；token 扰动到 96px 后两轨同步；reload 写死 72px → 场景失败（64px vs 72px） |
| `PlayerDetailDrawer:448` | 桌面顶栏偏移 + 手机 sheet 层级 | `browser-drawer-tables.mjs`（真实宿主 computed style） | 桌面 `top` 改为 56px → 失败（期望 `--header-h` + `--space-2`）；手机 backdrop `z-index` 改为 5 → 失败（期望 `--z-sheet` = 400） |

`PlaybackTimeline:47` 已有两个真实宿主与三类故障证据，和另外五条固定探针映射一同完成了下节的 Before/After 审计。上表五项另有各自的故障注入记录。

## 固定清单完整 After 对照（2026-12-09）

`ci-gate.yml` 手动审计对照 `50103803f87005358c7e0c5a3b611cb434182cb6` 与 `4c91c707fae52105f7c6af655c2dbdb4a9168321`。按该候选提交中的固定清单和台账映射逐条核对日志，19 个样本均取得有效的 Before/After 结果，排除 0 项。[Actions Frontend job](https://github.com/A158Coke/WotbTools/actions/runs/48116253283/job/147654815796)

| 域 | 类型 | 声明/有效 | Before 捕获 | After 捕获 | 丢失保护 |
|---|---|---|---|---|---|
| scene | semantic | 12/12 | 7 | **12** | 0 |
| scene | rename | 1/1 | 1（误报） | **0** | — |
| css | semantic | 3/3 | 2 | **3** | 0 |
| css | rename | 0/0 | — | — | — |
| vue | semantic | 3/3 | 3 | **3** | 0 |
| vue | rename | 0/0 | — | — | — |

逐例：12 个 `killed→killed`、6 个 `survived→killed`（scene 5、css 1）、1 个 rename `killed→survived`（误报消除）；无语义保护丢失。以下是从 Frontend job 日志逐项核对的结果。复测报告记录本次运行的人工核验，台账校验器仅验证映射结构。

| 历史 case ID | 探针 ID | Before | After |
|---|---|---|---|
| `playbackScene.occlusion:228` | `armor-empty-depth-pass` | killed | killed |
| `playbackScene.occlusion:228` | `armor-occluder-count-rename` | killed | survived |
| `playbackScene.occlusion:236` | `armor-rt-shrink-at-89` | killed | killed |
| `playbackScene.occlusion:236` | `armor-rt-shrink-at-91` | killed | killed |
| `playbackScene.occlusion:228` | `armor-occluders-not-counted` | killed | killed |
| `playbackScene.occlusion:236` | `armor-rt-exact-quarter-excluded` | killed | killed |
| `playbackScene.occlusion:236` | `armor-rt-over-quarter-admitted` | killed | killed |
| `playbackScene.occlusion:236` | `armor-rt-shrink-not-reset` | survived | killed |
| `glass-accessibility:23` | `glass-tier-two-hardcoded` | killed | killed |
| `glass-accessibility:23` | `glass-contrast-tier-three-uses-tier-two` | survived | killed |
| `glass-accessibility:36` | `glass-contrast-border-uses-surface` | killed | killed |
| `sceneryMaterials:771` | `ground-softness-scalar` | killed | killed |
| `sceneryMaterials:771` | `ground-softness-swapped` | survived | killed |
| `sceneryMaterials:771` | `ground-normalization-misses-layer` | survived | killed |
| `sceneryMaterials:771` | `ground-height-blend-disabled` | survived | killed |
| `sceneryMaterials:771` | `ground-only-first-layer` | survived | killed |
| `PlaybackTimeline:47` | `timeline-ua-margin` | killed | killed |
| `PlaybackTimeline:47` | `timeline-narrow-range` | killed | killed |
| `PlaybackTimeline:47` | `timeline-loses-touch-scrubbing` | killed | killed |

## 历史台账缺口回填

历史基线的 17 个未映射 case 已按固定 case ID 回填。9 项归入所有权或运行时数据契约，包括地图帧、WASM 版本、Android 来源配置与依赖边界。8 项归入行为处置，覆盖 2.5D 投影、回放标记、时间轴、车辆标签及详情侧栏。已存在真实挂载的两个标记用例继续验证其 DOM。时间轴已有两种真实宿主接替。另五项的接替与故障证据见上文。

两处名册冲突由历史 D 区间边界误包 R case 造成。对齐范围已收窄，名册死亡判据与 teardown 清旧行的测试分别经故障验证。此处的缺口和冲突为历史映射统计，不代表全量迁移已验收。
