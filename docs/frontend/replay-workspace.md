# Replay Workspace（当前实现索引）

本文档只记录前端代码的 ownership 与导航边界；回放协议、AI/Playback API 和资产细节仍由各自 canonical 文档维护。

## 当前实现

- 工作台的官方示例与帮助复用同一 Replay session。示例经固定 manifest 与 SHA-256 验证后，匿名可用 3D/射击；普通文件选择立即撤销示例资格，AI 与服务端写操作仍使用真实登录。真实页面教学与维护规则见 [onboarding.md](../features/onboarding.md)。

- 回放优先的页面组织：能力切换放在页头操作区；单场能力共用紧凑选局行。工作台分四态：Empty 显示示例入口与拖放区；Loading 只显示「正在加载回放…」、进度与取消；Ready 直接显示功能内容，页头只多一个「管理回放 · N」；Failure 表示当前选择没有可提交的批次结果（无有效场次、解析引擎不可用或批次分析失败），显示恢复面板（重试 / 打开其他回放 / 从列表移除或清空列表）。Loading 与 Failure 用 `v-show` 隐藏内容区，面板不卸载。只要有可提交的结果，即使批次里部分回放打不开也是 Ready：四个能力上方都显示可确认的警示条，其余回放照常使用，确认只对当前这份结果有效，失败数继续留在「管理回放」按钮上。
- 能力栏随可用宽度自然换行，手机上每行按钮填满宽度，四个入口及中英俄标签完整可见，无需横向滑动。桌面空间足够时保留单行排列；选中态、键盘切换和至少 44px 的触屏目标继续由共享 `SegmentedControl` 提供。
- 2D 默认无标注且关闭编辑，播放区提供直接的“标记模式”入口。进入时暂停，退出不自动继续；已完成标注常驻，可手动隐藏，切局或刷新清空。LT / MT / HT / TD、多点路线及编辑沿用现有 annotation owner，不与 3D 同步。3D 有独立的 session-only drawing（入口位于 3D tool-row，不进入 shared PlaybackTransport），语义 pen schema 与 2D 相同但不共享 state；具体行为见 [battle-playback.md](../features/battle-playback.md)。
- 2D / 3D 共用同一套传输控件（`PlaybackTransport`），且 chrome 完全一致：次级行（2D 标注入口 / 3D 镜头·GLB·Drawing）在主进度条上方并同高，折叠钮 44×44 停右缘；共用按键（−5 / 播放 / +5 / 倍速 / 全屏 / 名册 / Display / 时间）相对位置逐像素一致，3D 也带名册入口。时间轴两侧的炮击 / 击毁刻度默认隐藏；开启面板头部的「显示事件信息」后渲染（同一 `scenePlayback` facet；2D 按 canonical startRaw 换算成相对秒，facet 未装载时不显示、不主动触发解析）。3D 自动开始沿用上次画质 `pb_quality`；关闭 Profile 偏好后的手动路径在待开播卡片直接选择画质，额外性能选项组直接展示在待开播卡片内（`role="group"`）；相机与模型查看在单独的工具行。3D Drawing 入口在 3D 自己的 tool-row（Camera / GLB / Drawing）；桌面、3D 手机横屏与 2D 手机横屏的传输条使用六个 primary actions；2D/3D 手机竖屏的传输条为五个，保留右上角浮动全屏。2D 手机横屏进入 compact annotation 时，同一个全屏按钮移到标注工具条右侧，退出后回到传输条。隐藏全部 UI 时 2D/3D 都回到右上浮动全屏入口。打开 Drawing 时 tool-row 让位给 AnnotationToolbar，关闭后恢复；不新增 permanent row、不遮 play/timeline。

