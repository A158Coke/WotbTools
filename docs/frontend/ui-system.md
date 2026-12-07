# 前端 UI 系统（当前实现索引）

本文档是前端 UI 约定的 canonical 入口。具体 token 数值与页面规则以当前 CSS 和 `docs/DEVELOPER_GUIDE.md` 为准；本文件不复制页面级设计稿。

## 设计语言

- 设计规则（颜色、字号、间距、圆角、层级、组件、选择控件、状态、文案）的 canonical 是 Design Contract [`design-language.md`](design-language.md)，规则用稳定 ID（`DC-*`）引用；本文件只记录实现位置与不变量。
- 设计语言 token：`frontend/src/styles/tokens/scale.css`（刻度，并声明 `@layer` 顺序）与 `frontend/src/styles/tokens/color.css`（四季主题的语义色与氛围插槽）。`data-theme` 由 profile 派生：春 / 夏 / 秋 → `dark`、冬 → `light`。
- `frontend/src/styles/tokens.css` 是 deprecated 的旧 token 与 layout class 层，仅为保持现有视觉；新代码不得引用其中的旧 token；颜色类旧变量全部投影到当前主题的语义 token。
- `pnpm run lint:css`（stylelint，CI 必过）强制执行设计语言；`frontend/stylelint.legacy.json` 是旧文件的忽略名单，只减不增。
- 设计语言组件（`frontend/src/components/`，均只用语义 token）：`AppButton`（Button）· `SegmentedControl` · `ShowcaseHero`（完整 / 紧凑分区主视觉）· `EmptyState` · `Banner` · `MenuButton`（Menu：方向键 / Esc / 外部点击关闭）· `BattlePicker`（SearchSelect 单选：超过 6 项显示搜索，属于 DC-SEL-05 的提前搜索；手机为底部 sheet）· `StatStrip`（Stat）· `PlayerCardList`（DataTable 的手机卡片形态） · `FilterChips`（手机筛选入口：「筛选」按钮 + 已生效条件 chip，配合底部 sheet） · `AppDialog`（Dialog：焦点陷阱、Esc、关闭后焦点回到触发元素、手机底部 sheet；`keepMounted` 保留表单草稿）· `confirm()` + `ConfirmDialogHost`（应用内确认，禁止 `window.confirm`）· `MarkdownDocPage`（长文档：二级标题目录、吸顶 / 折叠目录、回到顶部）· `ReplayCapabilityTabs`（Tabs）。新界面优先复用它们，不新增一次性按钮 / 下拉样式。

共享 `MenuButton` 使用 Reka 碰撞定位给出的可用高度限制菜单面板，空间不足时在菜单内部纵向滚动，滚动不传递到背景页面。选项保留原有触控尺寸；键盘 Home / End 导航及指针选择均可触达全部选项。`test:browser-interaction menu-viewport` 以当前回放导出三项文案验证手机短视口、平板、桌面及打开期间的视口高度变化（菜单几何与主题无关，主题维度不再重复；读取主题值的断言由专用冬季场景承担）。

版本变更页的版本对使用 `AppSelectMenu`，浮层在可用空间内与触发按钮等宽，沿用菜单的 `surface-3` 底色和 `elevation-2` 阴影。回放的 `BattlePicker` 在弹出式布局中按 Reka 提供的可用空间限高，搜索框保持可见，场次列表在面板内滚动。`test:browser-interaction menu-viewport` 在 844 × 310 视口打开 14 场的列表，检查浮层边界并点选最后一场。

桌面固定列表的 Hero 可以用 `compact` 减少说明和统计，将操作移到封面下方。用户管理、AI 复盘反馈、站点反馈和名人堂管理使用 `cover` 保留照片体量，封面高度与表格滚动模式独立。名单的分页与名人堂单场领奖台位于数据滚动区外。若封面、筛选或字号占用较多空间，固定桌面外壳由主区域整体滚动；短屏和窄屏可随文档滚动。

## 文本选择边界（控件 chrome）

交互控件 chrome 的文字不可被长按选中：全局 `button { user-select: none }`（`frontend/src/styles/app-shell.css`）与侧栏导航链接 `.sidebar-link`（`AppSidebar.vue`）。原因：GeckoView 下一旦存在活动选区，落在文字上的拖动会被引擎解释为「扩展选区」而不是滚动，误长按控件选中文字后继续滑动即表现为严重卡顿（桌面浏览器无此行为，不受影响）。适用范围只有控件 chrome——正文段落、表格、页脚备案链接等内容文本不受影响，仍可长按选中与复制；`input` / `textarea` 也不受影响。正文内容已有选区时的拖动=扩展选区是引擎行为，不属于 CSS 缓解范围。

## 浮层与可达性验证

`pnpm run test:browser-interaction --occlusion` 运行代表界面的遮挡与交互矩阵，复用 `browser-occlusion.mjs` 和设计语言 §5 的阈值。检查包含展开状态、滚动后首末项、真实触摸/鼠标输入和负向遮挡对照；触控场景显式要求 44×44 的命中区域。

