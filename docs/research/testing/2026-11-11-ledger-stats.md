# Issue #827 台账统计与 D 项门禁（F1/F2 交付，2026-11-11）

统计单位统一为 **test case**（u=case 的台账行）；clause 行附着到所属 case，不单独计数。稳定 ID = `<文件slug>:<case起始行>`。**对齐基线固定为 `scripts/testing/source-text-inventory-wave0.json`（历史提交 67fdb2be 的树，用修正后的分类器重新生成，300 个文本用例）**——保留历史行号，但不冻结旧分类器的漏判。映射使用**完整 baseline cases**（含改写后的行为测试），不再先过滤 `textAssertion` 再向前借 case；floor 距离超出容差即记未映射。当前树 inventory 只服务探针，不与历史台账混用。`validation_status` 初始 PENDING：删除批次实际执行 + 接替测试本地/CI 绿 + 故障注入抽查通过后才置 DONE。

## 统计（case 单位）

区间台账行按区间内实际映射到的 case 数计（去重），单行按 1 计；同一 case 在同类处置的多行里只计一次。未映射 / 超容差的单行单独计数，**不混入 R/K/D**；同一 case 被不同处置引用时列入「跨处置冲突」。

| 文件 | baseline cases（all/text） | R | K | D | PK | clause 行 | 未对齐行 | 未映射单行 | 唯一 case | 跨处置冲突 |
|---|---|---|---|---|---|---|---|---|---|---|
| frontend/src/scene/sceneryMaterials.test.js | 74/73 | 48 | 8 | 5 | 0 | 13 | 0 | 0 | 61 | 0 |
| frontend/src/scene/groundPass.test.js | 28/13 | 2 | 8 | 7 | 0 | 1 | 0 | 0 | 17 | 0 |
| frontend/src/scene/playbackScene.occlusion.test.js | 27/21 | 17 | 0 | 7 | 0 | 3 | 0 | 0 | 24 | 0 |
| frontend/src/scene/playbackScene.staticFreeze.test.js | 8/8 | 7 | 1 | 0 | 0 | 0 | 0 | 0 | 8 | 0 |
| frontend/src/scene/labelOcclusion.test.js | 7/7 | 5 | 0 | 1 | 0 | 1 | 0 | 0 | 6 | 0 |
| frontend/src/scene/pickDebug.test.js | 21/7 | 6 | 0 | 1 | 0 | 0 | 0 | 0 | 7 | 0 |
| frontend/src/scene/seekPointer.test.js | 10/6 | 4 | 0 | 1 | 0 | 2 | 0 | 0 | 5 | 0 |
| frontend/src/scene/supremacyPoints.test.js | 10/4 | 4 | 1 | 1 | 0 | 0 | 0 | 0 | 6 | 0 |
| frontend/src/scene/rosterState.test.js | 23/2 | 2 | 0 | 20 | 0 | 0 | 0 | 0 | 22 | 0 |
| frontend/src/scene/treadMarks.test.js | 42/8 | 7 | 0 | 27 | 0 | 1 | 0 | 0 | 34 | 0 |
| frontend/src/scene/tankViewer.distance.test.js | 1/0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| frontend/src/scene/tankViewer.cameraPreset.test.js | 3/0 | 0 | 3 | 0 | 0 | 0 | 0 | 0 | 3 | 0 |
| frontend/src/scene/tankViewer.collisionBoxFailsafe.test.js | 5/5 | 4 | 0 | 0 | 0 | 0 | 0 | 0 | 4 | 0 |
| frontend/src/scene/armorCollisionPack.test.js | 54/1 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | 0 |
| frontend/src/scene/heHeatmapProjection.test.js | 11/3 | 7 | 0 | 1 | 0 | 3 | 0 | 0 | 8 | 0 |
| frontend/src/scene/heSplash.test.js | 14/1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| frontend/src/scene/viewer/collisionView.test.js | 6/1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| frontend/src/components/MapPreview3DPane.wiring.test.js | 8/8 | 8 | 0 | 0 | 0 | 0 | 0 | 0 | 8 | 0 |
| frontend/src/components/BattlePlaybackHud.test.js | 14/3 | 0 | 2 | 0 | 0 | 1 | 0 | 0 | 2 | 0 |
| frontend/src/components/PlaybackRoster.test.js | 16/3 | 0 | 2 | 0 | 0 | 1 | 0 | 0 | 2 | 0 |
| frontend/src/components/TankConfigPanel.layout.test.js | 4/4 | 0 | 4 | 0 | 0 | 0 | 0 | 0 | 4 | 0 |
| frontend/src/styles/agent-theme-css.test.js | 7/4 | 4 | 2 | 1 | 0 | 0 | 0 | 0 | 7 | 0 |
| frontend/src/styles/light-theme-source-regression.test.js | 6/6 | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 6 | 0 |
| frontend/src/styles/glass-accessibility.test.js | 6/1 | 2 | 0 | 4 | 0 | 0 | 0 | 0 | 6 | 0 |
| frontend/src/styles/corner-shape.test.js | 2/1 | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | 0 |
| frontend/src/styles/hof-admin-tabs-css.test.js | 2/2 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | 0 |
| frontend/src/styles/replay3d-hud-layout.test.js | 2/0 | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | 0 |
| frontend/src/styles/tokens/color-contrast.test.ts | 4/2 | 0 | 3 | 1 | 0 | 0 | 0 | 0 | 4 | 0 |
| frontend/src/api/replay-capabilities.test.ts | 3/3 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| frontend/src/app/navigation-context.test.ts | 1/1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| frontend/src/app/navigationPressedFeedback.test.js | 5/5 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| frontend/src/components/AgentArmorView.dom-contract.test.js | 64/57 | 0 | 63 | 0 | 0 | 0 | 0 | 0 | 63 | 0 |
| frontend/src/components/AgentTankopedia.baseline.test.js | 1/1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| frontend/src/components/AppSheet.test.ts | 7/1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| frontend/src/components/PlayerRatingRadar.test.js | 13/1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| frontend/src/components/ProfilePage.test.js | 52/1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| frontend/src/components/Replay3DPane.test.js | 85/1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| frontend/src/components/ReplayWorkspace.test.js | 61/2 | 0 | 2 | 0 | 0 | 0 | 0 | 0 | 2 | 0 |
| frontend/src/components/TankResearchPanel.layout.test.js | 2/2 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| frontend/src/data-version-wiring.test.js | 4/4 | 0 | 2 | 0 | 0 | 0 | 0 | 0 | 2 | 0 |
| frontend/src/index-firstpaint.test.js | 5/1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| frontend/src/shared/tabular/csv/encode.test.ts | 7/1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| frontend/src/vehicle-models/extractor.test.js | 92/7 | 0 | 41 | 0 | 0 | 0 | 0 | 0 | 41 | 0 |
| frontend/src/vehicle-models/texture-bake.test.js | 23/1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| frontend/src/api/agent-wasm-loader.test.ts | 14/1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| frontend/src/components/BattlePlayback.coordinate.test.js | 3/3 | 2 | 1 | 0 | 0 | 0 | 0 | 0 | 3 | 0 |
| frontend/src/components/BattlePlayback.integration.test.js | 106/3 | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 3 | 0 |
| frontend/src/components/PlaybackTimeline.test.js | 4/1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| frontend/src/components/PlaybackVehicleLabel.test.js | 23/1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| frontend/src/components/PlayerDetailDrawer.test.js | 53/2 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | 0 |
| frontend/src/data/map2dOverlay.test.js | 26/1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| frontend/src/platform/geckoBridgeOriginGate.test.js | 5/2 | 0 | 2 | 0 | 0 | 0 | 0 | 0 | 2 | 0 |
| frontend/src/replay-local/agent-wasm-smoke.test.ts | 10/1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| frontend/src/shared/ui-dependency-ownership.test.ts | 2/1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| frontend/src/vite-proxy.test.js | 10/1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| **合计（已映射 55 文件）** | — | **144** | **169** | **77** | **0** | **28** | **0** | **0** | **390** | **0** |