- `frontend/src/components/ReplayWorkspace.vue` 是 `data`、`replay`、`shots`、`ai` **四种能力**的统一工作台（`replay` 内部承载 2D / 3D / 事件流三个键）：选择一次文件，能力之间切换不重新选文件、不重建 session。2026-11-19 起 2D 回放、3D 回放与事件流合并为一个「回放」面板：面板头部切换 2D/3D，事件流默认隐藏，由头部「显示事件信息」开关恢复，不再单开能力页；3D 模式下头部右侧另提供「画面性能设置」入口，点击展开现有设置面板。
- Workspace 页面本身是 orchestration layer：`ShowcaseHero`（compact，section=replay）负责分区横幅与标题，操作在横幅下方工具条；`ReplayCapabilityTabs.vue` 负责能力切换（赛后数据 · 回放 · 射击分析 · AI 复盘，四种能力对所有用户可见，`wotbtools-admin` 不改变能力集合；深链 `battle-playback` / `agent-replay` / `agent-events` 仍分别落到回放面板的 2D / 3D / 信息流焦点，但标签栏只有一个「回放」入口）。`FileDrop.vue` 是工作台唯一的文件投放面（全站其他独立文件入口——如积分赛管理页的 CSV / 历史导入——为各页面自有 input）：只在空列表时显示拖放区，有回放后只保留隐藏 input 与校验提示，并向工作台暴露选文件、选文件夹与拖放入口；工作台根元素接收任意位置的拖放。`ReplayCollectionManager.vue` 回答「加载了哪些回放」：桌面与平板是对话框，手机是底部 sheet，负责添加文件、添加文件夹、打开示例、单个移除与清空全部（两步确认），行信息来自 `replayCollectionRows()`，主文是场次与地图，文件名只进 tooltip 与搜索；它不切换场次。`BattlePicker.vue` 回答「当前看哪一场」，只有一场时显示静态上下文。它们只接收 Workspace 派生状态并发出显式命令，不复制 session owner。
- 回放面板由 `ReplayViewerPanel.vue` 统排：2D `BattlePlaybackPanel.vue` 与 3D `Replay3DPane.vue` 两个 pane 都挂载、`v-show` 切换（与地图预览同一模式），事件流 `ReplayEventStreamPane.vue` 以 `embedded` 形态位于面板下方，默认 `v-show` 隐藏且保持挂载，但收起态向其传入 `:visible="showEventDetails"`，其内部仅在 `active && visible` 时消费 `loadScene`，收起期间不触发后台 scene 解析；开启头部「显示事件信息」后按需加载并作为自然流列表向下延伸（页面滚动，无固定高度/内部滚动），关闭时不占布局高度；由于整段区域一起隐藏，其中的 auth gate / 登录提示 / 错误重试也需要开启开关才能看到。面板只把自身头部 + 与 pane 的间距量成 `--pb-viewer-reserve`，2D/3D pane 在自己的 workspace 高度里扣除（窄屏与全屏不扣）——滚到面板后「窗口 + 播放条」正好一屏。2D/3D 切换时通过 `scene/playback/viewerClockSync.ts` 把旧视图的播放位置、播放/暂停状态与倍速交给新 pane 的 `seekTo` / `pendingSeek` 通道（战斗相对秒；3D 侧按 canonical `startRaw` 换算成原始秒）。面板按钮与浏览器前进/后退（路由 `initialCapability` 变化）共用 `useReplayViewerClockBridge` 的交接入口；仅当来源与目标都是回放 pane 且实际模式不同（2D↔3D）时交接——从数据/射击/AI 页返回保留目标 pane 自己的时钟，`events`↔`playback` 同属 2D 不发 seek；URL 是来源，watcher 不反向 navigate。两条进度条都是共享 `PlaybackTransport` 的同一份状态，切换不丢播放进度/状态。3D / 射击 / 事件流仍要求已登录或可信官方示例，3D / AI 还要求 capability 可用（连通性）；2D 匿名可用。所有面板共用 `file` / `active` / `blockedReason` props 契约；`active=false` 时停渲染不销毁会话（3D 场景 `setPaused` 停 rAF，非激活态切场也不在后台预加载 3D 场景），切回保留 timeline / 相机且不重新解析。`BattlePlaybackPanel.vue` 直接接收目标文件，通过工作台的 canonical Worker 得到 2D 数据与地图概览，不等待 3D 的联网俯仰资料或显示名；已就绪的 scene facet 仍可复用；多文件未选场次时各面板显示同一份 `workspace.single_replay_required`。
- 3D 面板：在线且未被 Profile 偏好关闭时（匿名 / 无 sub 默认开启），文件就位、3D 激活且门禁满足后自动开始；偏好关闭 / 离线 / blocked 仍按「待开播 → 开始」两步进入播放。进入 3D 后 lazy chunk 等待期间显示稳定尺寸的 stage loading shell（桌面复用回放工作台 fallback 高度，手机竖屏为与 stage 同宽的正方形；外壳作为 placeholder 先参与自动居中，真实 pane 就绪后位置变化才再次居中）；场景加载状态沿用 store 的阶段与资产进度，首帧由 renderer 实际提交后才标记 ready，等待超过 10 秒显示持续处理提示；开播后头部「画面性能设置」（位于「显示事件信息」旁）可改画质、性能选项与炮声：装甲高亮与炮声立即生效，单独修改动态分辨率在当前渲染器原地更新 DPR，画质 / Log Depth / 有效接地阴影变化时在当前 3D 舞台内局部重建 WebGL 上下文并保留原回放进度、倍速、播放意图、相机与选车（工作台与全屏宿主持续挂载，不做整页重载）。接地阴影偏好写入 `pb_contact_shadows`、跨回放保留；降档只关闭实际效果，换场按全局偏好。仅当局部重建失败（`settingsPhase === 'failed'`）且用户在错误区主动选择应急页面重载（`reloadAfterSettingsFailure`）时，才会在整页重载前暂存当前回放输入（多选批次连全部文件与当前场次索引一起暂存，并带上当前接地阴影偏好），重载后自动恢复、重新解析、仍选中原场次并自动进入 3D 回放（从头播放，不恢复进度/镜头，也不依赖自动播放偏好）；暂存 / 恢复带一次性 `reloadId`，每个标签页只消费自己的记录；恢复完成前复核选择代次，用户已改选时不覆盖，暂存期间改选 / 换场会取消重载；恢复信号（自动重播与接地阴影偏好）按文件 identity 绑定，切场不误播；切场后的接地阴影按全局偏好，不继承旧场景状态。暂存失败则取消重载、保留当前画面并提示；恢复读取失败（IndexedDB 打开或事务失败）时保留本页待恢复标记供下次重载重试，只有读取成功后才清除标记，无效记录随读取成功一并清理。文件由工作台派生后就位，但手动路径的解析与资产加载都要等用户在面板里按「开始」（卡片上先选画质档——内核 `startPlayback()` 惰性创建渲染器、首帧按当前档位定型，所以档位不能事后在加载中再改；自动路径沿用上次画质）。换场次 / 清空先 `reset()` 撤下上一场：`reset` 与 `destroy` 同等作废在途加载（`sessionEpoch` / `loadGeneration`），被撤下的解析 / 资产续体不得再回写 store，也不得把上一场继续画在待开播面板后面。
- **画质四档**（SSOT 为 `scene/playback/quality.ts` 的 `QUALITY_PRESETS`，UI 文案走 `agentReplay.q_*` 三语键）：四档均加载完整场景 GLB，以呈现桥梁和建筑等立体结构，并承担相应下载与渲染成本。`low 流畅` 使用车辆盒代理、烘焙底图且不启用抗锯齿；`mid 均衡` 支持真车模 GLB、使用烘焙底图与 MSAA/DPR 1.25（移动/Tauri 默认）；`high 高清` 使用分层地表与 DPR 1.5（桌面默认）；`ultra 极致` 使用 DPR 2（4K/Retina 显式选择）。车辆模型、分层地表、各向异性、抗锯齿、DPR 和 FX 预算仍按档位区分。URL `?q=` 覆盖，localStorage `pb_quality` 保存当前档位。同一节另有 `?dynres=1` 动态分辨率（显式 A/B 开关）：持续超帧预算按 0.25 步长降 pixel ratio、有余量升回档位上限（迟滞 + 冷却防振荡，纯函数状态机 `scene/dynRes.ts` 单测锁定）；`?perf` 报告带 pixel ratio 分位数供对比。
- **地图水面与天空**。高清使用实时镜像反射。极致档在材质带有折射数据时另采主相机场景色和深度，并按岸线条件混合反射与折射。支持流图的天空和表面随地图时钟播放。回放支持暂停与回拖，地图预览持续更新。
- **3D 名牌覆盖层的绘制成本契约**（2026-11-17 实测）：名牌卡（`PlaybackVehicleLabel.vue` 的 `.pb-labels`）由 2D / 3D 共用，但 3D 覆盖层背后是每帧变化的 WebGL 画布——它的 `backdrop-filter: blur()` 会让合成器每帧重新采样并模糊 14 块背景。2560×1440 跟随视角实测：有模糊时帧间隔 p50 32.9 ms、8 s 窗口内 15 个 >50 ms 帧；改 `backdrop-filter: none` 后 16.0 ms；而同一窗口里场景自身的 GPU 主 pass 只有 ~9 ms、`animate()` 全部阶段 ~4 ms——瓶颈在这条 CSS，不在 3D 渲染。因此 `PlaybackVehicleLabels3D.vue` 用 `.vehicle-label-overlay :deep(.pb-labels)` 关掉模糊、换成更实的平面底色（`--color-canvas` 58%，比 2D 的 45% 磨砂底高一档），2D 战术图（静态底图）保持原磨砂呈现。`blur(1px)` 只能拿回约 6 成收益（20.4 ms），不是等价替代。守卫在 `PlaybackVehicleLabels3D.test.js`：happy-dom 不跑合成器，只能锁源码。
- 解析任务的**生命周期归当前会话所有**：`Replay3DPane` 持有 per-load 的 `AbortController`，清空 / 换场次 / 销毁经 `sceneApi.loadData({ signal })` 透传到 `scene/replaySource.ts` 的解析边界——被撤下的解析立即以 `AbortError` 结束并让出 Worker 队列（仍在 Worker 上时整体 terminate）。`replayWorker` 支持 `ArrayBuffer` 零拷贝传输，空闲 60 秒后自动 terminate 回收 WASM 线性内存，运行期 `postMessage` 异常时直接失败不静默退回主线程。`replaySource` 的每个解析请求带看门狗（120s 不回包也不报错 → terminate + 在途全部失败，下次请求重建 Worker）；WASM 装载链（fingerprint 拉取 / 产物 JS dynamic import / wasm 初始化）有 20s 看门狗（浏览器 fetch / import 没有默认超时）。装载超时后 dynamic import 换带序号的 specifier 强制全新装载（浏览器模块表按 URL 去重，同 URL 重试只会拿回同一个悬着的模块记录）。
- **事件流（events）**是本地解析能力：数据面 = `playbackSession.loadScene`（与 3D 共享解析缓存，不重复跑 WASM）；连通性不可用不影响（登录/示例资格与 shots 同判据）。装甲检视交接带三重守卫（请求代次 + 文件身份 + active/pageActive），KeepAlive 切走或卸载即作废在途请求；超 800 条用「显示更多」分页，全部事件可达。身份按 `vehicles[]` 名册联表（车型名取 tank_cache，占位 `tank_<id>` 不上 UI）；指令 target / 通知 subject 按 eid 或 accountId 解析；地图标记独立过滤片（0x2f `attention_to_cell` 显示 A1..C3 扇区标签，0x2e `moving_here` / `attack` / `ally_retreat` 与 0x2f 是两条包路径）。行点击 seek 当前激活的 2D/3D 视图（事件流发出的 `seek` 由面板转交）；切到 3D 时标记同步落场景：moving_here 世界坐标贴地 ping、attack/ally_retreat 目标光环（友军亮绿 + 出现闪烁；单行来源卡「发起者 要求攻击/要求撤退 目标车型」，上移避让目标名牌）、attention_to_cell 扇区贴地面+描边带（Display 面板「战场快捷标记」开关，`markerPrefs.battleMarkers` 持久化；生命周期为回放时钟窗口状态——暂停冻结、倒带重现，判据见 [battle-playback.md](../features/battle-playback.md)）。
- 3D 场景加载与就绪态由 `scene/playback/sessionLifecycle.ts` 独占（宿主 `scene/playbackScene.ts` 是其 composition root）：进入解析阶段立即置 `loading=true`、`hasData=false`、`assetStage=false`、`assetProgress=null`；当前会话进入资产阶段才推进资产进度，完成后才标 ready。加载超时看门狗覆盖 `replay-parse`、`map-assets`、`vehicle-glb`、`first-frame` 与画质局部重建路径，并由 `scene/playback/loadDiagnostics.ts` 在超时详情中记录当前停滞子阶段与在途资产 URL / 字节进度；关闭错误条（`dismissLoadError`）同步复位错误与加载阶段状态，销毁清掉加载阶段状态。地图资产每个异步边界之后先复核会话身份，再发布地图 key、纹理、地形、分层地表或场景；迟到资源只释放局部结果。资产 URL 显式使用当前会话的地图 key，旧实例的地图解析不能改变当前会话后续请求。`Replay3DPane` 只负责编排，不新增加载令牌。