探针不依赖控件清单：`measureOcclusion` 在主内容上做 20px 间距的网格命中（小于最小触控目标，合规控件必被采到），凡不属于主内容的可命中元素都计为常驻面，显式 `persistent` 只用于 `pointer-events: none` 的装饰层（3D 的 HUD 与击杀流），并按满 3 条击杀流测量；`measureTouchTargets` 扫描范围内全部可见交互元素，页脚备案链接等法定文字由调用方显式放行。负向对照使用不出现在任何清单里的类名，证明换名字重新加回来的控件也会被发现。

| 界面 | 验证内容 | 场景前缀 |
|---|---|---|
| 应用外壳、更多页/面板 | 固定导航与标题、滚动后选项可达、语言切换、Esc 还焦点、真实路由跳转；导航能力矩阵按真实点击走完全部 `PRIMARY_NAV` 入口与「更多」快捷入口，并断言路由和当前栏目 | `shell-overlay-` |
| 通用 AppDialog / AppSheet | 长内容内部滚动、常驻底栏层级、嵌套 dialog、关闭与焦点恢复、滚动条侧按钮边缘命中 | `dialog-sheet-` |
| 玩家详情与三种数据表格 | sticky 昵称列打开详情、末列滚动可达、桌面拖宽、抽屉让位/覆盖、雷达设置与选项 | `drawer-tables-` |
| AI 结果面板 | 折叠/预测真实点击、复制按钮几何可达 | `drawer-tables-` |
| 坦克百科筛选 | 筛选 sheet、车型筛选、已选条件移除、卡片选择 | `overlay-catalog-` |
| 名人堂三类榜单 | 筛选控件、嵌套车辆选择、完成与已选条件移除 | `overlay-hof-` |
| 文档页面 | 手机折叠目录、桌面 sticky 目录、末项锚点与返回顶部 | `overlay-docs-` |
| 射击分析详情 | 上一发/下一发/关闭与重开、装甲复现交接、手机横屏可达 | `capability-normal-shots-armor-handoff` |
| 导出菜单、2D 工作台 | 菜单短视口滚动、显示面层级、主地图遮挡及已有负向对照 | `menu-viewport-` / `ws2d-` |
| 3D 工作台 | 控制条不压入场景中心（含绘制打开时）；车道、击杀流与紧凑档 3D 距离滑条的 15% 上限只在 `compact-bar` 形态生效（全屏沿用进入前的档位；镜头行仍常驻控制条），其余形态严格判定；击杀流按行数预算只渲染最新 N 条；Display 逐项可达与压过控制条、倍速菜单与绘制工具条可达 | `roster-geometry-` |
| 列选择器、dialog 内选车 | 列选择器首末项、移动按钮、Esc 还焦点；选车列表在 dialog 内不被裁切 | `drawer-tables-` / `overlay-dialog-` |

`FilterChips`、名人堂 sheet 控件、玩家抽屉、AI 报告与射击详情的操作在触控档保持最小命中区。`AppSheet` 的内部滚动区在末端保留空隙，避免覆盖式滚动条吞掉右对齐按钮边缘的触摸；滚动条保持可见。桌面玩家抽屉的拖拽柄使用与面板一致的 CSS 布局视口定位，不用包含页面滚动条宽度的 `innerWidth` 推算横坐标。

矩阵以盛夏为主（主题只影响配色，不重复整份矩阵）；读取主题值的 docs 桌面卡片对比度与 3D 场景对比度各保留一个寒冬样本。覆盖窄屏竖屏/横屏，并为通用弹层、抽屉与文档目录补充平板/桌面。外壳与射击交接使用真实应用，其他域使用生产组件、生产样式和确定性外部数据夹具；空榜单夹具只证明筛选交互。复制/导出按钮的可达检查不等于真实剪贴板或下载验收。Chromium 设备仿真不替代真实 Android GeckoView、iPhone Safari、软键盘或 3D 画面验收。

## 界面档位（UI Profile）

- `frontend/src/composables/useUiProfile.js` 是 profile 的唯一 reactive owner，持久化 key 为 `wotb-ui-profile`。
- 四季主题 `spring` / `summer`（默认）/ `autumn` / `winter` 只改变 Presentation 层；`data-theme` 从 profile 派生。四套主题共用组件、业务状态、API、spacing 和 layout。
- `useUiProfile` 是唯一 owner：`uiProfile` 即当前主题，持久化 `wotb-ui-profile`；读取边界把旧值 `showcase` / `classic` / `auto` 映射为 `summer` 并写回。`<meta name="theme-color">` 取当前主题的 `--color-canvas`（`THEME_COLOR`），首屏脚本与运行时一致。选择入口是 `components/ThemePicker.vue`（「更多」页与侧边栏「更多」面板共用）。
- 首屏投影在 `frontend/index.html`；首屏 loader 与 `app/ViewLoadingState.vue` 的单层圆环视觉对齐（底色环 + 顶部强调色弧、线性匀速、reduced-motion 停止），每个 profile 都覆盖 loader 的 `--loader-bg` / `--loader-accent` / `--loader-text` / `--loader-ring`，取值分别对齐 `--color-canvas` / `--color-accent` / `--color-text-secondary` / `--color-border-subtle`；圆形元素显式 `corner-shape: round`，避免全局 squircle 改形；主题 token 在 `frontend/src/styles/tokens/color.css`，旧变量投影在 `frontend/src/styles/tokens.css`。场景外壳（2D / 3D 回放、装甲查看器、地图 3D）的根元素带 `data-scene-surface`，寒冬下仍用深色玻璃。

