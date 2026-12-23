# 场景动效基线与片段结束实验

[议题 #1286](https://github.com/A158Coke/WotbTools/issues/1286) 的第一阶段实验。生产端仍读取 GLB，按[回放与预览时钟](../features/battle-playback.md#地图特效)采样。下述 C++ 程序只用于离线对照，未引入新的客户端依赖。

## 来源与已发布内容

本机原始输入为 WGC Windows `11.22.0.30_7407179`。发布端取 [11.22.0_2 的版本文件](https://assets.wotbtools.com/web/g2/v/11.22.0_2/version.json) 指向的 `11.22.0_2-20261211-modelparts1`，其客户端基线为 Steam `11.22.0.1379_7407169`。清单 SHA-256 为 `621c78c7c1400b4a9b3a4d5a014379350bd27aaea0d8510996cec54ad5d28c71`。不同构建之间只比较能核对的路径、字段和字节。

用 [Agent 2969352](https://github.com/fanypcd/WoT-Blitz-Agent/tree/29693521efc7a30b9a9b2d8cba24711b1794aece/tools) 解码本机 `Data/3d` 下全部 `*.sc2.dvpl`，递归遍历实体树，保留隐藏分支。下表按文件去重，分组可能重叠。动作计数取 `ActionComponent` 中显式含 `act.type` 的记录，批次取 `rc.renderObj.ro.batches` 声明。

| 来源 | 解析数 / 引用数 | MotionComponent | 动作 | 事件 3 + 动作 9 | 批次 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 本机所有 SC2 | 5928 / 5928 | 943 | 69665 | 173 | 208582 |
| 55 个注册地图 ID | 36 / 36 | 169 | 62300 | 82 | 137019 |
| 56 套独立挂件 | 75 / 75 | 119 | 598 | 11 | 705 |
| 其他外观的 customEntities | 936 / 936 | 388 | 2532 | 63 | 4695 |
| 发布车库索引 | 5 / 6 | 54 | 246 | 2 | 1338 |

- **缺输入**。本机没有发布索引引用的 `3d/Maps/hangars/ny_2027/hangar_ny_2027.sc2.dvpl`。7 条外观登记引用了公共部件表未解析的两个名字 `Skin2_M_6_Y_turret_01` 与 `Skin4_S16_Kranvagn_gun_01`。未据此推断游戏中缺失。
- **发布差异**。地图 ID、挂件套装键及挂件场景路径集合相同。线上外观目录多出 `skin3_gb_vickers_light_105`、`voiceover_2026_dec_pack`。清单列出的 230 份挂件 SC2、SCG、动画原始文件与本机同路径文件 SHA-256 一致。
- **发布引用**。清单有 18466 项。按五份索引和 `game_data` 车辆 ID 推导的 2113 条路径全部存在，含 43 个地图键、6 个车库、742 对视觉和碰撞模型、159 个挂件与 421 个涂装 GLB。挂件 37636 条预览状态引用有 10555 条标记为 `partial`，涂装 398 条中有 306 条。重复装配逐次计数。此处仅核对清单和索引，不代表每份 GLB 都能完整播放。
- **执行和绘制**。SC2 可解析不等于所有组件均可执行。此清点不评估脚本引脚、粒子层、材质组合、剔除或 GPU 实际绘制次数，不能用这些数字估算动效完成率。

## 三组独立证据

[测试夹具](../../frontend/src/scene/__tests__/motionEvidence.json) 记录原始字段和独立预期。片段长度读取 DVAF，倍率读取 MotionComponent，目标取 `act.switchIndex`。按 [Agent 地图动作](https://github.com/fanypcd/WoT-Blitz-Agent/blob/2969352/docs/game-data-sources.md#L957) 和 [挂件事件](https://github.com/fanypcd/WoT-Blitz-Agent/blob/2969352/docs/tank-camouflage-client-re.md#L172) 的已知绑定检查事件 3、动作 9。未验证客户端的同帧队列顺序。

| 样本 | 原始或已发布证据 | 实验范围 |
| --- | --- | --- |
| 诺曼底坠机 | `env_nt_heinkel_assembly.sc2` 的片段时长除以倍率得到 12.124999580904849 秒。线上 `map/neptune/scenery.glb` 的场景元数据含 7 个动作和同刻的残骸显隐指令 | 有开战输入才从状态 0 切到 1。时间来自片段。缺开战输入时维持静止姿态 |
| 节日加特林 | Shoot 是状态 3，DVAF 时长 6.333333492279053 秒。线上挂件索引只有车库和战斗，两个 GLB 的 JSON 均只列出 Idle 动画 | 显式进入 Shoot 后回到 0。原始片段可读取，[上游候选的九个入口](https://github.com/fanypcd/WoT-Blitz-Agent/blob/2969352/docs/tank-camouflage-client-re.md#L178) 在这份发布索引中不可选 |
| 驯鹿 | `skin_f_amx-12bp` 通过 `F_AMX-12BP_deer` 引用。事件 4 的 `TankAliveInHangar` 挂接动作 13、14。动作延迟均为 0，组件延迟分别约 1.3 和 14.5 秒，持续 2 和 1 秒 | 宿主明确触发后仅标识等待、时间窗内、已结束。保留初始透明度和结束后时长供核对，未推断插值、重入、最终透明度或动作 15 |

## 矿山与荒原的调度验证

用同一发布清单核对了 `map/rudniki/destructibles.json` 和 `map/holmeisk/lighting.json` 的 SHA-256。通过 HTTP Range 读取两个 `scenery.glb` 的时间轨道元数据。下列时刻和位姿用于构造可重复的输入，未将实验时间写入生产调度。

- 矿山的 23 条动作包含 9 对船体和残骸，均从进场起循环 5 秒。18 条撞毁粒子层通过实体 ID 绑定。[装配测试](../../frontend/src/scene/playback/mapAssets.test.js) 采用格 `[-3, 1]` 中的槽位 14 和 16（实体 8011 和 8014），给第一个槽位先后输入第 19 和第 12 秒的记录。按时间取最早记录，在 12 秒切换分支，残骸的局部动画处于第 2 秒。两套骨骼使用同名挂点、不同曲线，第二艘船不切换。测试同时检查尘土和软粒子深度在事件前、当刻、过期和倒带时的状态。
- 荒原的雾曲线来自 [Agent 的动态属性导出](https://github.com/fanypcd/WoT-Blitz-Agent/blob/2969352/tools/export_map_dynamic_fog.py)，阶段剩余时间字段见 [PERIOD 解析](https://github.com/fanypcd/WoT-Blitz-Agent/blob/2969352/crates/replay-core/src/replay/combat/arena.rs#L478-L513)。用固定的 Agent v0.5.8 读取仓库内 4 份回放，均只有一条战斗阶段记录，剩余时间均为 420 秒。[雾测试](../../frontend/src/scene/playback/dynamicMapFog.test.ts) 用合成重发验证倒计时校正。原始时刻 30 秒开战，100 秒收到 315 秒剩余时间，此时雾曲线在第 105 秒，近远距为 −325 和 475，开战动作仍在第 70 秒。
- Chrome WebGL 读回使用发布包的 18 条船只调度、荒原雾和光照参数，配合简化几何。第 12、17 秒分别触发两艘船，按 11.99、12、12、17、13、1 秒采样，9 列色块中残骸数依次为 0、1、1、2、1、0。使用上述倒计时输入，在视距约 150 米的黑色平面上按 29、30、99、100、115、100、99、29 秒采样，中心像素红色通道依次为 108、128、128、152、205、152、128、108。重复时刻的 RGBA 一致。检查未覆盖真实游戏几何、客户端逐帧输出或移动端性能。

## 软粒子深度和条带验证

在 `frontend` 运行 `pnpm run test:shader-check`。浏览器分别使用常规深度和对数深度，调用 [实际的软粒子渲染路径](../../frontend/src/scene/particleDepth.ts) 和 [精灵着色器](../../frontend/src/scene/playback/ambientSpriteShaders.ts)。[像素夹具](../../frontend/scripts/shader-check-particle-depth.js) 把纯白精灵放在黑色平面前，深度坡度取 2。两者间距为 0.5 时，红色通道按 `round(255 × (1 − exp(−2 × 0.5²)))` 应为 100，间距为 2 时应为 255。允许偏差为 1 个字节值。

Windows 桌面 Chrome 的两种深度模式得到相同结果。每个样本完成后都确认采样器解绑，深度尺寸归零。

| 采样状态 | 时间（秒） | 间距 | 深度预绘次数 | 红色通道 |
| --- | ---: | ---: | ---: | ---: |
| 触发前 | 0 | 0.5 | 0 | 0 |
| 正常播放 | 1.5 | 0.5 | 1 | 100 |
| 暂停时改变表面间距 | 1.5 | 2 | 1 | 255 |
| 隐藏效果根节点 | 1.5 | 0.5 | 0 | 0 |
| 有限播放结束 | 3 | 0.5 | 0 | 0 |
| 倒带回有效区间 | 1.5 | 0.5 | 1 | 100 |

[条带回归](../../frontend/src/scene/tankViewer/attachmentParticleStripes.test.ts) 使用带风力、阻力和预热的父发射器，交替从两个相机准备顶点。回到首个机位后对比索引数量与顶点坐标，并验证延迟、细节层级、停止、倒带和重播。该测试使用合成运动输入。下文补充本地骨骼历史采样和真实挂件包对照。

## 挂件资源包切换与回退

[Agent 2969352](https://github.com/fanypcd/WoT-Blitz-Agent/blob/2969352/tools/export_tank_attachments.py#L265-L284) 从本机 WGC `11.22.0.30_7407179` 和该提交的 `data/tank_id_bridge.json` 全量导出挂件。与上文的 Steam 基线 `11.22.0_2-20261211-modelparts1` 比较。两个输入的客户端构建不同。候选 `index.json` 的 SHA-256 为 `2354ba3371c9549815ccb82aa36eddb57c55cb20db3758c1b7c5071075bbbb89`。

| 指标 | 已发布基线 | 本地候选 |
| --- | ---: | ---: |
| 挂件套数 | 56 | 56 |
| 车辆与挂件组合 | 9579 | 9579 |
| 部件挂点 | 13136 | 13136 |
| 组合内各有状态部件共同支持的状态数之和 | 28524 | 37648 |
| 预览 GLB 数 | 159 | 75 |
| 预览 GLB 字节数 | 311746584 | 106889344 |

**结构检查**。按挂件键、车辆、槽位和挂点逐项匹配，未发现原有装配、状态或变体丢失。候选的 181 个场景共 204 个片段，未发现跨场景重复认领或越界目标。旧清单仅验证引用，另逐字节校验了加特林车库和战斗两个旧 GLB。

**需要复核的差异**。共 10 套挂件需要复核部分支持标记。按车辆、挂点和状态计数，同一段动画可能被多辆车引用。标记变化本身不证明视觉退化。

- `newPartial` 涉及 9 套原有挂件，共 12076 条引用。其中 8551 条来自原有命名状态，2707 条来自旧默认入口拆分后的可选状态，818 条仍按默认入口比较。
- `addedPartial` 单列新增入口的 3629 条受限引用。节日加特林有 7 个新增状态，`set_musical_head_03` 新增待机状态。后者的原有摧毁状态也列在上一组。

用相同输入单独重导以下 9 份源场景并确认 GLB 字节一致，记录导出器产生标记时可见的诊断。

| 登记键 | 导出时观察到的缺口 |
| --- | --- |
| `set_rating_power_holo`、`set_tesseract` | 动画通道未完全绑定 |
| `set_snowman` | 不支持的粒子挂点 |
| `set_musical_head_01`、`set_musical_head_02`、`set_musical_head_03` | 动画通道未完全绑定，第三套还存在待解析事件和网格粒子限制 |
| `set_championship_belt`、`set_sand_drone`、`set_retro_drone` | 存在待解析事件，复古无人机还存在未绑定通道 |

**浏览器执行与绘制**。按[本地验证命令](../operations/agent-asset-origin.md#挂件候选包验证)在 Chrome WebGL 中逐场景挂载真实 GLB。所有 181 个场景均完成挂载、首帧提交和卸载，其中 77 个返回预览受限。主相机合计 1984 次绘制调用。180 个场景有绘制调用，`set_ghost` 的车库场景索引 0 没有节点、粒子层或动画，记录为零绘制。该结果只覆盖合成挂点和首帧，不能证明各状态的完整时序。

**回退抽查**。车辆 49 的节日加特林从旧包战斗切入候选，依次切过候选的 9 个状态，再回到旧包车库和战斗。同名登记在每一步都只挂载一个场景，候选开火仅使用第 15、16 号片段（从 0 计数），切回旧包后恢复按文件取片段。保留所有资源声明的预览受限提示。该候选的结论为 `review`，没有切换生产数据集。

## 复跑

准备 Python 3.12、NumPy、Pillow、PyYAML、lz4，将上述 Agent 检出的 `tools` 加入 `PYTHONPATH`。在仓库根目录用 UTF-8 运行。发布目录按原路径存放 `version.json`、`manifest.json`、`index.json` 和 `{garage,camouflage,attachments,attachments/effects}/index.json`。先校验版本文件中的清单摘要及清单中的各索引摘要，再比较。

```sh
python tools/scene-motion/inventory.py /path/to/Data > source.json
python tools/scene-motion/inventory.py source.json --release /path/to/dataset > comparison.json
```

原生和浏览器测试使用同一个无状态 C++ 函数。输入为宿主已解析的单个绑定、触发是否已知和相对秒数。返回值 −1 表示缺输入，−2 表示不支持。状态切换返回状态索引，材质时间窗按顺序返回 0、1、2。下例使用 Zig 0.14.1、Node 24 和 Chrome，在临时目录存放二进制。Windows 原生可执行文件名加 `.exe`。

```sh
zig cc -x c++ -std=c++17 -O2 tools/scene-motion/probe.cpp -o /tmp/motion-probe
zig cc -x c++ -std=c++17 -O2 -target wasm32-freestanding -nostdlib -Wl,--no-entry -Wl,--export=sample -Wl,--strip-all tools/scene-motion/probe.cpp -o /tmp/motion.wasm
node tools/scene-motion/verify.mjs /tmp/motion-probe /tmp/motion.wasm
```

Windows 桌面 Chrome 159 中，原生和 WASM 各自通过 34 个预期值。WASM 为 594 字节，内存中实例化约 1.1 ms。50 万次逐条调用，预热两轮后取五轮中位数，简化 JS 时间比较为 1.9 ms，含参数检查及跨语言调用的 WASM 为 16.4 ms。两者校验和相同。这是单绑定微基准，无法单独分离跨语言成本，也未测批量传输、移动端或整场渲染，不能据此选定生产内核或资源格式。

前端在 `frontend` 运行 `pnpm exec vitest run src/scene/motionTimeline.test.ts src/scene/playback/mapMotion.test.ts src/scene/tankViewer/cosmeticMotion.test.ts`。用合成关节轨道核对暂停、跳转、倒带和多实例，用同名碰撞板核对射线、三角形和击穿概率。桌面 Chrome 另用 200 × 64 正交视口读取单次动作色块的中心横坐标。依次采样 0、0.25、1.5、0.25、0.25、1 秒，旧路径为 50、75、150、150、150、150，共用采样路径为 50、75、150、75、75、150。该绘制检查没有使用游戏贴图，也不构成原客户端逐帧或 Android 真机验收。

## 条带历史与双包实测

移动挂点的条带网格采用固定局部矩阵。原先补帧时只读取一次终点姿态，而且网格可能沿用上一帧的世界矩阵。测试中，先修正矩阵刷新后，挂点沿 X 轴移动到 2.5 秒时，连续播放已有拖尾，直接前跳得到空网格。

- 挂件和传奇涂装按每 1/60 秒的模拟时刻重新采样当前模型的动画，计入条带延迟、预热和循环。首次可用姿态之前的预热保持起始姿态。补帧完成后恢复目标时刻，切换相机只重建投影。
- 每条带按整秒保留最多 6 个检查点，包含固定步序号、发射余量、随机序列位置、父粒子运动和拖尾点。轨迹和点合计超过 2048 时跳过该次保存。重播或跨周期时清空，倒带无可用记录时从周期开始重算。合成用例从 3.5 秒退到 2.5 秒只补算 30 步，旧记录淘汰后从头算 150 步，另各恢复一次目标姿态。顶点属性一致。
- 这只恢复可由该 GLB 重建的骨骼运动。外部车体机动和用户操作的历史姿态、原局随机流以及地图动作队列仍未覆盖。不能以预览的检查点代替回放全局状态。

使用上节的两个输入和 [双包核验命令](../operations/agent-asset-origin.md#挂件候选包验证)。Windows 桌面 Chrome 在合成挂点上逐份加载，预热标准材质以建立渲染器共享的 `DFG_LUT`，每次卸载后核对纹理和几何体数量均恢复。计数不覆盖驱动内存、JS 堆或 Android WebView。

| 实测项 | 旧包 | 候选 |
| --- | ---: | ---: |
| 逐字节验摘要的 GLB | 159 | 75 |
| 首帧提交场景 | 159 | 181 |
| 有绘制调用 | 158 | 180 |
| 绘制调用总数 | 1592 | 1984 |
| 单部件预览受限 | 32 | 77 |
| 实际绘制条带的历史对照场景 | 5 | 5 |

以 60 Hz 连续采样至 2.5 秒，第二个实例直接前跳、从 3.75 秒倒带、换机位再返回，按活动索引逐项比较位置、UV 和颜色。两包各自通过。镜头移至距模型边界球中心 6 米处，避开小于 3 米时关闭的条带层。灯笼战斗状态有 1818 个索引，击毁、弹药架和撞击分别有 3198 个，车库主体有 1980 个。两版计数相同仍不能证明客户端视觉等价。

**空部件复核**。旧包的 `set_ghost_lamp` 车库文件也没有节点。按车辆 1 的 `set_ghost` 装配设置合成挂点，显示第一炮塔并隐藏第二炮塔，分别提供两包同名但摘要不同的主体文件。旧车库、候选车库、候选战斗、候选击毁、旧击毁、旧车库在 2.5 秒的绘制调用依次为 35、35、5、14、14、35。每次只有一套挂件，无 WebGL 错误。空部件未导致整套消失，仍保留逐部件的零绘制记录。

**发布限制**。对前述 10 套和幽灵的 2 个部件共 12 份源场景独立重导，得到与候选相同的 GLB 字节。除前表 9 套的缺口外，节日加特林还有未支持的嵌套发射器及近似精灵层和力场，幽灵主体存在条带雾限制。核验仍返回 `review`，未启用候选数据集。