- **回放宿主装配**：`scene/playbackScene.ts` 只保留 composition root（状态、会话、渲染与公开 API），实现分布在 `scene/playback/` 的安装器结构（`sceneHost` 与 `installSceneState` / `installSceneAssembly` / `installRenderLoop` / `installTransport` / `installSessionRuntime` / `installPerfProbe`，会话创建与公开 API 由 `createPlaybackSession` / `createPlaybackApi` 承载）及既有 owner 模块；`Replay3DPane.vue` 的脚本同样拆为 `components/replay3dPaneA/B/C.ts`。源码级契约测试若只读入口文件会漏掉已下沉的实现（fail-open），必须经测试专用家族读取器 `scene/playbackScene.test.source.js`（自动收录 `scene/playback/` 全部非测试实现文件）/ `components/replay3dPane.test.source.js` 读取全集，模式匹配按实现文件中实际的 `S.` 袋访问形态书写。
- 3D 顶栏的双方总血量与比分都按**阵营视角**渲染，不是原始 `score1` / `score2`：`scene/teamHpTotals.ts` 的 `teamHpTotals()` 按 `friendly_team` 把车辆血量归到己方 / 敌方，`perspectiveScore()` 把物理比分映射成 `scoreFriend` / `scoreEnemy`，store 只暴露视角字段，HUD 数值不缩写（完整整数 + 原始百分比色条）。
- 3D / 射击面板不持有文件选择器，也不持有第二份 session：选择与 identity 仍只由 `useReplaySession` 拥有。
- 五个懒加载面板都经 `utils/lazyModule.ts` 的 `defineLazyModule` 边界加载（不是裸 `defineAsyncComponent`）：部署换掉 chunk 文件名后旧页面进入能力必然 404，边界保证工作台**保持挂载**并在该能力内显示可操作失败态（「重新加载」为主、「重试」覆盖瞬时失败），且失败态在切走再切回后**仍然保留**（generation 与 recovery 由边界自己拥有）。边界可由具体 pane 提供 loading component；3D 在 lazy chunk 解析期间显示稳定尺寸的 stage loading shell（尺寸与交接规则见上节），仍只在用户进入能力时加载该 chunk。生产契约见 [`docs/architecture/ai-review.md`](../architecture/ai-review.md)「懒加载与部署的关系」。
- 数据模式（`ReplayPage.vue`）的结果区自上而下是：提示（`Banner`：重复 / 解析失败 / League 不可用 / 未评分场次）→ 工具栏（`SegmentedControl` 汇总 / 单场 · 单场时的 `BattlePicker` · Rating 说明 · 列 · `MenuButton` 导出 ▾：Excel 汇总 / Excel 逐场 / PNG 当前视图）→ 汇总视图顶部的 `SeriesOverview`（两支稳定战队时显示系列赛比分，其后是逐场结果条，点击跳到该场单场视图）→ 表格。
- 玩家表默认只显示 6–8 个核心列（`utils/helpers.js` 的 `*_DEFAULT_VISIBLE`），其余在「列 N/M」面板里；localStorage 可见列与 `LEGACY_DEFAULT_VISIBLE` 中任一份默认列完全相同时视为未自定义，采用当前默认列。手机（<768）默认用 `PlayerCardList` 卡片列表（可切回表格，排序与表格共用）；卡片模式下表格仍在 DOM 中隐藏，PNG 导出始终导出表格。
- 玩家详情 `PlayerDetailDrawer`：桌面可拖宽的推开式侧栏，平板固定 360px 推开式侧栏（都写 `--pd-drawer-offset` 让工作台让位），手机全屏 sheet，可左右滑动切换玩家。
- 系列赛比分与场次选项由纯函数 `utils/replaySeries.ts` 从 ReplayResult 派生：战队身份只认 League 批次 `teamSummaries` 的 `clan:` teamKey 与 `arenaTeams`；任何一方是 `arenaId:team` 兜底键、或不是恰好两支队伍时不推算比分；无法归属的（未评分）场次如实计数并说明，不计入比分。场次选项显示「第 N 场 · 地图」与「胜方 · 时间」，可按文件名检索。
- `frontend/src/composables/useReplaySession.ts` 是唯一 session state owner，持有 selection、当前 battle、本地分析状态（`analysis: { phase, done, total, failure }`）、结果与 Workspace view state。
- `frontend/src/composables/useLocalReplayAnalysis.ts` 持有本机分析生命周期：Worker 解析（上游 Rust Core WASM）→ 批次计算 → 提交结果；选择变化 / 取消作废在途分析；`exportExcel` 复用最近一次的批次结果在客户端生成 xlsx / zip。服务器没有 parser，失败只显示原因（`ENGINE_UNAVAILABLE` / `NO_VALID_REPLAYS` / `UNKNOWN`），不回退服务端。
- `frontend/src/composables/useReplay.ts` 是 facade/orchestrator，组合 session 与本地分析。
- `BattlePlaybackPanel.vue` 直接接收目标文件，通过工作台的 canonical Worker 得到 2D 数据与地图概览，不等待 3D 的联网俯仰资料或显示名；已就绪的 scene facet 仍可复用。多文件先由 Workspace 批次分析并选中有效场次，面板仅处理目标 File。
- `frontend/src/app/viewRegistry.js` 是 view → capability 的唯一映射：`replay` → `data`、`battle-playback` → `playback`、`agent-replay` → `3d`、`agent-events` → `events`、`agent-shots` → `shots`、`ai-review` → `ai`；六个 view 全部映射到同一个 `ReplayWorkspace`，由 `initialCapability` 决定初始能力。`ViewHost.vue` 用 `KeepAlive` 保留工作台实例。`agent-replay` / `agent-events` / `agent-shots` 深链解析为能力入口。
- `frontend/src/app/router.js` 是浏览器历史与深链 owner。页面组件通过注入的 `navigate` 改变 URL，不直接操作浏览器 history。

## Playback 布局契约（共享外围，按 renderer 定义 Stage 几何）

2D 与 3D 是同一个 Playback 产品，共享外围布局，Stage 几何按渲染器区分：2D 为正方形地图；3D 横屏铺满中心列可用宽高，竖屏为正方形。外围 workspace 契约**只有一份**：`frontend/src/styles/playback-workspace.css`（`main.js` 在 `playback-shared.css` / `playback-mobile.css` 之后引入），车道宽度、Stage 容量与中心栈都写在那里；2D 的 `.pb-main` 是单列网格（HUD / Stage / 传输条各一行，Stage 恒为全宽——名册不再占据 Grid 列），宽屏与横屏展开的名册贴在 Stage 左右边缘；3D 是全幅场景 + 悬浮车道；`Replay3DPane.vue` 只保留 3D 自己的呈现与竖屏 order 阶梯。竖屏判据两边共用 `usePlaybackPortraitViewport()`（不从 `isPhone` 推）。

**布局档位**

| 档位 | 呈现 |
|---|---|
| 手机竖屏 | 2D 与 3D 统一依次显示 HUD、正方形 Stage 和传输条。名册按钮打开共享临时对话框，2D 选人后可在框内读详情，3D 选人跟随并收起对话框回到 3D 画面；场景选车与 Display 仍在页面中展开 |
| 手机横屏（740×360、844×390） | 2D 正方形 Stage 居中占满全宽、3D 横屏铺满；外壳让出（沉浸态）、HUD 一行含地图名/时钟/双方血量与比分；2D 的传输条是最底部**全宽一行**（时间轴 + 六个动作 + 名册/折叠入口 + 时间，高约 44px）。**2D 与 3D 手机横屏名册均默认收纳（舞台优先）**：传输条上的 roster 入口（Users 图标）按需在当前会话内展开/收起左右浮层（dense 名册固定 30px 行、7 人不滚动，贴 Stage 左右边缘、不盖 HUD / 传输条），不改写持久化 `uiPrefs.showRoster` |
| 手机全屏横屏 | **同一个**几何：`己方 │ Stage │ 敌方`（2D 正方形，3D 横屏铺满），传输控件在 Stage 之下；没有常驻侧栏，⚙ 打开的是锚定在 gear 上的 Display 浮面 |
| 平板 / 桌面（含全屏） | `己方 │ Stage │ 敌方`（2D 正方形，3D 横屏铺满）；六个 primary 控件在中心列 Stage 之下，不存在「控件进左栏」的形态 |
| 名册关闭（`uiPrefs.showRoster=false`） | 两侧车道与 2D 浮层入口**整体不存在**，2D Stage 仍为居中正方形；3D 横屏填满可用中心区域，竖屏保持正方形；数据、选中、详情、跟随、相机、播放与倍速都保留 |
| 异常数据（远超 7v7） | 横向布局允许车道内滚动。2D 与 3D 竖屏均可在同一名册对话框内滚动到两队的最后一名 |