## 布局与响应式契约

- 应用壳：`app/AppSidebar.vue`（平板图标栏 / 桌面可折叠侧栏）、`AppTopBar.vue` + `AppNavDrawer.vue`（手机竖屏 / 横屏的顶栏菜单与左侧抽屉，内容与侧边栏同一份分组，没有底部常驻导航，见 design-language §9 L1–L6）。侧边栏与手机抽屉均采用独立可滚导航区 + 底部固定操作区（「更多 / 通知 / 登录 / 收起侧栏」），短视口下底栏常驻可见不被裁切。导航、账户及 Profile owner 不变；导航表面使用不透明语义色，当前栏目同时用背景、强调色和位置标识区分。
- 通用元素：`frontend/src/styles/app-shell.css` 负责页面底色、基础按钮、表格、提示、footer 与列选择器；`ShowcaseHero.vue` 负责页头主视觉与标题：完整档保留说明 / 统计 / 操作，compact 档只保留 kicker + 标题、操作移到横幅下方工具条（DC-ARC-02）；原 `PageHeader.vue` 已由 compact 档取代并删除。两者只使用设计语言 token，并受 CSS lint 严格检查。列选择器手机布局把分类说明放到下一行，重排按钮保持 `--hit-min`，不与字段名称争抢横向空间。
- `tokens.css` 保留现有 layout class；它们从 `tokens/scale.css` 读取 `--layout-content-max` / `--layout-wide-max` / `--layout-workspace-max` 与 `--gutter`。当前最大宽度分别为 1420 / 1720 / 1760px；文本阅读区另用 `--reading-measure`，不限制表格宽度。
- Showcase 页面层位于 `showcase.css`、`showcase-pages.css`、`showcase-rankings.css`、`showcase-cohesion.css` 和 `showcase-regressions.css`；Profile / HoF 的局部装饰也在这层，颜色全部取语义 token。
- 页面底色、通用按钮与表格使用语义 token。
- 页面环境背景由 `AppShell.vue` 管理。首屏及切换主题或横竖屏时先显示画布底色，当前背景图解码成功后淡入。减少动效时直接显示。旧主题的解码结果不能覆盖当前主题，图片解码失败时沿用画布底色。
- Showcase Hero（`ShowcaseHero.vue`，design-language DC-THM-03…06、DC-THM-12）按导航分区使用固定 key visual（`src/shared/sectionHeroes.ts` 是唯一映射表）：名人堂三个榜（单场 / 百场 / 三环）、坦克百科列表、回放工作台、地图预览、赛事、社区、账户、文档与后台页（科技树使用单行标题栏、百科详情将标题放在车辆信息卡，均不挂载 `ShowcaseHero`）；名人堂、社区、赛事等完整档保留 stats / actions，工具页与后台用 compact 档。名人堂单场榜第 1 页在 Hero 之下另有 `HofPodium.vue` 前三名领奖台（大屏 2 · 1 · 3 三列，小屏采用第 1 名跨顶主卡 + 第 2/3 名并列双卡完整呈现三人；车辆图缺失或资产源未配置时只隐藏图片），表格仍完整列出前三名。
  - `heightMode` 独立控制画面体量。原有展示型封面沿用默认 `showcase`，工具入口、公开榜单及需要恢复封面体量的账户、Android 和部分管理页使用 `cover`。按页宽、窗口高度及素材取景决定最低高度，仅在触屏短视口横屏（`(pointer: coarse) and (orientation: landscape) and (height <= 520px)`）收紧封面最小高度与内边距以保留首屏正文空间，矮桌面窗口保留封面最小高度与纵向构图；标题、说明及操作可以继续撑高。