> R/K/D/PK 是**处置覆盖计数**（同一 case 跨处置会重复计入，不能相加当唯一 case 数）。全表唯一 case（按 `testFile:caseId` 并集）= **390**；跨处置冲突 **0** 例；未映射单行 **0** 行（未计入 R/K/D）。映射到非文本（行为）case 的台账行 **128** 行，见下节人工确认。

## 台账未覆盖的 text 断言文件（scope 缺口，Wave 2/3 前需补映射）

（无）

scope 缺口合计 0 例 / baseline inventory 全量 300 例。

## D 项安全门禁（F2）

### #1235 逐项复核（以主干 43d83a1f2 和本次补测为准）

按 67fdb2be 的原始子句复核，历史 D 仅代表候选。删除前须指明同一行为的接替者，实际运行并抽查独有失败模式。**KEEP** 留下行为测试或独有守卫，不授权删除。**DONE** 仅指旧源码子句已删且接替验证通过。没有核验记录的条目标为 **BLOCKED**，不得删除。下方固定探针状态独立。

路径相对 `frontend/`，行号指本次复核位置。同名行为用例均已逐一比对原例并运行，未找到待删的源码子句。遮挡格用例已从门面转到 `playback/pure.js`。

- Vitest 定向运行 18 个文件，224 项通过。60 条同名记录按文件、标题与执行结果逐条匹配。关键项临时注入表中故障，确认对应断言失败后还原并重跑。
- Chrome 运行 `pnpm run test:browser-home` 和 `pnpm run test:browser-battle-data`，分别通过 4 和 11 个场景。前缀声明由 happy-dom 的 CSSOM 解析，仅证明声明存在和取值。
- `pnpm run lint:css` 检查样式。用 Stylelint 的 `codeFilename` 指向各实际文件，在样式内追加 `.bad { background: #123456; border: 1px solid rgb(1,2,3); }`，逐份确认命中 `color-no-hex` 和 `function-disallowed-list`。