- **Recorder 视角**：己方在左、敌方在右；录像者属于 Team 2 时交换两队车道。HP 条、圆点与行边框使用己方绿／敌方红，未知视角保持中性，未识别阵营独立列在左侧。物理 `vehicle.team` 身份保持不变。
- **列宽**：2D 名册不再拥有 Grid 列——地图 Stage 恒为全宽，正方形只由纵向预算决定（名册开合不改变地图面积，`test:browser-layout` 有独立 mapShare 度量）。展开的浮层车道宽度：宽档 `min(clamp(11rem, 16vw, 15rem), 20%)`、手机横屏 `clamp(8.25rem, 17vw, 9rem)`，与 3D 的悬浮车道同一 token 契约；地图居中时浮层落在两侧空隙里，宽度受限形态才覆盖地图侧带。横条模式下战场血量位于 16px 血条内，装填轨道等宽、厚 2px，不重复显示血量百分比。2D 可切换车辆外围的血量环，环形模式隐藏装填条；一键防遮使用类型图标、车型名及血量环。类型图标按表面独立：2D `classIcons` 只影响 2D，3D 的 `classIcons3d` 默认关闭且只在 3D 面板显式开启时替换车模。昵称与车型共用轻薄半透明毛玻璃底。玩家名开关控制战场标签，3D 名字读取回放 `nickname`。
- **2D 正方形是几何约束**：边长 = `min(Stage 全宽, 纵向可用高度)`（名册浮层化后 Stage 不再被名册列压窄）。2D 的高度那一半由 `BattlePlayback` 的 `writeSquareAvailHeight()` 实测写入 `--pb-square-avail-h`：在桌面固定外壳下以滚动容器 `.app-main`（`getScrollRoot()`）的实际可视高度为基准（非桌面外壳用视口高），扣除顶部偏移（全屏为 0，否则 `--header-h`）、`--pb-viewer-reserve` 与 `BattlePlaybackPanel` 头部预留 `--pb-panel-reserve` 得到 `--pb-workspace-h`，再减 workspace 上缘偏移与上内边距、实测 persistent HUD 高度、实测传输控件高度、舞台边框、两处间距与容器下内边距；3D 的 `measurePresentationBounds()` 使用同一滚动容器高度基准（紧凑控制条高度阈值为 `<= 650px`）；这里刻意用可视容器容量而不是根元素的内容高度（那会反过来把 Stage 撑大形成自指），滚动只改变呈现位置、不改变容量。3D 横屏画布铺满中心列可用宽高，由场景 ResizeObserver 更新相机 aspect；竖屏仍为正方形。重置视图或首次适配时，相机分别用可用宽、高除以底图对应的逻辑尺寸，取较小的缩放比并居中；计算可用高度时取地图裁切盒与 Stage 内容高度的较小值。底图与 SVG 的四角完整保留，靠近上边界的车型名若在车体上方放不下，会在下方有空间时移到车体下方。录制者的下置标签从车体与菱形徽标的可见下沿留出间距；缩放或多车避让时也保留该间距。用户主动平移或缩放后仍可手动重置。2D 地图元素带的是地图自己的逻辑画框（`mapView` W/H，如 766×769，底图 / SVG / 标记共用），与 1:1 的差 < 1%，不强行拉伸。
- **手机横屏沉浸态**：`ReplayWorkspace` 在「手机形态 + 横屏 + 触屏 + 当前是 2D / 3D 且已有回放」时通过 `shared/shellChrome.ts` 的 `SHELL_CHROME_KEY` 向 `AppShell` 申请沉浸；`AppShell` 是唯一 owner，沉浸时不渲染顶栏并在根元素写 `data-shell-chrome="immersive"`，`tokens/scale.css` 据此把 `--header-block` / `--header-h` 归零，2D / 3D 的高度预算自动吃到顶栏高度（两个 pane 在沉浸态切换时显式重算预算）。转竖屏、切到非回放 capability、离开页面或 KeepAlive 停用都会释放。沉浸态的菜单入口是展开传输条的第一项（`PlaybackTransport` 经 `shellChrome.hostNav` 承载，外壳不再叠悬浮按钮）；控制条收起（3D 折叠、2D 紧凑标注）时导航仍由回放会话托管、不回退外壳，展开后菜单入口恢复；能力切走或 KeepAlive 停用才释放。2D / 3D 在能力切走或页面停用时用 `usePlaybackFullscreen().exitOwnedFullscreen()` 退出自己拥有的全屏（面板被 `v-show` / KeepAlive 缓存，不会走卸载路径）。iPhone Safari 在 2D / 3D 显示时仍由 `useForcedLandscape` 在竖屏显示旋转提示（退出动作回到赛后数据）；**Android 手机 App 不再「场景显示即锁横屏」**，见下文「Android 手机 App：自动横屏全屏」。注意：Android App 内查看器固定竖屏，上述「手机横屏沉浸态」在 App 内不再可达（物理转屏不会进入非全屏横屏），移动浏览器仍可达。
- **手机横屏名册可访问性**：playback 的手机横屏用 dense 行固定 30px、玩家名/车型双行 + 44×20 细血条，7v7 一屏完整显示且无需滚动；只有更矮或远超 7v7 的异常数据才由车道内部滚动兜底。这是“7 人一屏”明确产品要求下的密度取舍：行高低于通用 44px 触控下限，整行仍是可点击 button，命中宽度由浮层车道保证（2D 844/740/600 下 132–144px，与 3D 的 ≥132px 同契约），传输条主控件仍保持 44×44。非 dense 的触屏 compact 形态保留 64px 行高；手机横屏高度 ≤ 520px 的场景紧凑档把其行高下限设为 `--row-h`（40px），剩余高度仍由 `1fr` 均分，因此行高可能高于 40px，高度不足时列表内部滚动，昵称 / 车型 / HP 不被压扁裁切。
- **名册事实与地图可见性独立**：HP 从完整 V2 车队投影，未被发现或没有当前位置的敌车仍保留已知血量；缺失血量继续显示 `—`。
- **名册行**：共享 `PlaybackRoster`，信息为玩家 / 车型 / 当前 HP（缺精确数值时用百分比）/ 阵亡；**HP 血条内呈现当前数值或百分比**。未知血量显示 `—` 而不是 `0%`；只有相对比例证据时可显示百分比，不要求可信绝对上限。当前行模板不渲染装填轨道，装填只保留上游数据接线与战场车辆标签展示。信息不减，密度由调用方按形态给（2D 手机形态用 `compact`，其中手机横屏再传 `dense`；3D 非竖屏用 `compact`，手机横屏再传 `dense`）。dense 下行固定 30px，枪章让位，HP 数字叠在 44×20 细条内。3D 非竖屏的名册卡片高度 = 车道的 2/3（2026-11-19 用户口径：整体名册高度缩小 1/3，血条仍铺满整行）。
- **选中 ≠ 详情可见 ≠ 跟随**：选车 → `selected = 车` 且 `detailsOpen = true`；详情 × 只把 `detailsOpen` 置 false，选中（名册高亮 / 标记）、跟随、相机、时间、倍速、名册都不动；再点同一台或另一台 → 同一个详情窗重新打开 / 换内容，永远只有一个窗。2D 的名册行与场景点击打开详情；3D 名册行直接跟随，场景点击打开详情并跟随。
- **详情**：同一个 `VehicleDetailsPanel`。宽档 / 横屏是**整个战场 workspace** 顶层的可拖动浮窗（2D 宿主 `.pb-main`，3D 宿主 `.pb-root`；浮窗是宿主的直接子元素，定位、夹紧与拖动同一坐标系），可以拖到 Team 1 / Stage / Team 2 任意一栏之上；边界 = workspace 内容盒（左右 / 上内边距不算，那里是 workspace 的留白与顶部 HUD）减去受保护的传输控件。位置归 `usePlaybackDetailsPlacement.ts` 独占，不持久化；同一次打开内换车不重置用户拖过的位置，关闭后重开是新的一次。未拖过时的初始落位：点左车道 → 右侧，点右车道 → 左侧，点场景里的车 → 与它相对的一侧。手机竖屏复用 `presentation="inline"`。2D 从地图选车时详情排在传输条下方，从名册选车时详情显示在对话框内。名册可凭账号查看该帧尚无地图坐标的参战者，详情读取同一条回放轨迹，缺少的读数按未知显示。3D 详情排在传输条与名册之间。
- **全屏**：3D 场景的传输条可见且展开时使用内联入口，加载、收起、隐藏或传输条移出视口时使用画布内的浮动按钮；手机竖屏沿用浮动样式。两处入口互斥，画布部分被站点顶栏遮住时浮动入口向下避让，侧名册展开且未隐藏 UI 时浮动入口向内让开右侧名册车道，不遮挡名册首行血量。原生全屏只改变容器尺寸；`document.fullscreenElement` 是权威状态。3D 进出全屏不重建场景、不丢选中 / 跟随 / 时间；控制条档位按非全屏工作台高度判定，全屏不切换紧凑 / 宽形态。
- **iOS 伪全屏**：iPhone / iPad 的 Safari、Chrome、Edge 不把原生 Fullscreen API 当主路径。`usePlaybackFullscreen({ preferPseudo: true })` 在这些 UA 上直接给根加 `pb-pseudo-fullscreen`、写 `<html data-pb-pseudo-fullscreen>`，用 `position: fixed` + `100dvh` + 安全区覆盖可视区域；不调用 `requestFullscreen()`，也不声称隐藏 Safari 地址栏 / 工具栏。2D / 3D 回放、地图预览 2D / 3D、射击复现共用同一生命周期；进入时保存并锁定页面滚动，退出、地图 2D/3D 切换、`pagehide` 或卸载时释放自身会话。最后一个会话退出后，等 Vue 恢复布局再将文档或桌面外壳的 `.app-main` 滚回原位置。Android 与桌面仍走原生全屏。
- **3D resize 调度**：窗口 `resize` 与 `ResizeObserver` 只通知 rAF 调度器；同一帧多次通知合并为一次，取整后尺寸未变化直接跳过。有效变化仍更新相机 aspect / projection 与 `renderer.setSize`，`session.resumeSettings()` 只在有效变化时重试延迟设置。工具栏折叠 / 展开期间，水面反射和折射继续使用已有贴图尺寸，即使常规渲染帧触发更新也不重复分配。尺寸稳定约 120ms 后按最终绘制缓冲区大小刷新，画质切换仍可立即释放贴图；销毁时取消 pending rAF / timer 并断开 observer。
- **2D 工具栏折叠**：传输条右端的 chevron 按钮折叠 / 展开底部工具栏（沿用现有折叠状态 owner；模式行与传输内容在流内做高度过渡，节奏沿用 3D 的 `duration-slow × 2` / `ease-standard`，不复制其 dock 状态机；支持中途反向，Reduced Motion 直接到终态）。折叠时关闭 Display 面与标注会话，工具栏行作为抽屉从布局流移出（Stage 吃满高度，仅剩右下恢复手柄；手机竖屏保留流内 44px 手柄），全屏时导航仍由回放会话托管、外壳不出现浮动菜单，展开后菜单入口恢复；展开时按钮位于工具栏右上角，折叠后只剩这个始终可触达且固定在工具栏右端的恢复入口（`aria-expanded` / `aria-controls` 指向仍在 DOM 的折叠区域；收起动画期间该区域立即 inert，完成后清理测量高度，取消时从当前可见高度接续）；折叠与展开都不动播放时刻 / 选中 / 偏好。紧凑标注态（手机横屏 + 标注打开）整行隐藏——标注工具条接替传输行，折叠按钮随之消失（此时不存在指向被隐藏内容的 aria-expanded）。
- **2D / 3D 名册开关**均由传输条承载（全端含手机竖屏可见）。手机竖屏打开共享名册对话框：2D 点选车辆可读详情、关闭详情回到选中行；3D 点选车辆切换跟随并收起对话框；关闭名册或按 Esc 后焦点回到入口，原战场位置和播放时刻保留。手机横屏默认收起两侧名册，桌面和平板默认展开。开合状态仅在当前会话有效，不改写持久化偏好；Display 中的 `uiPrefs.showRoster` 统一控制名册入口与车道的可见性。
- **Display**：`PlaybackDisplaySurface.vue` 是 gear 锚定的配置面（不可拖动），关闭按钮统一置顶，与可拖动的 Details 语义分离。宽档 / 横屏是绝对定位浮层，优先开在传输条（`.pb-transport-slot` / `.controls`）上方、右侧空间不足向左平移、上方高度不足改用下方，按 `visualViewport` 与工作台边界夹紧并限制最大宽度；竖屏是 100% 宽的流内面（有界内部滚动且隔离滚动链），顺序由宿主自己给——2D 的 `.pb-main` 竖屏下就是文档流，3D 的 `.portrait-flow` 有显式 order 阶梯。