- 回放赛后数据的联赛概览（`BattleTable.vue` 的 `.league-overview`）是比分主视觉：复用 `replay` 分区图（`hero-replay.webp`）+ **均匀**遮罩（`--color-canvas` 86%，两队文字左右分布，不用 Hero 的左深右浅遮罩），队伍 Rating 用 `--type-display-hero`，胜方强调色。
- 回放、坦克百科列表、地图预览、联赛回放、推荐、Android 下载页和账户页的主操作紧邻封面或在封面内。封面照片等比铺满，文字叠在同一幅照片上。账户封面允许过长昵称在单行视觉省略，身份卡保留完整可换行的昵称。名人堂单场榜的领奖台在表格滚动区之外；公开积分榜仅在表格可横向滚动时显示操作提示。
- 下载页使用当前发布记录显示 Windows 版本与架构。Windows 查询失败时可原地重试，校验通过后才会显示下载链接。安装说明、安装包 SHA-256 和签名证书指纹放在可键盘展开的「安装与校验」区域，两种摘要均可完整选中或复制。Android 页继续通过发布清单获取 APK 地址。
- 入口 HTML 提供独立启动状态，等待应用和入口样式就绪；启动缓慢可等待或手动重载，入口或关键样式失败时保留同一重载入口。应用运行后的路由与请求错误由各页面处理。
- 公开 Web 首页（`HomePage.vue`）首屏标题展示 WotbTools，主要操作是 Android 下载，同组提供赞助和站内反馈。名人堂实时统计用无底板的文字显示在按钮行下方左侧。当前季节的封面铺满首页正文，从标题区延伸至版本入口下方，手机沿用对应的竖版封面。设计参考见[首页预览截图](homepage-design-reference.png)。
  - 首页以「查看版本变更」收尾。它根据 `/diffs/index.json` 中相邻版本的 `from.dataset` 与 `to.dataset` 找到主线末端的对比。目录未就绪或没有唯一末端时仍可进入版本变更页。
  - `test:browser-home` 覆盖版本导航、手机布局、四季横版与竖版封面的覆盖范围、减少动效时封面静止，以及玻璃表面偏好。Android 与本地 Web 默认进入回放，开发时可用 `/?view=home` 预览首页。