| case ID | 优先级 | 当前路径 | 子句、接替者与验证依据 | validation_status |
|---|---|---|---|---|
| sceneryMaterials:1229 | MED | src/scene/playback/vehicleRuntime.pose.test.ts:512 | 重复源码已删。GLB 四元数与低模旋转均验 −yaw、pitch、−roll。低模改为 +roll 后旋转断言失败。 | DONE |
| sceneryMaterials:1244 | MED | src/scene/sceneryMaterials.lifecycle.test.js:35、src/scene/playback/occlusionTracer.behavior.test.ts:58 | 只删源码。保留短时长与退化输入一帧兜底，补运行时直射和折线回收。强加 0.22s 下限在 T=1.02 失败，改用首段结束在 T=1.374 失败。 | DONE |
| sceneryMaterials:1305 | MED | src/scene/sceneryMaterials.lifecycle.test.js:67 | 行为迁移。原例直接调用 disposeSceneGroup，验证纹理和材质释放、缓存重建。无源码半句可删。 | KEEP |
| sceneryMaterials:1349 | LOW | src/scene/playback/vehicleRuntime.pose.test.ts:398 | 源码已删。仅验 beltW 不足，零 UV 夹具补验挂载、停滚和告警车型。将 tankId 换成问号后告警断言失败。 | DONE |
| sceneryMaterials:1364 | MED | src/scene/playback/vehicleRuntime.pose.test.ts:487 | 源码已删。补验释放每个克隆时引用仍在、随后清空并摘除原 GLB。先清引用再释放会在 dispose 内失败。 | DONE |
| groundPass:34 | LOW | src/scene/groundPass.test.js:23 | 七个导出签名仍在。几何、材质、地形和海岸线调用不保证 groundShaderMaterial 仍对外导出，也未逐一验证默认参数。保留共享入口契约。 | KEEP |
| groundPass:79 | LOW | src/scene/groundPass.test.js:66、100–119 | 元数据、边界、有限 span 和拒绝解码告警仍在。缺字段、404 与偏心边界行为未单独验证非有限跨度及告警，保留数据契约。 | KEEP |
| groundPass:440 | LOW | src/scene/groundPass.test.js:401 | 原行为保留并通过。makeGroundMaterial 共享回退档不变：3D 运行时的真实 mapTexture 仍是合法回退（修复只落烘焙宿主） | KEEP |
| groundPass:463 | LOW | src/scene/groundPass.test.js:422 | 原行为保留并通过。measures build stages without changing geometry or the optional bake path | KEEP |
| groundPass:489 | LOW | src/scene/groundPass.test.js:448 | 原行为保留并通过。按真实边界计时且不改变高度场、元数据或请求顺序 | KEEP |
| groundPass:507 | LOW | src/scene/groundPass.test.js:466 | 原行为保留并通过。SHA 不匹配不解码，并区分已执行校验与跳过解码 | KEEP |
| groundPass:518 | LOW | src/scene/groundPass.test.js:477 | 原行为保留并通过。缺失或过期时跳过未执行阶段，回调异常不影响原结果 | KEEP |
| playbackScene.occlusion:7 | MED | src/scene/playbackScene.occlusion.test.js:8 | 原行为保留并通过。同一格内的短线段 → 单格；跨格 → 首尾格都在集合里 | KEEP |
| playbackScene.occlusion:14 | MED | src/scene/playbackScene.occlusion.test.js:16 | 原行为保留并通过。负坐标与轴向线段：只占一行/一列格（不撒满平面） | KEEP |
| playbackScene.occlusion:20 | MED | src/scene/playbackScene.occlusion.test.js:22 | 原行为保留并通过。采样步长 ≤ 半格：长线段不漏格（相邻格键在 x 或 y 上连续） | KEEP |
| playbackScene.occlusion:72 | MED | src/scene/playbackScene.occlusion.test.js:30 | 原行为保留并通过。格内小遮挡物 → 单格；跨格大建筑 → 矩形全枚举（含非对角线格） | KEEP |
| playbackScene.occlusion:79 | MED | src/scene/playbackScene.occlusion.test.js:38 | 原行为保留并通过。评审 P0 回归：大遮挡物跨多格时，非对角线覆盖格必须在表内（线段遍历登记会漏） | KEEP |
| playbackScene.occlusion:89 | MED | src/scene/playbackScene.occlusion.test.js:46 | 原行为保留并通过。负坐标单格；病态大包围球每轴钳 64 格 | KEEP |
| playbackScene.occlusion:147 | LOW | src/scene/playbackScene.occlusion.test.js:87 | 已迁到 sceneState.ts 的 boolPref 接线。通用偏好单测不能证明护甲高亮同时使用 pb_armor_highlight、armorhl 和默认 false。 | KEEP |
| labelOcclusion:62 | MED | src/scene/playback/labelOcclusion.behavior.test.ts:90、133、166 | 源码已删。updateLabels 推进检测、节流并发布遮挡与非遮挡锚点。强制发布 false 后地形遮挡的 setAnchor 断言失败。 | DONE |
| pickDebug:222 | LOW | src/scene/pickDebug.test.js:187、195 | 原 ID 测 nearestInstance 越界、空表和非数组返回 null。旧备注指向相邻的 terrain/render 共声明，仍保留。formatPickReport 不运行 buildPickReport。 | KEEP |
| seekPointer:11 | MED | src/scene/seekPointer.test.js:13 | 原行为保留并通过。seek 到 25s：跳过 10/20，指向 30s（不经补播历史 transient） | KEEP |
| supremacyPoints:16 | MED | src/scene/supremacyPoints.test.js:16 | 原行为保留并通过。按 friendly_team 拆分 friend / enemy，取 ≤t 的最后值 | KEEP |
| rosterState:22 | MED | src/scene/rosterState.test.js:23 | 原行为保留并通过。取 clock ≤ t 的最后一条；早于首条 → 满血；空序列 → 满血 | KEEP |
| rosterState:33 | MED | src/scene/rosterState.test.js:34 | 原行为保留并通过。按上限计算并夹在 0..100 | KEEP |
| rosterState:39 | MED | src/scene/rosterState.test.js:41 | 原行为保留并通过。没有可信上限 → null（不是 0：不得把"未知"上屏成"空血"） | KEEP |
| rosterState:46 | MED | src/scene/rosterState.test.js:48 | 原行为保留并通过。取整到整数百分比（4.2 折的 824/1950 读作 42%，不四舍五入到 43） | KEEP |
| rosterState:59 | MED | src/scene/rosterState.test.js:61 | 原行为保留并通过。每台车按 t 求 HP 与阵亡，未知阵营照常投影（≠ 不显示） | KEEP |
| rosterState:69 | MED | src/scene/rosterState.test.js:71 | 原行为保留并通过。seek 确定性：T=5 → T=120 → 回到 T=5，逐字段完全一致（无递减式状态） | KEEP |
| rosterState:77 | MED | src/scene/rosterState.test.js:79 | 原行为保留并通过。阵亡判定走权威 death_t，而不是 hp === 0 | KEEP |
| rosterState:88 | MED | src/scene/rosterState.test.js:89 | 原行为保留并通过。eid 缺失的条目跳过，不产生 undefined 行 | KEEP |
| rosterState:96 | MED | src/scene/rosterState.test.js:96 | 原行为保留并通过。Team 1 → team1、Team 2 → team2、其它（含 0/null）→ unknown（unknown ≠ enemy） | KEEP |
| rosterState:108 | MED | src/scene/rosterState.test.js:108 | 原行为保留并通过。作者车昵称带 ★ 前缀；缺昵称/车型名有兜底 | KEEP |
| rosterState:118 | MED | src/scene/rosterState.test.js:118 | 原行为保留并通过。分组键与 store 的 roster 形状一致 | KEEP |
| rosterState:150 | MED | src/scene/rosterState.test.js:124 | 原行为保留并通过。相位序列不变 → 不通知；相位跳变 / 阵亡清空 → 必须通知 | KEEP |
| rosterState:184 | MED | src/scene/rosterState.test.js:150 | 原行为保留并通过。exact：有权威 current + max → 只写 `current / max`，不重复百分比 | KEEP |
| rosterState:192 | MED | src/scene/rosterState.test.js:159 | 原行为保留并通过。exact 满血也只是数值，不写 100% | KEEP |
| rosterState:198 | MED | src/scene/rosterState.test.js:165 | 原行为保留并通过。relative：只有相对证据时显示 pct%，绝不造 current/max | KEEP |
| rosterState:211 | MED | src/scene/rosterState.test.js:178 | 原行为保留并通过。relative 即使带 knowledge 也不升级成 exact（不伪造数值） | KEEP |
| rosterState:217 | MED | src/scene/rosterState.test.js:184 | 原行为保留并通过。unknown：— 且 fill 为 0（unknown ≠ 0%，不画满绿） | KEEP |
| rosterState:227 | MED | src/scene/rosterState.test.js:194 | 原行为保留并通过。destroyed：有量程写 `0 / max`，无量程退回 `0%`，fill 归零 | KEEP |
| rosterState:239 | MED | src/scene/rosterState.test.js:206 | 原行为保留并通过。destroyed 优先于 relative：阵亡不被读成「相对满血」 | KEEP |
| rosterState:245 | MED | src/scene/rosterState.test.js:212 | 原行为保留并通过。fill 永远夹在 0..1，超量/负数输入不会画出条外 | KEEP |
| treadMarks:42 | LOW | src/scene/treadMarks.test.js:22 | 原行为保留并通过。激活门 = 客户端 0x3632a54（0.3 m 净位移才开始拉伸活戳） | KEEP |
| treadMarks:79 | LOW | src/scene/treadMarks.test.js:34 | 原行为保留并通过。authored json 逐字段透出，texture 归一化为带前导斜杠的资产路径 | KEEP |
| treadMarks:85 | LOW | src/scene/treadMarks.test.js:39 | 原行为保留并通过。无数据 → 客户端通用贴图 + 产品回落；宽度透出 null（未 authored，调用方模型实测） | KEEP |
| treadMarks:90 | LOW | src/scene/treadMarks.test.js:44 | 原行为保留并通过。坏数值逐字段回落（不整条拒绝）；manual_width 非法按未 authored（null）透出 | KEEP |
| treadMarks:99 | LOW | src/scene/treadMarks.test.js:51 | 原行为保留并通过。国别回落车（manual_width null / fallback:true）：width 保持 null 透出，供模型实测 | KEEP |
| treadMarks:109 | LOW | src/scene/treadMarks.test.js:61 | 原行为保留并通过。stem 解析：取文件名去 .webp；异常输入返回空串/1 | KEEP |
| treadMarks:114 | LOW | src/scene/treadMarks.test.js:66 | 原行为保留并通过。scale 取 per-stem 值；缺失/异常一律 1（fail-open 到原贴图） | KEEP |
| treadMarks:127 | LOW | src/scene/treadMarks.test.js:79 | 原行为保留并通过。直线 10 m / space 1.0 → 10 戳，锚点落在采样点、相邻戳共享接缝边 | KEEP |
| treadMarks:143 | LOW | src/scene/treadMarks.test.js:93 | 原行为保留并通过。前沿跟随：未满 space 不出戳，活戳末端始终拉伸到当前采样点 | KEEP |
| treadMarks:158 | LOW | src/scene/treadMarks.test.js:108 | 原行为保留并通过。落锚 = 当前位置（不做精确倍数插值）：戳长 ∈ [space, space+步长] | KEEP |
| treadMarks:170 | LOW | src/scene/treadMarks.test.js:119 | 原行为保留并通过。采样粒度：小步与单步在 1 m 采样上同形（锚点只落在采样点） | KEEP |
| treadMarks:178 | LOW | src/scene/treadMarks.test.js:127 | 原行为保留并通过。无整数边界 ⇒ 无重复戳（旧 floor+静差防抖机制随之退休） | KEEP |
| treadMarks:193 | LOW | src/scene/treadMarks.test.js:138 | 原行为保留并通过。环形上限（客户端 50 槽同构）：覆写最老槽位，total 持续累计 | KEEP |
| treadMarks:205 | LOW | src/scene/treadMarks.test.js:150 | 原行为保留并通过。转向：锚点沿路径、朝向随点携带（长戳覆盖整个弧段） | KEEP |
| treadMarks:219 | LOW | src/scene/treadMarks.test.js:164 | 原行为保留并通过。space 非法 / 零位移步 → 不出戳不漂移 | KEEP |
| treadMarks:224 | LOW | src/scene/treadMarks.test.js:169 | 原行为保留并通过。停车再起步：静止不落锚；出生时刻 = 锚点时刻（不存在插值出的怪值） | KEEP |
| treadMarks:244 | LOW | src/scene/treadMarks.test.js:185 | 原行为保留并通过。静止期间的原地转向：不新出戳；转向扫掠落在跨转向的那一戳上（扭转四边形） | KEEP |
| treadMarks:259 | LOW | src/scene/treadMarks.test.js:199 | 原行为保留并通过。淡出后起步/低速：锚点时间门控保证新印记可见（review P2 2026-10-12 复现场景） | KEEP |
| treadMarks:281 | LOW | src/scene/treadMarks.test.js:217 | 原行为保留并通过。同一条带往返：正常累积（无空间去重；重叠由 7.62s 淡出自然收敛） | KEEP |
| treadMarks:302 | LOW | src/scene/treadMarks.test.js:234 | 原行为保留并通过。回退/折返路径也正常入环（无去重：所有新戳都是普通追加） | KEEP |
| treadMarks:314 | LOW | src/scene/treadMarks.test.js:246 | 原行为保留并通过。平行车道与共线往返都正常共存（无空间判定；重叠由淡出收敛） | KEEP |
| treadMarks:324 | LOW | src/scene/treadMarks.test.js:256 | 原行为保留并通过。老化逐槽独立：无序出生时刻的槽各自按自身 t 老化（评审 P2 二轮复现形态） | KEEP |
| treadMarks:334 | LOW | src/scene/treadMarks.test.js:264 | 原行为保留并通过。垂直交叉的两条带共存（无空间判定） | KEEP |
| treadMarks:343 | LOW | src/scene/treadMarks.test.js:273 | 原行为保留并通过。部分共线重叠共存（无去重：旧尾段保留 + 新戳追加） | KEEP |
| treadMarks:352 | LOW | src/scene/treadMarks.test.js:282 | 原行为保留并通过。激活门（客户端 0x3632a54 = 0.3m）：蹭动不画，达阈后活戳出现并正常落锚 | KEEP |
| treadMarks:372 | LOW | src/scene/treadMarks.test.js:300 | 原行为保留并通过。激活门浮点容差：数学上恰好 0.3m 必须激活（review 六轮 P2 复现） | KEEP |
| treadMarks:387 | LOW | src/scene/treadMarks.test.js:312 | 原行为保留并通过。seek 重算确定性：全量一次 ==（走到 k、复位、重走到 k） | KEEP |
| heHeatmapProjection:128 | MED | src/scene/heHeatmapProjection.test.js:93、src/scene/heSplash.test.js:19、27 | 网格调用、禁止全扫和构建接线仍在。无网格返回 null 不能证明有网格时不走 raycastPackAll，也不证明 heatmapRicochet 构建网格。 | KEEP |
| agent-theme-css:172 | MED | stylelint.config.mjs:14–35、src/components/ | 四组件裸色扫描已删。AgentArmorView 的四份 agent-armor-view*.css、TankCatalogMenu.vue 与 tank-catalog-identity.css、replay3dPane.css、replay-shots.css 逐文件注入裸色均被拦截。 | DONE |
| glass-accessibility:30 | MED | scripts/browser-home-reduced-motion.mjs:288–301、src/styles/glass-accessibility.test.js:7 | 旧正则已删。减少透明度时三档滤镜关闭。标准和 WebKit 前缀分别改成 blur(1px)，Chrome 和 CSSOM 各自失败。 | DONE |
| glass-accessibility:46 | MED | scripts/browser-home-reduced-motion.mjs:318–328 | 块序断言已删。双偏好下验三档实色和强边框。让 contrast 只在透明度无偏好时生效，combined 的边框断言失败。 | DONE |
| glass-accessibility:50 | MED | stylelint.config.mjs:14–35、src/styles/app-shell.css | 降级块裸色正则已删。整份样式受检，注入十六进制色和 rgb() 分别命中两条规则。 | DONE |
| glass-accessibility:57 | MED | scripts/browser-home-reduced-motion.mjs:223–263、278–286、src/styles/glass-accessibility.test.js:7 | 默认源码已删。补三档玻璃 token 扰动、16px 模糊与 1.2 饱和度、前缀声明。去掉标准属性的饱和度后三档均失败。 | DONE |
| color-contrast:188 | MED | scripts/browser-battle-data-spawn-bar.mjs:63–65、87–99、src/styles/tokens/color-contrast.test.ts:221 | 映射源码已删。四季验证三段实色，另将 danger、border-strong、info、accent、chart-series-2 赋互异值。首段改用 accent 后失败。补回整页禁用旧图表 token 的独有子句，注入未触发的 fallback 后该断言失败。 | DONE |