## Android 手机 App：自动横屏全屏（2D / 3D / 射击复现）

- **方向所有权**：`ReplayWorkspace` 在三个查看器能力（含空态、解析中）内让 `useForcedLandscape(…, { androidOrientation: 'portrait', androidActive })` 锁**竖屏**（Native Bridge `setOrientationLock('portrait')`；Manifest 未声明方向，`unspecified` 不会回竖屏）；全屏由 `MainActivity.enterFullscreen()` 锁横屏并记住竖屏锁，退出全屏（按钮 / Android Back / 系统手势）还原为竖屏。离开查看器、KeepAlive 停用、卸载时释放为 `unspecified`，其它页面与今天一致。平板、移动浏览器、桌面不锁；iPhone Safari 的 `RotatePrompt`、`AgentArmorView`、`MapPreviewPage` 不变。
- **自动进入（边沿触发）**：`ReplayWorkspace` 每次切入 2D / 3D / 射击复现（含从赛果解析、AI 复盘「在 2D 中查看」跳入）递增 `autoFullscreenToken`；查看器用 `useReplayAutoFullscreen` 在**成功就绪**时按 (token, 回放 File) 消费一次并调用 `usePlaybackFullscreen().enterFullscreen()`。成功就绪：2D = V2 dataset 为 FULL / PARTIAL 后 `BattlePlayback` 挂载；3D = 已开播且 `store.hasData` 无错误；射击复现 = 解析完成、无错误且至少一发。加载中、终态错误、被阻断、待开播都不触发（`data-pane-ready` 在终态错误时也为 true，不能当成功信号）。平台闸门只认 `forcedLandscapeDevice() === 'android-phone-app'`。
- **不再自动重入**：同一 (token, 回放) 只尝试一次，用户主动退出后不会因仍然 Ready 再进入；换回放、再次切入查看器才是新事件。退出全屏不改变播放状态（只是容器尺寸变化）。全屏 API 被拒绝 / 方向请求失败时静默回退：保持竖屏可用，手动全屏按钮照常，不重试。
- **射击复现全屏**：`ReplayShotsPane` 接入同一套 `usePlaybackFullscreen` + `SceneFullscreenButton`，目标是面板根，筛选 / 选中 / 详情状态跨全屏保持。全屏期间没有查看器切换入口（全屏目标是查看器根，不含 Tab 栏）。
- **为什么需要原生配置**：Gecko 的 `full-screen-api.allow-trusted-requests-only` 默认 true，只接受用户输入事件内的 `requestFullscreen()`，解析完成后的异步自动进入必被拒绝。`GeckoRuntimeConfig` 经 `GeckoRuntimeSettings.Builder.configFilePath` 写入 `prefs: full-screen-api.allow-trusted-requests-only: false`（Gecko 文档：release 构建也可强制读取），全屏仍由 Gecko 唯一持有（`document.fullscreenElement` → `onFullScreen` → `FullscreenOrientation`）。`enterFullscreen()` resolve 真实结果（成功才 true，迟到完成会立刻退出），`useReplayAutoFullscreen().result` 可观察 entered / failed，不重试。
- **真机门槛**：该 pref 是否被本 GeckoView 版本接受、自动进入是否真的成功，无 `adb` 无法验证；失败时退化为手动全屏。

## 炮塔与主炮部件

版本资产的 `tank/{id}.json` 配置以 `turret_node` / `gun_node` 提供客户端节点号。装甲查看、版本装甲对比、射击复现和 3D 回放都按此编号匹配，两份 GLB 可以有不同的节点顺序。节点缺失、重复、配置无法唯一解析或缺少视觉几何时报告车型与配置。旧包须用同版本 `models.pb` 刷新。

`model_has_turret=false` 来自客户端固定战斗室标记。碰撞场景缺少对应批次时记录诊断，并保留能确认的装甲板。射击复现按同一配置选择炮管和炮闩原点。射击列表和事件流在本地解析后即可查看。从任一入口打开 3D 时等待本场挂载配置查询完成，再保存当前射击和相邻射击的配置。单车配置请求超过 20 秒时记录该车的加载错误，无法确认的配置由查看器报告。无目标的射击同时用已确认的射手配置打开查看器和选择射手弹药。弹种编号只在该配置的弹表内匹配。手动切换车型时，查看器清除被切换一侧的旧配置，并在复现链接中以 `top` 显式选择新车顶配，刷新和重试时沿用该选择。切换射手也清除旧弹种下标，使用所选配置的弹表和模型。

## 稳定边界

- Playback 2D/3D 共用 `usePlaybackPhoneForm()` / `PLAYBACK_MOBILE_QUERY`：844×390 coarse 手机横屏仍用 compact transport 与二级面板；3D CSS 由根 `.phone-form` 驱动，不单凭宽度切回 tablet。真正平板保留 tablet。共享 `usePlaybackFullscreen` 只在当前 target 拥有 `document.fullscreenElement`（或自身绑定 `pb-pseudo-fullscreen`）时报告全屏；另一个 keep-alive 面板不冒认或退出别人的全屏。iOS 上所有现有全屏入口都传入 `preferPseudo: true`，由同一 composable 直接进入应用内伪全屏。场景宿主的全屏入口统一由 `SceneFullscreenButton` / `usePlaybackFullscreen` 提供：地图预览、装甲等宿主使用根元素右上角的浮动按钮；Replay 2D/3D 手机横屏把入口内联进传输条；2D 手机横屏的 compact annotation 把同一个按钮移到标注工具条右侧（DOM 中仍只有一个入口，关闭标注后回到传输条）。2D/3D 手机竖屏用右上浮动入口（名册在传输条下方，不遮挡），2D/3D 隐藏全部 UI 时显示右上浮动入口，恢复控件让开其命中区。Replay 3D 的距离滑条 `SceneDistanceSlider` 在手机横屏固定在右侧名册车道左侧、传输条上方，使用竖向大轨道（轨道 160–260px、拇指 ≥26px、命中区 ≥40px；标签横排避免加宽右侧通道；2026-11-29 用户裁定优先可精调与右手可达，不再压成 ≤64px 紧凑单行）；Map Preview 3D 仍用竖向布局停在全屏按钮下方。滑条仅手机横屏显示——判据与布局同一 `usePlaybackPortraitViewport`；free/top 可用，Follow/Recorder 隐藏；值由场景 `cameraDistanceState()` 从相机真实状态反推，`setCameraDistance()` 只改真实相机位置/OrbitControls 半径，FOV 不变、无第二套倍率状态。landscape orientation 尝试只属于 phone 的自身全屏。
- 3D 与 2D 统一名册交互契约：手机竖屏通过共享临时名册对话框打开，手机横屏默认收纳、传输条一键展开/收起，桌面和平板默认两侧常驻车道（见上表）。`uiPrefs.showRoster` 是唯一的持久化总开关，隐藏不能清空名册、selection、follow 或播放时刻；传输条开合仅维护会话态，不改写 `uiPrefs.showRoster`。
- `Replay3DPane` 独占 selected vehicle；`Replay3DPane` 同时独占 3D drawing 的 history/tool/color/width/visibility，`playbackScene` 只拥有 pointer/touch ownership、surface/ground picking、draft 与 GPU geometry；annotation 以 semantic XZ 为 canonical（scene 在边界做 x 取负）；3D 点可携带 optional session-local `surfaceY` / `surfaceN`，只用于 selected-surface projection / 倾斜截面，不持久化、不进入 2D。`onAnnotationCommit` / `onAnnotationErase` 每次 gesture 最多各一次；工具关闭 / 换场 / 组件销毁都会取消未提交 draft 并恢复 OrbitControls。场景 raycast 执行选择、打开共享 `VehicleDetailsPanel.vue` 并跟随；3D roster 行选择并跟随。`store.cam` 取 `free` / `top` / `follow` / `recorder`，recorder 下点车只选中不跟随：Follow 没有相机档位，只由点击车辆或 roster 进入；`top`（固定）是持续的总览模式（OrbitControls 绕**地图中心**旋转/缩放，selection 保持不变）；控制条的 `俯视` 按钮是一次性回到俯视机位的动作，完成后是 Free。切换 capability 打开 2D/3D/射击/AI 时自动把当前视窗垂直居中（3D 先居中 lazy loading 外壳，真实视窗就绪且位置变化时再定位一次；其他能力在就绪后定位一次；切走或等待期间用户主动指针/滚轮交互即撤销）。2D / 3D 共用 canonical evidence；3D 在 canonical 就绪前保留场景身份 / 权威 HP / 阵亡基础子集，就绪后按账号增强统计、日志与装备状态（见文末 canonical parity），不伪造缺失伤害统计；详情开关不重建场景或重新解析。（`selected` 与 `followed` 是独立状态；3D 行点击选择并跟随，场景点击选择、打开详情并跟随。）