- `PlaybackRoster.vue` 的三层 grid 显式使用 `minmax(0, 1fr)` 横向轨道，连续长昵称 / 车型可以在行内收缩，不撑宽车道、不裁掉血条。既有 2D 浏览器夹具包含长中文 / 英文压力名称，并断言车道无横滚、整行与血条矩形完整落在车道内。
- 层级与遮挡（`design-language.md` §5）的实现位置：局部层叠上下文在 `playback-workspace.css` 的 `.playback-workspace` 与 `BattleMap.vue` 的 `.pb-map`（两处 `isolation: isolate`），局部刻度 token 在 `tokens/scale.css`（`--pb-z-canvas/hud/scrim/controls/transient/modal`）。遮挡与可达由浏览器门禁强制：共享探针在 `frontend/scripts/browser-occlusion.mjs`，几何档接在 `pnpm run test:browser-layout`（含故意盖住主内容的负向场景，以及可达性探针自测：部分裁剪、部分覆盖、`pointer-events` 穿透必须判失败，可滚动触达与逃出 overflow 的 fixed 元素必须判通过），真实命中与状态组合接在 `pnpm run test:browser-interaction`（含把常驻控制条提到瞬态面之上的负向对照；空跑守卫按形态逐场景判定：宽档 / 横屏的 Display 锚在 gear 上，必须与常驻传输条重叠，竖屏的 Display 是流内静态面、不要求重叠，因此按名字单跑或分片都不会误报；宽档 / 横屏还断言 Display 压过同时打开的车辆详情面板；可达性检查覆盖面板内的按钮与复选框行，并要求至少有一个选项真的做了命中采样）。3D 的控制条与名册由 `roster-geometry-` 场景按 §5 例外段判定，实现位置是 `Replay3DPane.vue` 的 `compact-bar` 与 `playback-workspace.css`。探针的判定常量与 `design-language.md` §5 双向校验（`assertDocumentedLimits()`），任一侧漂移即失败。
- 回放结果表格的滚动 / sticky 接线由 `showcase-workspaces.css` 提供，容器建立局部隔离层叠；表头、首列及交叉角使用 `--table-z-*`，背景保持不透明，阵营底色与非 sticky 单元格使用同一表达式。
- 复用 `layout-content`、`layout-wide`、`layout-data-workspace`、`layout-full-workspace` 等已有 primitive；宽表优先保持信息密度，横向滚动只能是字段过多时的明确 fallback。
- 当前支持 Desktop `>=1200px`、Tablet `768–1199px`、Mobile `<768px` 三档。窄屏保留任务语义，禁止整页/viewport 级缩放来规避页面 overflow；允许在组件或工作区内部做受控适度缩放（如科技树拓扑画布缩放、宽表紧凑数据密度），同时守住无页面横向溢出、可读底线与 ≥44px 交互命中区（视觉更紧凑的控件可通过互不重叠的透明扩展区补足）。赛后数据与名人堂三榜手机端默认展示紧凑表格（冻结窄首列 + 容器内横滚），并保留不丢字段的卡片视图切换。
- Mobile 档断点统一写作 `@media (width < 768px)`（range 语法，无 1px 缝隙/重叠），JS 判断统一 `window.innerWidth < 768`；禁止引入 `max-width: 767/768px` 或 640/560/520 等新散值。
- Mobile 档交互约定：`input/select/textarea` 字号 ≥16px（防 iOS 聚焦缩放，`app-shell.css` 全局兜底，覆盖 `<768px` 及触屏短视口横屏 `height <= 520px`）；共享主要控件在 coarse pointer 下用 `--control-h-md` / `--hit-min`，目标 ≥44px（场景短视口横屏紧凑档 ≥40px；装甲短横屏 38px 胶囊的 36px 分段开关为显式例外，见 design-language §5/§9）；modal 遮罩使用 `--color-scrim`，禁止由文字颜色混合得到（深色/浅色主题间会语义反转）。`ThemePicker` 在窄容器（`<420px`）切为 2×2 网格；公开赛事积分表在横滚时第 1 列排名与第 2 列军团联动冻结，军团列不遮挡排名。
- `index.html` viewport 已带 `viewport-fit=cover`；topbar、底部 sheet、drawer 预留 `env(safe-area-inset-*)`（当前非 edge-to-edge 解析为 0），新增贴顶/贴底固定元素时同步加 inset。
- 装甲查看器（`AgentArmorView.vue` + `scene/tankViewer.ts`）与射击复现共用**三区布局**：
  1. **左上角卡片**（`ArmorToolsPanel.vue` / `#corner-tl`）：标题区集中显示返回按钮、车名与车型信息（等级 / 类型 / 国籍）及默认收起的选车/配置开关（`.armor-tools`）；卡片内包含 `#turret-controls`（静态查看器提供 `ArmorAppearanceControls` 外观涂装与挂件、「正面 / 压坡卖头」视角预设、炮塔 / 炮管角度读数）；点击开关展开后（`.armor-stage.is-tools-open`）在同一张卡内嵌 `#tank-selectors`（双方坦克选择与模块配置；静态查看器同时内嵌按米输入的数字观察距离 `#armor-view-distance`，射击复现使用只读记录距离）。手机短横屏展开时内容在标题区下方滚动，标题区操作保持可见；`?clean=1` 时独立保留退出按钮。
  2. **右侧居中竖条**（`#corner-tr`）：由 `ArmorShotHud.vue` 分组排列弹种图标组（`.hud-shells`）与装备图标组（`.hud-equipment`：射击方校准弹 103、受击方强化装甲 110、目标支持时的受击方改进型垂直稳定器 122），启用项高亮；点击弹种图标弹出 Reka Popover（`.hud-shell-detail`）展示弹名、按当前距离计算的整数标称穿深、预估伤害与距离基准，再次点击收起；另有 `#armor-state-opt` 动态装甲消耗品图标（按目标车装甲状态声明显示）。弹表数据不可用时回退原生 `#shell-selector` 下拉与 `#eq-*` 勾选框。
  3. **底部横条**（`#armor-display-panel`）：`#view-toggle` 互斥切换模型（`#armor-model-btn`）、击穿视图（`#penetration-btn`，未指定 `?heatmap=0` 时默认开启）与装甲厚度（`#collision-btn`）；横条上方按当前模式显示 `#armor-filters`（厚度视图的主装甲 / 间隙装甲 / 外部模块过滤开关）、`#armor-result-legend`（击穿视图结果色图例）以及射击复现的视角切换（`#corner-br`）。
  瞄准不是按钮：左键在炮管上拖 = yaw+俯仰、炮塔壳上拖 = 只 yaw、车体上拖 = 相机轨道，短按（无拖动）= 装甲判定。DOM 契约不变（内核按固定 ID 查找，守卫 `src/components/AgentArmorView.dom-contract.test.js`），三档几何 / 触控目标 / 展开收起 / 真实触摸接线由 `pnpm run test:browser-armor-mobile` 锁定，瞄准 / 指针交互由 `pnpm run test:browser-armor-aiming` 锁定（自带确定性夹具资产包，无真实资产也真实执行）。