D 项处置覆盖 77，已删并核验 11，保留 66，BLOCKED 0。

### 附属 D 子句（沿用原口径，不增加 case 数）

| 所属历史 ID | 当前路径 | 复核结论 |
|---|---|---|
| labelOcclusion:29 | src/scene/labelOcclusion.test.js:13 | 留。透明度常量直接断言 0 到 1 开区间，overlay 的类名和唯一来源接线仍有独立保护。 |
| heSplash:27 | src/scene/heSplash.test.js:27 | 留。无网格返回 null 已运行，未覆盖自定义方向、末条 inwardLayers、半径容差和 DDA 实参，保留四处源码检查。 |
| collisionView:196 | src/scene/viewer/collisionView.test.js:246 | 留。真实切换验证网格和按钮，无法排除门面另存 hiddenCategories 或绕开 cvs.toggleCategory。保留所有权守卫。 |

## 映射到非文本（行为）case 的台账行（人工确认）

- sceneryMaterials.test:1306 → sceneryMaterials:1305
- groundPass.test:442 → groundPass:440
- groundPass.test:464 → groundPass:463
- groundPass.test:490 → groundPass:489
- groundPass.test:508 → groundPass:507
- groundPass.test:519 → groundPass:518
- playbackScene.occlusion.test:8 → playbackScene.occlusion:7
- playbackScene.occlusion.test:16 → playbackScene.occlusion:14
- playbackScene.occlusion.test:22 → playbackScene.occlusion:20
- playbackScene.occlusion.test:74 → playbackScene.occlusion:72
- playbackScene.occlusion.test:81 → playbackScene.occlusion:79
- playbackScene.occlusion.test:91 → playbackScene.occlusion:89
- pickDebug.test:230 → pickDebug:222
- seekPointer.test:13 → seekPointer:11
- supremacyPoints.test:18 → supremacyPoints:16
- supremacyPoints.test:55 → supremacyPoints:53
- rosterState.test:22 → rosterState:22
- rosterState.test:22 → rosterState:33
- rosterState.test:22 → rosterState:39
- rosterState.test:22 → rosterState:46
- rosterState.test:22 → rosterState:59
- rosterState.test:22 → rosterState:69
- rosterState.test:22 → rosterState:77
- rosterState.test:22 → rosterState:88
- rosterState.test:22 → rosterState:96
- rosterState.test:22 → rosterState:108
- rosterState.test:22 → rosterState:118
- rosterState.test:147 → rosterState:150
- rosterState.test:147 → rosterState:184
- rosterState.test:147 → rosterState:192
- rosterState.test:147 → rosterState:198
- rosterState.test:147 → rosterState:211
- rosterState.test:147 → rosterState:217
- rosterState.test:147 → rosterState:227
- rosterState.test:147 → rosterState:239
- rosterState.test:147 → rosterState:245
- treadMarks.test:43 → treadMarks:42
- treadMarks.test:79 → treadMarks:79
- treadMarks.test:79 → treadMarks:85
- treadMarks.test:79 → treadMarks:90
- treadMarks.test:79 → treadMarks:99
- treadMarks.test:79 → treadMarks:109
- treadMarks.test:79 → treadMarks:114
- treadMarks.test:79 → treadMarks:127
- treadMarks.test:79 → treadMarks:143
- treadMarks.test:79 → treadMarks:158
- treadMarks.test:79 → treadMarks:170
- treadMarks.test:79 → treadMarks:178
- treadMarks.test:79 → treadMarks:193
- treadMarks.test:79 → treadMarks:205
- treadMarks.test:79 → treadMarks:219
- treadMarks.test:79 → treadMarks:224
- treadMarks.test:79 → treadMarks:244
- treadMarks.test:79 → treadMarks:259
- treadMarks.test:79 → treadMarks:281
- treadMarks.test:79 → treadMarks:302
- treadMarks.test:79 → treadMarks:314
- treadMarks.test:79 → treadMarks:324
- treadMarks.test:79 → treadMarks:334
- treadMarks.test:79 → treadMarks:343
- treadMarks.test:79 → treadMarks:352
- treadMarks.test:79 → treadMarks:372
- treadMarks.test:79 → treadMarks:387
- tankViewer.distance.test:24 → tankViewer.distance:23
- tankViewer.cameraPreset.test:62 → tankViewer.cameraPreset:61
- tankViewer.cameraPreset.test:102 → tankViewer.cameraPreset:100
- tankViewer.cameraPreset.test:116 → tankViewer.cameraPreset:114
- armorCollisionPack.test:753 → armorCollisionPack:752
- heHeatmapProjection.test:26 → heHeatmapProjection:25
- heHeatmapProjection.test:63 → heHeatmapProjection:62
- heHeatmapProjection.test:76 → heHeatmapProjection:75
- heHeatmapProjection.test:85 → heHeatmapProjection:84
- heHeatmapProjection.test:98 → heHeatmapProjection:97
- heHeatmapProjection.test:142 → heHeatmapProjection:141
- agent-theme-css.test:108 → agent-theme-css:106
- agent-theme-css.test:112 → agent-theme-css:110
- agent-theme-css.test:209 → agent-theme-css:208
- glass-accessibility.test:24 → glass-accessibility:23
- glass-accessibility.test:32 → glass-accessibility:30
- glass-accessibility.test:38 → glass-accessibility:36
- glass-accessibility.test:52 → glass-accessibility:50
- glass-accessibility.test:59 → glass-accessibility:57
- corner-shape.test:25 → corner-shape:24
- replay3d-hud-layout.test:15 → replay3d-hud-layout:13
- replay3d-hud-layout.test:21 → replay3d-hud-layout:19
- color-contrast.test:136 → color-contrast:135
- color-contrast.test:170 → color-contrast:169
- AgentArmorView.dom-contract.test:37 → AgentArmorView.dom-contract:176
- AgentArmorView.dom-contract.test:37 → AgentArmorView.dom-contract:190
- AgentArmorView.dom-contract.test:37 → AgentArmorView.dom-contract:482
- AgentArmorView.dom-contract.test:37 → AgentArmorView.dom-contract:508
- AgentArmorView.dom-contract.test:37 → AgentArmorView.dom-contract:770
- AgentArmorView.dom-contract.test:37 → AgentArmorView.dom-contract:833
- extractor.test:241 → extractor:260
- extractor.test:241 → extractor:269
- extractor.test:241 → extractor:278
- extractor.test:241 → extractor:285
- extractor.test:241 → extractor:298
- extractor.test:241 → extractor:313
- extractor.test:241 → extractor:324
- extractor.test:241 → extractor:332
- extractor.test:241 → extractor:341
- extractor.test:241 → extractor:348
- extractor.test:241 → extractor:363
- extractor.test:241 → extractor:373
- extractor.test:241 → extractor:382
- extractor.test:241 → extractor:393
- extractor.test:241 → extractor:411
- extractor.test:241 → extractor:417
- extractor.test:241 → extractor:422
- extractor.test:241 → extractor:426
- extractor.test:241 → extractor:444
- extractor.test:241 → extractor:455
- extractor.test:241 → extractor:464
- extractor.test:241 → extractor:478
- extractor.test:241 → extractor:485
- extractor.test:241 → extractor:498
- extractor.test:241 → extractor:514
- extractor.test:241 → extractor:524
- extractor.test:241 → extractor:534
- extractor.test:241 → extractor:544
- extractor.test:241 → extractor:556
- extractor.test:241 → extractor:572
- extractor.test:241 → extractor:581
- extractor.test:241 → extractor:591
- extractor.test:241 → extractor:600
- extractor.test:241 → extractor:613
- extractor.test:241 → extractor:627