- Free 相机低于当前渲染地形三角面时会被地形约束托起；其绝对 Y 硬上限与 Top 总览的默认高度相同。缺少有效高度场或位于覆盖范围外时不施加地面约束。移动端触屏相机契约由宿主经 `sceneApi.setMobileTouch()` 下发：Free 单指=贴地平移、Fixed 单指=OrbitControls 左键式旋转、**双指不承担任何相机控制**（取消 look/pinch 意图分类，OrbitControls 双指 DOLLY_PAN 关闭）；桌面鼠标/键盘/滚轮行为不变。
- 多文件选择、当前 battle 选择和 capability 切换都由 Workspace facade 协调；session 以 `selectionRevision` 与 `sourceId`（`r{文件序号}`）作为唯一 identity。
- 场次选择器（数据模式在 `ReplayPage` 工具栏、三个单场能力在面板上方）只展示选项并调用 Workspace 的 `selectBattle(sourceId)`；权威 `currentBattleId` 仍由 `useReplaySession` 持有。用户 tab 命令先更新 Workspace capability，再通过注入的 `navigate(view)` 写入 URL；外部 URL 只通过 `initialCapability` 初始化/同步 Workspace，避免 router 与 tab watcher 互相回写。四种能力对匿名、普通登录用户与管理员永久可见，`wotbtools-admin` 不改变能力集合；匿名直达 `?view=agent-replay|agent-events|agent-shots` 保持目标能力，个人回放由能力层显示登录门禁，已验证的官方示例可匿名进入。
- AI 复盘是**正式能力**（普通用户可见，未登录由 AuthGate 引导登录）：联网能力先经 `useFeatureGate` 判定，离线/unknown/degraded/service-unavailable 先给 connectivity 提示，绝不启动登录；在线且未登录沿用 native/browser auth。可用深链挂载 AI 面板（`AiReviewWorkspacePane.vue` → `AiReviewPanel.vue`），受登录门控与客户端投影可用性约束。切换 capability 不重新分析数据模式的结果。
- 射击分析默认选择录像者（「我的射击」），汇总与列表仅统计当前射击者；「全部玩家」及其他玩家是可选筛选。录像者依次使用 shot facet 的 `author_eid`、playback meta、名册 `is_author`、逐发 `is_author`，不按昵称猜测。自己没有记录时保留诚实空态，并提供查看全部玩家入口。
- 射击条目与详情突出双方车型及类型符号，昵称作为次要身份信息。车型名优先使用 playback roster，缺失时从已有本地 tankopedia 补全；名字解析不调用远程资产服务。`utils/shotPresentation.js` 是车型呈现与记录结果徽标的共享 owner，不重算伤害或击穿。
- 命中结果徽标与 3D 射击复现头部共用 `utils/shotResultClass.js`：`game_hit_result=4` 的语义未定，统一显示「结果未定（4）」，不映射跳弹/履带/击穿；`0/255` 显示结果未知；作者 `hit_flags` 位图优先。解析层给出 `quality.target_dead`（开火前受击方已死亡）时，射击按未命中处理并在质量提示中标注「残骸命中」。
- 3D 射击复现的 hash6 解码盒只取坦克数据里的客户端 `collision_boxes`（Parameters YAML 的部件代理盒，也是服务器量化框）；盒缺失时设置 `__segBoxMissing` 并在统一判定入口阻断（world 初始化、时间轴重判、换弹都覆盖，清除旧结果；普通相机点击不受影响），同时在常显 `#shot-replay-error` 错误条展示原因（不进入 debug details/隐藏面板），**不从 collision.glb 的装甲网格自算 AABB**——网格 AABB 与客户端量化框不是同一份数据。
- 「查看弹着点 / 世界视图」切换（`installViewSwitch`）：查看弹着点**每次点击都重新吸附**（拖动后再点不再是空操作）——目标取弹着点证据优先级 DecodeShotSegment P1 > 弹着点标注 > 几何射线求交 > 射线投影兜底（保证镜头-目标轴始终沿弹道来向、目标距镜头 15 m，与 `browser-armor-shot-readiness` 门禁口径一致）；世界视图恢复进入弹着点视角前的机位（重复吸附不覆盖该快照）。命中弹默认场景**无任何场景标注**：弹道弦/发射点/速度向量/服务器终点维持 MISS 结果才显示，红色弹着点标记、DecodeShotSegment P1/P2 段校验标记、炮闩/基准点等仅 debug 模式可见，移动方向标注（行进箭头 + tick 路径）已删除。
- 无主装甲门禁（`require_primary`）命中时 `penetration.js` 返回 `blocked_no_primary`，结果卡同步禁用概率链与满伤回填：保持 BLOCKED/0%，不会重新显示「可能击穿」或满伤；续飞路径同样传递该标记。
- 射击面板按容器宽度使用 Master–Detail（expanded 常驻详情 / medium 有界双栏 / compact 模态详情）；全端点击射击行统一先打开详情面板，并在可复现行的行尾与详情面板内均提供明确的 3D 装甲查看器入口（全端共用同一射击者下拉，不重复渲染分段开关）。窄屏详情经 `<Teleport to="body">` 脱离工作台局部层叠上下文（全屏时保留在全屏子树内），扣除顶栏与上下安全区，并在切走或 KeepAlive 停用时关闭，同时保留焦点约束与关闭后焦点恢复。expanded / medium 双栏下详情卡 `position: sticky` 吸附在应用顶栏之下（按 `--scrollport-height` 封顶 + 内部滚动），列表滚到很深时详情卡保持可见。命中弹「在装甲查看器里打开」通过既有本地交接通道只保存当前筛选内可检查的命中弹，保留原始索引与时间，随后经注入的 `navigate` 打开装甲页。
- 装甲页逐发导航复用 `scene/agentData.ts` 的 `shotViewerQuery` 和 Router：上一发 / 下一发保持当前命中快照，返回恢复列表。相同页面 query 更新时先销毁旧场景再重建 DOM 契约；迟到的 snapshot、模型加载、计时器和状态回调不能覆盖下一发。页面顶部展示双方车型、记录时间、结果和伤害；模拟参数与记录结果明确分开，技术证据默认折叠。
- AI/Playback 详细接口与回放管线以以下文档为准，不在本索引重复维护：
  - [`docs/architecture/ai-review.md`](../architecture/ai-review.md)
  - [`docs/features/team-ai-review.md`](../features/team-ai-review.md)
  - [`docs/features/battle-playback.md`](../features/battle-playback.md)
  - [`docs/architecture/replay-pipeline.md`](../architecture/replay-pipeline.md)

若上述实现路径或 owner 发生变化，先更新本索引与 [`docs/frontend/architecture.md`](architecture.md)，再更新目录级硬规则。

## 匿名访问

服务器没有 parser：解析、汇总、导出与 2D 回放全部在本机进行，工作台挂载即可用、不等登录、没有登录门禁，也不发出任何回放相关的后端请求。个人回放的 3D、射击分析 / 复现以及 AI 复盘、名人堂等写操作需要登录；官方示例只对 3D/射击放行。登录用户的 3D 自动播放偏好由 Profile 页「回放设置」控制，按 Keycloak sub 存本机 localStorage；无存储值 / `'1'` 为开启，`'0'` 为关闭。匿名或无 sub 没有 Profile 偏好可读，默认自动开始，也不回退到全局 key。

- Android pending 字节通过固定的同源 LocalRuntimeServer resource（`http://127.0.0.1:21653/__native/replay-pending`）读取；header 校验 pending identity，响应不缓存。fetch/blob 失败复用 Replay 错误区与重试，不分析、不 ACK。
- Android pending replay 在工作台挂载后消费；ACK 边界是「本机分析已完成」（`analyze()` 返回 `{ completed: true }`，无论有没有有效场次）；回放引擎装载失败返回 `{ completed: false, reason: 'ENGINE_UNAVAILABLE' }`，Native pending 原样保留可重试（见 [`docs/android/replay-intent.md`](../android/replay-intent.md)）。

## 能力访问策略

Replay Workspace 有四个公开可发现的能力标签：赛后数据、回放（统一面板内 2D/3D 切换 + 可开关事件流）、射击分析、AI 复盘。匿名用户可使用 Data 与 2D Playback；同一「回放」标签内，个人回放的 3D Playback、Event Stream（信息流）与 Shot Analysis / Reconstruction 需要登录，已验证官方示例也允许匿名使用这三项。AI Review 始终需要登录，包括官方示例。`wotbtools-admin` 不改变 Replay Workspace 能力。Profile 页「回放设置」的 3D 自动播放开关只影响进入 3D 后是否自动开始（默认开启，按用户 sub 隔离；匿名 / 无 sub 没有开关，默认自动开始），不改变上面的访问矩阵。3D 自动开始只跳过「待开播」卡片，不改变登录与连通性门禁：离线、WebGL 不可用或存在 blockedReason 时仍按原门禁呈现。

`ReplayCapabilityAuthGate.vue` 复用 `EmptyState` 与登录按钮：匿名使用个人回放时不挂载 `Replay3DPane` / `ReplayEventStreamPane` / `ReplayShotsPane`，不启动对应解析、场景或远端资产加载；已验证的官方示例可按需挂载这三个 pane，3D 仍受连通性门禁约束。普通选择、追加、清空或 Android 导入会撤销示例资格。登录分别以 `agent-replay` / `agent-events` / `agent-shots` 为返回目的地。登出卸载不具备示例资格的受限 pane，但不清空 Workspace 的 replay selection/session。AI 保留自己的 projection/error lifecycle，全部匿名选择均不构建投影，登录返回 `ai-review`。

装甲查看器 `agent-armor` 保持独立页面，且**匿名可用**：登录用户或匿名官方示例用户可从 shots 选择命中弹并打开复现场景；普通用户从 Tankopedia 详情入口卡（对全员开放）进入；匿名深链由 `ViewHost` 直接挂载装甲页面，不做登录拦截。场景 query（`tank/shooter/config/scfg/shell/shot/world/heatmap/az/h/d/…`）原样保留。登录门禁不会主动清空 selection；浏览器 OIDC 整页跳转受现有 session 持久化能力限制，回放字节不持久化。

## 本地优先能力边界