- XI 配置器用三张互斥技能卡展示选项及加成。再次激活已选卡会取消该组强化，三张卡都可处于未选状态。组标题旁显示未强化、仅预览或已生效，卡片下的效果表同步更新；乘员技能按车型组成自适应网格，组内常驻/触发标签与图标横排；训练统计与全满/清空集中在标题行，条件触发开关默认关闭，已训练但未模拟触发的技能使用虚线框。查看器参数面板中的 XI 升级无需二次折叠；静态查看器 `#turret-controls` 同时提供「正面 / 压坡卖头」按钮。所有状态共用同一 URL 配置。
- 装甲页的射击模式包含独立车型对照、记录结果与逐发导航栏；参数分组与技术证据渐进展开，手机保持场景空间和 44px 触控；场景短视口横屏紧凑档按 40px 命中 token，装甲 `height <= 500px` 的 38px 胶囊与 36px 分段开关为显式例外，由 `browser-armor-mobile` 单独锁定。场景监听自身容器尺寸，因此标题换行也会更新画布比例。`AgentArmorView.vue` 使用语义 token 与三档响应式规则。
- 装甲查看器 / 射击复现的 3D 画布使用透明背景，直接继承页面 `--color-canvas`；场景不绘制地面网格，半球光底面跟随 `--color-surface-2`，四季主题下都与网页外壳一致。相机按 Armor Inspector 实测的 product 参考曲线缩放，远距车体更小：显示 profile 为 +0.028/m、封顶 3.8，再整体乘 1.1（30 m 比 15 m 小约 14%，100/500 m 小约 35%；15 m 实际 FOV ≈20.59°，车体比 18.75° 参考小约 9%）。热力图概率色带固定红→橙→黄→绿，与判定卡的红/黄/绿语义一致，不改为主题顺序色板。判定射线/层点/命中点复用同一套结果角色色：卡片与底部击穿图例使用 `--green/--yellow/--purple/--red` 语义别名（跳弹紫对齐热力图跳弹高亮 `vec3(1,0,1)`；HE 溅射仍用 warning/danger 派生的 `--orange`，不再与跳弹共色），3D 使用同色相的受控亮变体并 `toneMapped:false` 直出字面色（色相偏差 ≤10°，由 `shotResultPalette.test.ts` 锁定）。每个 3D 接触点表示**当前层自身**的击穿状态：跳弹层优先显示跳弹紫，概率模式用该层局部概率（`layerChance`）而不是累计概率；挡下层之后**未到达**的层用中性灰（`UNREACHED`），不再和挡下层一样红。卡片层行圆点与 3D 接触点**共用同一份 `layerRoles`**（`trajectoryCard.ts` 一次计算，renderer/几何都直接消费，不再各自维护颜色分支）；卡片的总体标题/概率行仍按总体累计概率分档。射线为屏幕空间 2px 核心 + 4px 深色描边（`viewer/overlayStroke.ts`），线宽不随 3–500m 距离变化；命中靶环已删除（2026-11-24 用户裁示），命中点改为 9px 结果色圆点，片元校验差异改由结果卡 `frag-mismatch` 徽标表达。底部 `#armor-result-legend` 结果色图例（击穿/可能/跳弹/未穿）在厚度视图隐藏，厚度色阶改由「装甲厚度」按钮的 tooltip 说明。厚度视图的 5 档色阶与结果色同一标定语言：<30 绿 / 30–60 黄 / 60–100 橙 / 100–200 红 / ≥200 深红，未知灰（`viewer/armorThicknessPalette.ts`；阈值不变）。厚度表面用平涂 `MeshBasicMaterial`（`toneMapped:false`）直出色阶：primary 不透明、spaced 按厚度半透明（`clamp(t/200+0.5,0.5,1)`）、external 1/8 且不写深度；每块板/模块加 45° 硬边勾线，选中单侧履带/负重轮时整侧模块作为一组高亮、其余勾线隐藏。射线与 HE 命中点按卡片**最终展示结果**取角色（HE 0% 但仍有溅射 = `SPLASH` 橙、续飞最终段 1–99% = 可能黄、HE 采样不可用 = 红），普通弹命中点则取**首层角色**并与卡片第一层行同色（双层装甲首层可穿、次层挡下时命中点为绿），不再只按确定性结果串解析。结果卡与命中点额外错开水平 24px / 垂直 40px（`resultCardPosition` 的 `anchorGap`/`anchorGapY`），避免贴住命中点遮挡附近装甲（2026-11-24 用户裁示）。结果卡（2026-11-15 起判定模式只保留逐层卡 `#traj-info`，厚度模式为五行点选卡 `#click-info`）：判定结果卡跟随**世界命中点的屏幕投影**，`trajectoryCard.ts` 每帧用当前相机把命中点投到画布容器坐标再写 `left/top`，旋转视角时随命中点移动、命中点转到相机后方时隐藏；厚度点选卡仍跟随点击坐标。两卡都用共享定位纯函数避让固定操作区（含单发分析页底部视角切换与显示横条）并在容器内钳制；脚本定位失效时保留 CSS 顶部停靠作为防御回退。装甲查看器小屏默认展开逐层明细（点卡片可收起为最终判定一行胶囊），射击复现的结果卡保持默认收起（空间受限）、点开看明细，手机档字号/间距按视口短边比例缩小；桌面/平板卡片同样展开全部明细且不拦截场景点击（design-language §9「强制横屏与场景 HUD」）。卡片在场景容器内绝对定位，页面/容器滚动时随场景一起移动；`browser-armor-aiming` 用真实滚动夹具锁定这条行为，并断言结果卡完整落在场景内且不压固定 HUD。
- 选车菜单与坦克百科列表共用 `components/TankCatalogMenu.vue` 的同一实现：模糊搜索 + 搜索别名、tier/nation/type/category 筛选、name/tier/hp/pen 排序、手机 chips + 筛选 sheet、增量卡片网格与空/加载/错误态一致。坦克百科列表在 URL 未指定 `?sort=` 时默认按等级降序（同级按名称升序），`?sort=name|tier|hp|pen` 显式指定时按该值排序，装甲查看器选车弹窗保持名称默认。目录按自身可用宽度与触屏短横屏条件选择呈现，宽屏国家/系别与等级平铺，窄容器将系别、车种和类别收为带图列表；手机和触屏短横屏使用 chips + AppSheet，sheet 内按组展开单选项，等级为 Select。类别单选为全部、普通、金币、典藏；普通表示两个源标志均明确为假。新增 `category=regular|premium|collector` 分享参数，非法值回落全部。未知标志只在全部下显示，双真按金币优先，卡片边框遵守同一投影。筛选变化保留已选车辆，详情返回保持条件。图标与来源见 [车辆目录素材](tank-catalog-assets.md)；列表卡片与详情封面用国籍布旗作整幅背景（`TankCoverNation`，`tutor-tank` 套系，位于坦克图下层、不遮挡坦克；纯装饰，不拦截点击；科技树节点卡同用这套封面背景，2026-11-27 对齐），筛选控件与科技树国别页签统一用客户端 `flag_tank-tree_*@2x` 套系（`TankCatalogIcon` 只有一套国籍键，`variant` 属性已删除），客户端图标经资产 origin 的 `/ui/**` 取用。装甲页弹窗只保留外壳与 `tankViewer` 的 `onTankList` / `onTankSelection` / `selectTank` 接线。选车网格按卡片内容确定行高，图片、车型名、等级/类型/国家信息不能被视口高度压缩裁切；大名册在弹窗内部纵向滚动，滚到边界不带动外层页面，分批加载（首屏 48，哨兵/滚轮续页）。`pnpm run test:browser-armor-mobile` 以真实名册响应覆盖共 121 张卡片，在手机 / 平板 / 桌面三档（含 4K、筛选、筛选 sheet 与视口扩大）检查内容边界、首末车型名命中区域与无横向溢出；picker 断言只读裁切/命中/滚动几何，主题值断言由专用冬季场景承担，不再重复整份主题矩阵。
- 坦克百科目录用统一工具区与对齐的车型卡，详情头部压缩图像与重复模块信息；参数用稳定独立列、清楚标题、位置固定的等宽主值、中间变化量槽及最右单位列。装甲查看器左上卡片 `ArmorToolsPanel` 整合返回、车型信息、外观、视角预设、炮塔/炮管角度与可展开的选车/模块/观察距离输入（`#armor-view-distance`）；右侧竖条 `#corner-tr` 由 `ArmorShotHud.vue` 承载弹种与装备图标及动态装甲图标，点击弹种弹出 `.hud-shell-detail` 显示按当前距离、炮弹数据与校准弹计算的标称穿深、预估伤害与距离基准；底部横条 `#armor-display-panel` 互斥切换模型 / 击穿视图 / 装甲厚度并在上方承载厚度过滤、结果色图例与射击复现视角切换。静态距离为观察中心距离，回放弹道距离只读。
- 管理后台审核模板：名人堂百场 / 三环审核是「队列 + 详情」——`HoFReviewQueue.vue`（状态色徽标、当前条左边框高亮，复选框保留批量删除）+ `HoFReviewPane.vue`（证据、用户申报 / 管理员确认对照、Replay 校验清单、决定栏内选择拒绝原因、拒绝或通过，保留二次确认）；`>=1200px` 并排，其下由 Pane 自身 Teleport 成一屏全屏详情，顶部可返回队列或切换上一条 / 下一条。桌面详情在标签栏实测底边下方吸顶，证据与事实按详情可用宽度分栏。截图等比完整显示，下载按钮独占一行；连续文件名可换行阅读。常规高度滚动详情正文，决定栏在下方；高度 ≤640px 时整块详情滚动，表单和确认操作随正文进入视口。待审核时「管理员确认」列展示通过后将被记录的值（后端通过时原样写入申报值）。
- 积分赛管理（`TournamentPointsAdminPage.vue` / `TournamentPointsConfigPage.vue`）：页头单个「赛事」选择器（`TournamentEventSelect` 的 `compact` 形态，公开榜单仍逐级筛选），比赛日条只显示现有数据可推出的状态（已最终确认 / 共享草稿 / 更正中 / 未统计），五步进度，核对卡按「有疑点 → 新军团 → 待核对 → 已核对」排序，底部固定当天操作栏（未满足条件时「最终确认」禁用并说明原因），低频操作收进 `MenuButton`「更多」；规则配置左栏为赛事结构与规则来源，右侧按轮次分页的「名次 × 天」矩阵、必填空格标出，底部固定保存栏，小屏堆叠。
- 视觉回归至少检查对比度、overflow、sticky、hover/focus、loading/empty/error；页面级验收细节见 [`docs/DEVELOPER_GUIDE.md`](../DEVELOPER_GUIDE.md)。