## 跨处置冲突（同一 case 被不同处置行引用，人工复核）

（无）

## 对齐异常（人工复核清单）

（无）

## 已登记的行为接替子句

| 历史 case ID | 子句 | 处置 | validation_status | 探针 ID |
|---|---|---|---|---|
| playbackScene.occlusion:228 | empty-world-draw | R | PARTIAL | armor-empty-depth-pass、armor-occluder-count-rename、armor-occluders-not-counted |
| playbackScene.occlusion:236 | shrink-after-ninety-frames、quarter-bucket-area、restart-after-release | R | PARTIAL | armor-rt-shrink-at-89、armor-rt-shrink-at-91、armor-rt-exact-quarter-excluded、armor-rt-over-quarter-admitted、armor-rt-shrink-not-reset |
| glass-accessibility:23 | tier-surface-dependency | R | PARTIAL | glass-tier-two-hardcoded、glass-contrast-tier-three-uses-tier-two |
| glass-accessibility:36 | high-contrast-border-dependency | R | PARTIAL | glass-contrast-border-uses-surface |
| sceneryMaterials:771 | height-blend-color | R | PARTIAL | ground-softness-scalar、ground-softness-swapped、ground-normalization-misses-layer、ground-height-blend-disabled、ground-only-first-layer |
| PlaybackTimeline:47 | range-bounds、touch-scrubbing | R | PARTIAL | timeline-ua-margin、timeline-narrow-range、timeline-loses-touch-scrubbing |