`app/featureCapabilities.ts` 是唯一连通性能力模型；组件消费 `useFeatureGate()`，不自行读 `navigator.onLine`。连通性与登录是**两条独立门禁**：ONLINE_REQUIRED 能力在非-online 时连挂载都不做，登录门禁只决定「已连通但未登录」时的引导。连通性首次检测完成前（`availability().pending`）只 fail-closed、不下结论：不显示任何 connectivity 提示，也不落到登录门禁；检测完成后按真实结论（含仍为 UNKNOWN）渲染。

| 能力 | 运行要求 | 离线行为 |
|---|---|---|
| `data`：导入、Rust/WASM 解析、Result、deterministic Rating、session state | LOCAL | 文件、结果与选择照常使用，不请求业务 HTTP |
| `playback`：2D、底图、标记 | LOCAL | 本机解析，底图和标记随 bundle 提供 |
| `shots`：射击列表、检视、弹种、俯仰锚定 | LOCAL +（登录或已验证官方示例） | 本机解析；弹种表与搭载输入取资产包（`/data/shellKinds.json` 与 `tank/{id}.json`）；匿名个人回放由 `ReplayCapabilityAuthGate.vue` 引导登录 |
| `3d`：远端场景/GLB | ONLINE_REQUIRED +（登录或已验证官方示例） | tab 保留；官方示例也受连通性门禁约束；连通性提示优先于登录门禁，不挂载 remote loader。默认进入 3D 时自动开始；登录用户可在 Profile 关闭，关闭后保留待开播 |
| `ai`：AI 复盘 | ONLINE_REQUIRED + auth | connectivity 先于登录与请求；联网恢复不自动提交 |
| HoF/remote Profile/Admin users | ONLINE_REQUIRED | 入口保留；mount、读写、确认后的动作都经过同一门禁 |

Android 与 Web 共用工作台、Router 和唯一 `useReplaySession`。外部 replay pending 导入在同一工作台选择文件并本机分析后 ACK；解析引擎失败保留 pending 供重试，不自动发起 AI、3D 或上传。

断网不清空 replay、Result、Rating、native cached session 或本地检视。3D 断网销毁当前场景以作废在途 asset session（沿用场景 generation，不创建另一套 cancellation）；selection 仍属于工作台。用户停留在阻断的 3D 时，重连后若未被 Profile 偏好关闭，场景重建（或 pane 首次挂载）会按同一 one-shot guard 自动恢复一次解析 / 拉资产并播放；偏好关闭时只恢复 controller 与待开播面板一次，沿用先选画质、明确 Start 后才解析/拉资产。后台重连不新建第二套场景，也不并发重复解析。AI 流沿用既有 AbortController 取消，断网取消不再发送 cancel HTTP；重连只恢复能力，不提交复盘。HoF 只在 availability 从不可用恢复可用时加载当前榜单一次，业务错误仍由明确重试处理。

射击检视的搭载输入与弹种表运行期直读资产包——`fetchShotTankData` 对 `tank/{id}.json` 做 config 顺序 + `pitch_limits` + `shell_global_ids` 的紧凑投影，弹种表取 `/data/shellKinds.json`（与上游 tanks.pb 同批刷新，经 manifest sha256 差分发布）。资产源未配置或请求失败时按降级语义继续（pitch 如实降级、弹种走槽位/id 兜底）；**列表发布不被资产请求挂起阻塞**：弹种表与解析并行、到位后经响应式视图原地补齐；俯仰锚定是解析期入参，采用**有界等待**（1.5s 到期用已到的部分表继续，单个请求挂起不拖死列表）。装甲查看器跳转属于联网 3D 动作，由装甲页面自身承载（匿名可用，无需登录）。

`pnpm run test:browser-interaction` 包含真实 WASM offline scenario：冷启动/重启、fixture 手动导入/Result/Rating/2D/射击、AI/HoF/3D/Profile 深链、重连/断网与 local state 保持，并在网络边界记录和拒绝业务 HTTP（应为零）。这是自动运行门禁；3D 画面和 Android provider 真机验证仍由人工完成。

Playback 布局有两条**真实浏览器门禁**（jsdom / happy-dom 没有布局引擎，几何断言只能在这里判定）：

- `pnpm run test:browser-layout`（`frontend/scripts/browser-playback-layout.mjs`）：几何夹具按生产顺序加载**生产样式表**（`tokens/scale.css` → `playback-shared.css` → `playback-mobile.css` → `playback-workspace.css`，只把 `:fullscreen` 换成根类标记），并用脚本**合成**生产由 JS 写入的容量变量（`--pb-workspace-h` / `--pb-square-avail-h`，按与 `writeSquareAvailHeight()` 相同的口径算）。夹具自己的控件盒（`.pb-controls` / `.pb-btn`）是独立的小尺寸替身，因此这里锁的是宏几何，中心栈与控件尺寸由 `test:browser-interaction` 用真实组件覆盖。视口用 CDP `Emulation.setDeviceMetricsOverride` 而不是 `--window-size`（headless 窗口最小宽 500px，`390×844` 会被静默放大），并断言页面实测视口与请求一致。
- `pnpm run test:browser-interaction`：真实应用。`ws2d-*` 场景挂载生产 `BattlePlayback`（`playback-controls.html?players=7&recorder=1|2`；手机横屏场景带 `shell=immersive` 复现外壳让出，并断言地图边长下限——740×360 ≥260、667×375 ≥270、844×390 ≥290，HUD ≤36px、传输条一行全宽；§roster-overlay：先锁名册浮层默认态（手机横屏收纳、桌面 / 平板展开），§5 遮挡在收纳态测量后再展开浮层继续名册断言，浮层车道不得越过地图中心；`pb-collapse-*` 场景（844×390 / 740×360 / 600×320 横屏、375×812 冬季、390×844 竖屏、1280×900 桌面 / 全屏 / 冬季）驱动真实名册开合与工具栏折叠：浮层开合不改变地图正方形与 mapShare、不盖传输控件、选中名册行 / +5s / 播放继续正确，折叠后恢复入口命中测试命中自身，冬季场景另锁场景根不透明与时间文字对比度；真实应用场景 `multifile-workspace-playback` 另验沉浸态隐藏 / 恢复外壳；`pb-shellnav-600x320` 挂载含真实 AppShell 的生产应用（realReplay fixture，仅 auth 边界替身），锁定沉浸态导航所有权交接——传输条展开承载唯一可见导航入口、折叠后 navCount 0 且外壳 fallback（.immersive-nav）不出现、恢复后入口回到传输条，并实测 600×320 全控件命中 / 无重叠 / 无溢出），`roster-geometry-*` 场景驱动真实 `Replay3DPane`，覆盖 375×812、390×844、740×360、844×390（含全屏与录像者在 Team 2）、1024×460、1024×768、1366×1024、1600×900、1792×922（全屏）：竖屏纵向流、横屏三段式、2D 正方形 / 3D 横屏填满与竖屏正方形、Recorder 视角左右、车道不滚动、行信息完整且 HP 文字位于血条内、主控件一行且顺序不变、HUD↔Stage↔Transport 间距紧凑、Display 从 gear 打开并夹在 workspace 内（竖屏必须是紧跟传输控件的流内面）、详情浮窗挂在 workspace 上并能拖过三栏且不压传输控件、连点 Team 2 更新同一个窗且位置不动、× 不清选中、名册关闭 / 打开保留状态、3D 全屏不重建场景。

`ws2d-fit-*` 用同一份 7v7 回放比较实际底图、SVG 四角和地图裁切盒，记录扣除常驻遮挡后的战场面积。`ws2d-fullscreen-clock-*` 从暂停帧进入全屏，覆盖原生成功、拒绝、API 缺失、超时和迟到成功，验证退出后的焦点与滚动锁。原生场景还检查切到 2× 后退出全屏能继续播放。

### Playback 流体几何与控件

3D 回放控制条在手机横屏与高度 ≤ 700px 的工作台保留两行：镜头 / GLB / Drawing 工具行独占一行、时间轴与主按钮合在下一行；镜头与 GLB 始终在工具栏、不收进「显示」面板，绘制期间工具条占时间轴的位置。工具栏右侧支持收起／展开，默认展开（3D；2D 的折叠入口在传输条右端，见上「2D 工具栏折叠」）。收起时 controls 作为抽屉从 docked 布局流移出、Stage 吃满高度，仅保留右下恢复手柄；全屏收起态导航仍由回放会话托管、不出现外壳浮动按钮，展开后菜单入口恢复；播放继续，进度、倍速、选车和相机保持；切换文件恢复展开（3D），全屏和视口变化保留状态。此开关独立于“隐藏全部 UI”。Drawing 打开时收起 controls 会同时关闭 drawing 并取消未提交草稿；打开 Display / 隐藏全部 UI / 切换能力同样关闭 drawing。窄容器（workspace inline-size < 640px，如 600×320 沉浸态 + 真实 Shell 导航托管）传输条时钟让位给紧凑 HUD 中心列的同一时钟（pb-hud-time，可触达替代），时间轴下限同步 120 → 96px——导航 + 九控件 + 时间轴 + 折叠入口的 min-content 在该宽度超出行宽，不收缩时钟会溢出视口并与折叠按钮重叠（真实 Shell 场景 pb-shellnav-600x320 锁定此契约）。

2D/3D 共用 primary composition `-5 / Play-Pause / +5 / current speed / Fullscreen / Display`。速度选项按需展开；六个控件都保留自身触控目标。HUD、Stage 与 Transport 形成一个紧凑的中央栈。2D Stage 保持正方形；3D canvas 横屏填满可用中央宽高、竖屏保持正方形。横向名册将录像者友军排在左侧、敌军排在右侧（手机横屏默认收纳、传输条一键展开）。竖屏的 2D 与 3D 名册均由传输条打开共享临时对话框。名册宽度在工作台相对范围内有界增长。视口容量与实测 persistent HUD/Transport 高度决定 Stage 容量；滚动、选择和展示切换不重建 renderer、不重新解析回放、不重新加载资产。