## 管理后台列表模板

管理页与其他导航分区共用 ShowcaseHero 的全幅配图、随视口调整的高度和文字渐隐遮罩。管理页在手机上沿用满幅叠字，按当前页头密度调整内边距。分页的跳页和每页条数控件同排时上下沿对齐，空间不足时按翻页、带标签的跳页和每页条数分组换行。用户管理、AI 复盘反馈、站点反馈、战斗数据共用同一页面骨架（推荐视频配置只统一页头 kicker，表单仍是原有双栏）：
`ShowcaseHero` compact（分区 kicker + 标题，操作在下方工具条）→ `AdminFilterBar`（搜索与筛选）→ `AdminBulkBar`（勾选后出现，现有批量能力）→ `admin-list-table`（表格）→ 分页。
共享样式在 `components/admin-list.css`，类名统一 `admin-list-` 前缀，只用语义 token。战斗数据的高级筛选和名人堂列表的复选框在触控档使用至少 44×44 的命中区。

推荐配置和目录中的编辑弹窗共用 `CreatorForm`。类别可搜索并多选，搜索词只过滤可见项。UP 主的实力等级通过 `SearchableSelect` 单选，开启评价后须选择有效等级。候选选择写入草稿，点保存才提交类别 ID 和等级 ID。

- 点行（或行内主列按钮，键盘入口）在右侧约 400px 详情抽屉打开（`AdminDetailDrawer`，基于 `AppSheet side="end"`），不再弹模态框；抽屉关闭后焦点回到该行的打开按钮。
- 危险操作放抽屉底部的 `AdminDangerZone`。用户管理和名人堂的批量删除都要求输入 `DELETE`。填写期间点击遮罩会保留确认词和原因，点取消可退出。名人堂百场和三环另有带可见标签的原因、补充说明字段。
- 小屏（<768px）：表格变卡片列表，筛选收进「筛选（数量）」按钮打开的底部面板，批量条固定在底部安全区上方。
- 战斗统计、用户分页摘要以及名人堂审核详情的数值按当前界面语言格式化；跳页输入使用可编辑的整数。战斗数据的地图可按本地化名称或地图 key 搜索，模式和胜方使用单选组。应用后，芯片和分页都读取上一次成功查询的条件。移除一个芯片时，其他草稿可继续编辑。出生侧胜率分段条、占比条和每日柱图用于展示统计。
- 用户管理的每页条数与反馈行内状态均使用单选组。反馈状态更新成功或从服务端回读后，行内状态与已打开的详情同步。取消危险操作将焦点放回原操作按钮。