固定探针的逐项运行结果见[复测报告](2026-11-11-retest-report.md)。上表记录台账校验器接受的映射状态，人工核对的结果随复测报告留存。

## 已完成的行为接替（未纳入固定探针清单）

| 历史 case ID | 子句 | 接替者 | 运行/故障注入证据 |
|---|---|---|---|
| BattlePlayback.coordinate:17 | terrain-relief-marker-anchors | `frontend/src/composables/usePlaybackProjectionWiring.test.ts + frontend/src/components/BattlePlayback.integration.hud.test.js` | 真实宿主浮字锚点跟随浮雕（宿主改平面映射注入 → top 367.57 vs 225.59 变红）；选择点击以回退 ID 8 调用仍选 7，命中框外回退 8；浮雕旁路注入使 3 条用例变红。 |
| BattlePlayback.coordinate:29 | annotation-inverse-projection、projected-text-placement | `frontend/src/composables/usePlaybackProjectionWiring.test.ts` | semanticPoint 逆投影与 textInputStyle 正向放置运行生产 composable；旁路 reliefUnproject 后两条断言变红。 |
| BattlePlayback.integration:1182 | marker-real-position、renderbox-sizing | `frontend/src/composables/usePlaybackProjectionWiring.test.ts` | markerStyle 取真实语义位置与 renderBox；把宽度改为 collisionFootprint 注入后宽度断言变红（5.09px vs 10px）。 |
| PlaybackVehicleLabel:160 | label-bar-width-token | `frontend/scripts/browser-playback-layout.mjs` | 真实组件 computed style：HP/reload 同为 64px，token 扰动到 96px 后两轨同步；reload 写死 72px 注入使场景失败。 |
| PlayerDetailDrawer:448 | desktop-header-offset、mobile-sheet-layer | `frontend/scripts/browser-drawer-tables.mjs` | 真实宿主 computed style：桌面 top = --header-h + --space-2，手机 backdrop z-index = --z-sheet 且 inset 0；56px 与 z-index 5 注入分别使对应视口失败。 |