3D 性能设置是标题栏锚定的非模态下拉面。全屏时改用当前回放根内的入口和宿主。加载就绪或传输条滚动造成设置入口切换时，已打开的面板跟随当前入口定位，保留草稿，按 Esc 关闭后焦点回到当前入口。手机面板内部滚动，有浮动全屏入口时为它留出触控区域。加载进度与资产降级反馈均位于画布内，设置开合、资产提示出现或关闭均不改变画布尺寸。

Display 是锚定在 Gear 上、不可拖动的工作台面；空间允许时在 Gear 上方，并夹在工作台内；竖屏使用全宽内联面、有界滚动，由宿主排序（2D `.pb-main` 跟随文档流，3D `.portrait-flow` 有明确顺序阶梯）。Details 仍是独立的可拖动上下文面。Persistent HUD 共享地图/时间、HP/比分与紧凑基地元数据；瞬态 kill feed 有界且不参与高度测量。

真实浏览器矩阵还覆盖 1792×922 全屏，并检查最大 2D 正方形容量、3D 横屏填满/竖屏正方形、紧凑栈间距、流体名册边界、primary DOM/x 顺序、Display 锚定与竖屏 Display 顺序。`test:browser-layout` 另有 roster-open 场景（pc / tablet / 844×390 手机横屏）锁浮层车道 token、地图正方形不随名册开合变化与 mapShare 独立度量。740×360 重新选择 replay 文件使用原生 touch；不添加 synthetic click。回放列表移除按钮上的拖动是滚动手势，不触发移除；一次 tap 只点击一次，清除 pending replay 仍会在加载新文件前中止其解析。

| 几何职责 | 负责方 |
|---|---|
| 共享列、流体名册边界、renderer 专属 Stage 容量、中央栈 | `playback-workspace.css` |
| 手机竖屏流 | `playback-mobile.css` |
| 3D 竖屏顺序阶梯、3D 场景/HUD 呈现（手机横屏贴边、滑条/FPS 落位在共享表） | `Replay3DPane.vue` scoped rules + `playback-workspace.css` |
| 工作台高度 | 2D `BattlePlayback.writeSquareAvailHeight()`；3D viewport token 来自 pane |
| Stage 预算（HUD + Transport + 间距） | 2D 用 `BattlePlayback.writeSquareAvailHeight()`；3D 用 grid rows `auto minmax(0,1fr) auto` |
| 主控件与速度展开 | `PlaybackTransport.vue` |
| 常驻 HUD 与紧凑基地 | `BattlePlaybackHud.vue` / `BaseStatusBar.vue` |
| Display 锚定与工作台边界 | `PlaybackDisplaySurface.vue` |
| Details 拖动放置 | 既有 `usePlaybackDetailsPlacement` |
| 全屏生命周期 / replay 选择 | 既有 fullscreen composable / ReplayWorkspace |

3D 视觉验收仍需人工完成：检查 740×360、844×390 全屏、1600×900 与 1792×922 全屏下的战场突出度、紧凑 HUD/Transport 与舒适的 Display 呈现。浏览器几何与交互检查只建立布局/状态不变量，不证明 GPU/材质外观。

### 3D Details canonical parity

`useReplayWorkspace.playbackSession` 持有当前 File 的 scene 与 canonical 投影。2D、3D 和事件流共用稳定的 `getState(file)` 状态句柄，同一文件的消费者复用在途任务与完成结果。切场、清空与工作台销毁会撤销旧任务，清除重数据及缓存的 Promise。原始 File 和战绩列表仍由批次管理，跨场回看时重新解析。

首次进入 2D 或启动 3D 时才加载；原始 Playback 经既有 Worker 入口只解析一次。`loadScene` 仅等待 raw 数据，3D 立即进入场景资产与建场流程，不等 canonical。session 后台启动 `parseLocalPlayback(file, { playback })`，复用 raw 数据投影 canonical dataset / overview；2D 可以等待 `loadCanonical`。canonical 后到时更新稳定的响应式 state，已打开的 3D Details 自动增强，不要求重新点击车辆或重建场景。canonical 失败只留下基础详情，2D 显示自己的错误；不阻塞 3D。

切换 renderer、布局、Details 时沿用当前 File 的结果。`invalidateCanonical` 和 `invalidateScene` 可分别重试失败的一侧；`invalidate` 撤下两种结果。3D 通过 `loadScene(file, { signal, observer })` 撤销自己的等待。仍有事件流等其他消费者时，底层 scene 解析继续。最后一个消费者离开时撤销该 scene 请求；独立使用同一解析 Worker 的录像者镜头请求可继续完成。

canonical Worker 由各工作台独占，切场时终止在途投影，工作台销毁时终止空闲实例。读取中的 Blob 可能稍后才完成，旧任务在投递前重新检查取消状态。Worker 无法创建或投递时可退回本地解析；业务错误、崩溃、反序列化失败、120 秒未回包均结束该请求，由显式重试恢复。

场景名册保留 `accountId` / `tankId`；选择动作仍以 3D `eid` 为键，详情按账号匹配 track。查询时间为 `store.time - clock.startRaw`，不能用 render-grid 的 `startTime` 代替 AI-derived origin；rich Details 不以 reload telemetry 是否存在为前提。

共享 `VehicleDetailsPanel` / `V2VehicleInspector` 展示肖像、最后已知位置时间、血量与生命状态、已记录伤害 / 承伤 / 击杀、最近伤害日志、装备 / 物资 / 消耗品及状态。已记录伤害优先读取该车 `damageDealtSamples` 中当前时刻已出现的累计广播；当前仅录像者 Avatar prop10 有此证据，其 eid 与车辆 eid 不同，归属由录像者账号确定。旧数据或其他玩家仍累计可靠归属的掉血；累计广播不与掉血重复相加，也不回填结算总伤害。日志标注由两种 renderer 共用 `detailsDamageLogAtV2`，事件时刻未覆盖的攻击者保持来源未知；累计广播没有目标身份，不凭总量补造日志。缺少 canonical 数据、时钟起点或账号匹配时不造 0；仅保留场景已有的基础详情。场景加载代数与肖像 generation guard 防止迟到数据和肖像串场。

## Shared batch selection / single-battle capabilities

`data` 是 batch capability；`playback` / `3d` / `events` / `shots` / `ai` 是共享 batch selection 之上的 single-battle capabilities。

普通选择走 `onFilesUpdate`：空列表 → 清空；已有回放 → `changeFiles(next)`；否则 `updateFiles(next)` + `analyze()`。这是显式命令，不是 watcher，Demo 与 Android pending 各自负责自己的那一次加载。基础加载不启动 3D renderer，也不启动 AI：3D 的画质选择与 Start、AI 的明确 Analyze 动作保持不变。结果提交时，当前场次取 `ReplayResult.battles` 的第一场有效 battle，单文件在结果提交前已可由 `r0` 派生目标文件。

当前场次的身份是 File（`useReplaySession.currentBattleFile`），`currentBattleId` 由它在 `files` 中的位置派生，写入时再解析回 File，因此只有一份状态。`sourceId = r{original sourceIndex}`；`rN → files[N]`。Sparse source IDs 是有意设计：失败首文件后可以从 `r1` 开始，重复文件后可以出现 `r0,r2`。不得按成功场次数重新编号。BattlePicker 仅列 finalized battles，切场始终使用对应原始 File。

集合增删走 `changeFiles`：不清 `resp`、不动当前 File，首批按文件名排序，之后新文件追加到尾部（`rN` 与屏幕上的结果在后台加载期间保持对应），已有文件保持原实例，重复添加同一文件只提示。`parsedByFile` 按 File 缓存解析结果，只解析新文件；移除是同步重算，没有 await 窗口；显式重试才放弃失败项。连续添加放弃上一轮并以累积 `files` 重跑。移除当前文件时落到同位置的下一场，末位取前一场，且落点先于 `files` 写入，`currentTargetFile` 的 sync 观察者只看到一次真实换场。结果与 `files` 始终对齐：移除时若还有未解析文件，先在同一 tick 用连续的已解析前缀重算；后台加载中引擎失败时保留已解析完的新文件，退回其余文件并重算，`files`、结果与导出始终来自同一份选择；只剩无效回放时进入 Failure。后台加载不显示恢复面板，取消只属于首批加载。取消首批加载回到 Empty，能力切换不重新解析。追加后「第 N 场」的编号可能变化，内容不变。赛后数据切到汇总不改变当前场次。

数据汇总有至少两场已解析回放时，场次列表按录像者车型、地图、最低伤害和早亡时间筛选，可按录像者伤害或存活时长排序。早亡只匹配结算明确未存活、存活秒数在阈值以内的单命场次。车型和地图按标识筛选，缺值显示为未知，缺值在排序中置后。列表条件只改变场次显示。

「查看关键时刻」通过同一场次的 File 打开 2D。播放器使用已就绪数据集中录像者的相对死亡时刻，校验时间落在可播放范围后暂停在该处。多个可靠死亡事件定位首次死亡。身份、事件或时钟不足时显示原因，仍可播放时可以选择「从头打开」。切场或文件集合变化使旧跳转失效。返回批次或从浏览器后退恢复汇总、筛选、排序、滚动和焦点，已选场次沿用同一 File。

AI 仅为当前 File 构建一场的投影，切场撤销旧 review 并清空旧结果；投影与流的 generation 隔离迟到结果。Shots 使用同一个 target/picker，不持有另一份 batch selection。