## Canonical 文档索引

- 联赛积分管理两页使用 `tournament-admin` 局部样式，选择区、赛事摘要与表单分区沿用
  公开榜单语义 token。`TournamentPointsTable` 的 `grouped` 只启用分组表头与表格样式；
  `publicView` 继续拥有公开摘要，管理草稿与导入预览不因此获得“已发布”语义。

- Replay / Reconstruction workspace 样式归属：[`docs/frontend/replay-workspace.md`](replay-workspace.md)
- 地图与 Playback 视觉/数据契约：[`docs/features/battle-playback.md`](../features/battle-playback.md)
- tank marker 资产与 overlay 规则：[`frontend/src/assets/tank-icons/README.md`](../../frontend/src/assets/tank-icons/README.md)
- Tier X 车型资产生成与校验：[`docs/assets/tier-x-models/README.md`](../assets/tier-x-models/README.md)

单发装甲检视底部仅呈现「查看弹着点 / 查看双方位置」分段按钮。命中上下文就绪后直接进入弹着点视角；选中状态由 `aria-pressed` 和强调色表达，反复点击当前选项不覆盖已保存的双方视角。缺失弹道时禁用弹着点选项。此切换仅更新相机，不改变记录或判定。击穿结果与装甲层信息直接展示；开发诊断仅通过 `?debug=1` 显式开启。

中弹结果面板的装甲层名称与判定结果在 `scene/tankMeta.ts` 做纯显示翻译：履带左右侧、车体/炮塔/炮盾装甲板、炮管、装甲间隙及击穿/跳弹等。原始 `part_name` 和结果枚举保留用于层匹配与计算；未知名称原样保留，不根据板号推测正面、底板等几何部位。

单发页面的操作说明由 Vue 按主要输入方式派生，独立置于页面顶栏下方、场景上方：鼠标显示左键拖动旋转、滚轮缩放、右键拖动平移；触屏显示单指拖动、双指捏合、双指拖动。说明区参与页面布局，不覆盖画布，由 Vue 拥有。手机参数栏与单发操作栏纵向排列，展开弹种/视图参数时不相互遮挡。

2D 回放的 Display 提供「血量显示方式」横条 / 环形切换：环形绕车模或类型标识，
以绿色 / 红色的剩余弧长呈现已知血量，最后已知状态变灰，未知比例使用灰色虚线。
环形模式自动抑制装填条；2D 一键防遮显示车型名、类型图标和血量环，关闭恢复完整偏好。
分段选项复用 `SegmentedControl`，与显示血量开关独立；3D 使用血条及一键防遮呈现。2D / 3D 的类型图标偏好相互独立：2D 的 `classIcons` 不影响 3D 模型，3D 的 `classIcons3d` 默认关闭。

标记模式的「选择」工具在优先选择计划标记后，允许点击真实车辆查看其当前状态。
拖动画图、移动计划标记和双指操作不会误打开车辆详情；详情摘要与完整检查器都读取当前回放时间的血量。
