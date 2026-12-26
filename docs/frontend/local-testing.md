# 本机测试 runbook（全功能联调 · 自动化门禁 · 故障对照）

在本机把 WotbTools 跑成"可测状态"的完整手册：Agent 引擎产物、资产面、认证门禁、
自检探针、常见故障、自动化门禁。改动前端/场景/回放前先按 §0 起环境，交付前跑 §8 的相关门禁。

相关文档：[`local-production-dev.md`](local-production-dev.md)（连接生产后端与 Keycloak 链路）。

## 0. TL;DR（最短路径）

```bash
# ① Agent 仓（WoT-Blitz-Agent）【根目录】：伺服资产包（127.0.0.1:8123，带 CORS），测试期间保持运行
node scripts/serve_asset_pack.mjs 8123

# ② 本仓：拉取 deploy/agent/source.json 锁定的 Agent 引擎（pin 变更后必须重跑）
bash scripts/fetch-agent-wasm.sh

# ③ 本仓 frontend/.env.local（一次性，gitignored）
# VITE_ASSET_BASE_URL=http://127.0.0.1:8123

# ④ 本仓 frontend：起 dev server（/api → 本机 8087）
pnpm run dev
```

浏览器打开 `http://localhost:5173/`（可加 `?view=agent-replay` / `agent-shots` / `agent-armor`；**本机验收免登录**按 §4.1 自备登录桩后加 `?localuser=1`）。四个回放能力标签（赛后数据 / 回放 / 射击分析 / AI 复盘）始终可见；个人回放的 3D / shots 与全部 AI 用普通账号登录。已验证的官方示例可匿名使用 3D / shots，装甲查看器与地图预览也匿名可用。管理页必须使用具有真实 realm role 的测试账号。

## 1. 系统构成（先理解数据从哪来）

| 组件 | 来源 | 说明 |
|---|---|---|
| 回放解析 | **本机** WASM（Worker 优先） | 文件不出本机 |
| Agent 引擎 | `common/assets/wasm/<ref>/`（gitignored） | `<ref>` = `deploy/agent/source.json` 的 `.ref`；dev 下由 `vite.config.js` 的 `local-dev-public-wasm-as-module` 中间件按 `/wasm/<ref>/…` 伺服 |
| 地图 / 车模 / 坦克数据 / 封面 | **Agent 仓** `release/asset_pack/`（gitignored，约 2.8GB） | 本机静态服务 8123 提供；前端经 `assetProvider` + `VITE_ASSET_BASE_URL` 取 |
| admin 视图可见性 | 真实 Keycloak token | `realm_access.roles` 是唯一权限来源；本机使用已授予相应角色的测试账号，见 §4 |
| 本机免登录测试页 | **本机自备（不入库）** | 本地测试前按 §4.1 自备 dev-gated 登录桩（`?localuser=1`）；**提交时排除该改动** |
| 后端 API / 登录 | 生产（或本机 8087 后端） | 按真实 Keycloak realm 角色鉴权，见 §5 |

## 2. 一次性准备

1. **Node 24 + pnpm**（`.nvmrc` 为准）：先执行一次 `corepack enable`，再在 frontend 目录 `pnpm install`（pnpm 版本由 `package.json#packageManager` 钉住）。
2. **引擎产物**：本仓根目录执行 `bash scripts/fetch-agent-wasm.sh`
   （当前 pin 版本与哈希以 `deploy/agent/source.json` 现值为准）。
   - 脚本经 GitHub Releases API 下载 ZIP，sha256 + fingerprint 双重校验后落位 `common/assets/wasm/<ref>/`：
     1. `GET /repos/<owner>/<name>/releases/tags/<release>`，按 `source.json` 的 `artifact.asset` 名称解析 Asset ID（不写死 ID）；tag 或附件名不匹配即失败；
     2. `GET /repos/<owner>/<name>/releases/assets/<id>`，`Accept: application/octet-stream`，由 `curl --location` 跟随 302 到对象存储。
     - 不再使用 `github.com/<repo>/releases/download/…` 直链（GitHub-hosted runner 上直链曾持续返回 HTTP 504）。
     - 可选环境变量 `GITHUB_TOKEN`：仅随 API 请求发送，用于避免匿名 API 限流；签名跳转地址不写入日志。
     - 校验失败（sha256 / fingerprint）不会回退到其他来源接受另一份产物。
   - **下载重试策略**（`http_get_retry`，元数据与附件请求共用）：
     - 最多 5 次尝试；退避 5 / 10 / 20 / 40 秒；单次请求 90 秒超时；整体重试时限 240 秒，超出后不再发起新尝试。
     - 429、408、5xx、无 HTTP 响应（`HTTP 000`）、200 响应被截断，以及 302 后跳转目标连接失败（保留的 3xx + 非零退出码）可恢复，按上述预算重试。
     - 403、404 及其他永久 HTTP 错误立即失败，即使 curl 同时返回非零退出码（截断的错误响应）。
     - 下载先写入 `.part` 临时文件，仅 HTTP 200 后才替换目标；失败不会留下可用产物。
     - **诊断方式**：失败日志形如 `HTTP <状态> curl_exit=<码>`，并给出第几次尝试与请求 URL（API 地址，不含签名参数）。`HTTP 000` 表示未收到任何 HTTP 响应；`curl_exit=28` 为超时，`18` 为响应截断，`7` 为连接被拒。连续 `HTTP 5xx` 达上限时，应先区分 API 元数据请求还是附件请求失败，并判断是否为上游持续故障，而不是盲目提高重试次数；`HTTP 403` 可能是匿名 API 限流（需设置 `GITHUB_TOKEN`）或权限问题，`HTTP 404` 则应核对 `source.json` 的 `repo`、`release`、`asset`。
     - SHA256 或 fingerprint 不一致时脚本拒绝使用该产物，任何重试都不会放宽校验；必须核对 pin 与上游附件，而不是跳过校验。
   - **何时重跑**：`deploy/agent/source.json` 变化（上游 pin bump）后必须重跑。不重跑的症状：
     dev 下 `/wasm/<ref>/…` 404 → 3D 回放 / 射击复现 / 装甲查看器"引擎加载失败"，其余功能正常。
   - **重跑后必须重启 `pnpm run dev`**：Vite dev 在**服务启动时**把 define 表
     （`__AGENT_WASM_COMMIT__` / `__AGENT_WASM_RELEASE__` 等）序列化进
     `/node_modules/vite/dist/client/env.mjs` 并注入页面全局——**只刷新浏览器不会换 ref**，
     页面会继续加载旧 ref 的 WASM（表现为"修复明明已落位但行为还是旧的"）。
   - 旧 ref 目录可留可删，互不干扰。
3. **资产包**（Agent 仓）：确认 `release/asset_pack/` 存在（根部有 `index.json` / `manifest.json`）。
   缺了用 `python scripts/export_asset_pack.py --map-index map_index.json` 生成（需游戏客户端产出 map index）。
4. **`frontend/.env.local`**（本仓，`.env.*` 已 gitignore）：

   ```
   VITE_ASSET_BASE_URL=http://127.0.0.1:8123
   ```

   改后必须**重启 dev server**（`import.meta.env.*` 在 transform 时内联，非运行时读取）。
5. 调试真正管理入口时，使用已经授予对应 realm role 的测试账号；URL 参数不会提升管理权限。

## 3. 每次测试的启动

1. Agent 仓**根目录**起资产服务：

   ```bash
   node scripts/serve_asset_pack.mjs 8123
   # 用法：node scripts/serve_asset_pack.mjs [port] [packDir] [datasetsDir]
   #   默认 datasetsDir=release/datasets；同时提供 /v/<dataset-id>/... 与 release/versions.json
   ```

   脚本把 `release/asset_pack` 按 **cwd** 解析：在别的目录启动会静默 404（资产全丢但服务"正常"）。
2. 本仓 frontend：

   | 命令 | `/api` 指向 | 用途 |
   |---|---|---|
   | `pnpm run dev` | 本机 `http://localhost:8087` | 本地后端开发 |
   | `pnpm run dev:production-remote` | 生产站点 | 生产数据/真实登录；手机标题栏与平板/桌面侧栏有非模态提示；只用获批账号与数据 |

3. URL 参数（模块加载时读取，**每次都要带在 URL 上**；建议存书签）：

   | 参数 | 作用 |
   |---|---|
   | `?localuser=1` | **本机自备**测试参数（**不入库**）：按 §4.1 在本机 checkout 自备 dev-gated 登录桩后生效（"已登录的普通用户"）；不提供真实凭据。**约定写法**——触发条件是 dev 构建下 URL 存在 `localuser` 参数 |
   | `?view=<name>` | 直达视图（如 `agent-armor`、`agent-replay`） |
   | `?assets=<URL>` | 覆盖资产面；**非空值会持久化到 localStorage 并盖住 `.env.local`**；回默认要带一次空 `?assets=` |
   | `?data=<dataset-id>` | 选择游戏版本数据（如 `11.21.0`）；持久化到 `wotb_data_version`，资产基址变成 `<origin>/v/<id>`。侧边栏 logo 下方（移动端「更多 → 显示设置」）也有同名下拉。清空该参数 = 回默认 dataset |
   | `?debug` | 场景调试探针（见 §6） |

4. Keycloak：`http://localhost:5173/*` 必须在生产 client `wotbtools-web` 的 Redirect URIs 里，
   否则登录回跳失败。

## 4. 本机管理权限（真实 token，fail-closed）

管理视图与管理 API 的权限事实源统一为当前 access token 的 `realm_access.roles`。开发构建与生产构建走同一套角色判断：历史 `?admin=1` 不再合成 `wotbtools-admin` / `HoF-admin`，也不会提供登录态或提升任何其它角色。

本机需要验证管理入口时，登录已经授予目标 realm role 的测试账号：

- 全站管理：`wotbtools-admin`；
- 名人堂：`HoF-admin` 或 `wotbtools-admin`；
- 联赛：`tournament-admin`；
- 推荐内容：`content-admin`。

Agent 深链不再有 admin route gate：匿名个人回放的 3D / shots 保留目标并显示 Login Gate，已验证的官方示例额外匿名放行这两个能力，装甲查看器与地图预览匿名可用。普通登录用户可用 3D / shots / armor。URL query 不参与任何上述权限判定。

### 装甲查看器布局

装甲查看页和射击复现共用三处操作区。

- 左上显示返回、车辆信息、外观和姿态。普通装甲页提供正面 / 压坡卖头预设；炮塔与炮管角度位于车辆信息下方。
- 右侧竖条显示弹种、装备及可用的动态装甲。点按弹种可查看当前距离下的穿深、伤害和距离基准。
- 底栏中央用示意图按钮切换模型、击穿或厚度模式，射击方和受击方的封面分列在模式开关两侧。三张按钮配图使用装甲查看器的原有模式渲染流程，从超级征服者正面向右偏转 17° 的远距离视角输出透明图片，三种模式按共用的车体边界紧裁。击穿配图使用该车的标准 AP 弹。点按封面会在底栏上方打开相应的配置卡。卡片顶部的车辆封面可点按换车，下方沿用百科的模块分组和预设，宽度足够时并列显示炮塔、火炮、发动机与履带。换车后，本方默认使用新车的顶级模块，XI 级车按升满级初始化，对方保留当前配置。两张配置卡互斥，短横屏可在卡内滚动。手机百科在紧凑卡片中保留 8:5 封面比例，回放工作台的紧凑标题栏仍保留封面图。普通查看的距离跟随镜头缩放，射击复现使用记录距离。厚度模式的主装甲、间隙装甲与外部模块筛选使用同视角的透明分类图，位于底栏上方。图例和复现视角切换也位于底栏上方。宽屏普通查看的操作提示贴底且靠右显示。模型深链仍支持 `heatmap=0`。

手机竖屏与短横屏使用按内容定高的页面横幅。百科列表使用紧凑封面网格，车辆详情收紧封面、统计和配置区。分别检查手机竖屏的列表浏览和短横屏的筛选、选车弹层与底栏点击区域。

### 装甲查看器的涂装和挂件

片段重入和重复发射可按[离线核验流程](../research/scene-motion.md#片段重入与粒子出生时间)复跑。人工检查时使用同一配置、画质、机位和光照，先观察首次进场，再触发开火，等动作结束后再次触发。重点检查片头是否重复、片尾是否跳帧、停发后的残留、挂点转向与遮罩位置。切换到另一种涂装再返回，初次显示应从当前实例的新起点开始。预览中的确定性随机值只用于复测。

新格式资源可用[候选包验证命令](../operations/agent-asset-origin.md#挂件候选包验证)在本机离线检查。使用同版本资源核对以下行为。

- 车辆 19009 的 `skin_f_amx-12bp` 在车库中装配驯鹿，战斗状态不应残留。切换回车库后计时从零开始。驯鹿应在片段开始后约 1.3 秒开始淡入，约 3.3 秒完全显示，14.5 至 15.5 秒淡出。重播时检查粒子与模型不会重复挂载。
- 车辆 18209 的 `skin2_a100_t49` 有连续重触发的全息效果。遮罩贴图的镂空轮廓应保持，淡出可与下一段淡入同时发生。切到另一辆车或关闭查看器后不应改变其他实例的透明度。
- 对挂件分别检查开火、受伤、击杀和回待机。倒带后在同一机位比较粒子尺寸、拖尾方向与停留时间。用两个机位区分球面朝向和相机朝向，注意单次拖尾在挂点静止或头尾都完全淡出时可以没有可见顶点。

外观按当前资产基址和数据集隔离。即使车辆、挂件键和状态相同，更换挂点、变体或预览文件也会让旧装配失效。旧请求晚到时释放它加载的模型。每个部件只使用一种入口。命名状态指向独立文件或主文件里的场景，随机变体使用 `variants` 或 `variantScenes`，同套多个挂点共用一个变体序号。选中的多场景挂件含动画时，`wotbPreviewAnimations` 必须列明所属片段。空列表表示不播放，重复、越界或冲突声明使该装配提示预览受限。旧版单文件仍按已绑定的节点读取动画。

全量检查、双包浏览器抽帧和条带跳转对照见[挂件候选包验证](../operations/agent-asset-origin.md#挂件候选包验证)。切换同名登记时，依次验证旧包战斗、候选战斗、候选开火、候选车库、旧包车库和旧包战斗。每次只应存在当前挂件的场景，原车的碰撞模型和装甲判定维持原状。

将本地资产服务指向包含 `camouflage/index.json`（`profile="runtime"`）和 `attachments/index.json` 的同版本候选包，然后用 `?view=agent-armor&tank=6145&heatmap=0&assets=<origin>&data=<dataset>` 打开装甲查看器。普通装甲查看页会显示当前车辆可选的涂装和挂件。两项可独立切换，并恢复默认涂装或移除挂件。动态涂装与挂件分别显示各自的状态和重播按钮；切换当前涂装的状态会复用已加载的 GLB，重播会复位当前场景的动画。验收可用 J29（7265）的动态涂装，在「战斗待机」与「自身被击毁」间切换，再重播涂装并确认挂件状态未改变。Carro 45 t（10113）的「故障」涂装可在「受到伤害」验证炮管、炮盾、炮塔和车体的网格闪烁与车体火花；火花体积较小，验证时把相机距离调到 5–35 米。挂件支持旧包按状态选择独立 GLB，以及新包按 `states[state].scene` 或 `variantScenes` 选择共享 GLB 内的场景。 节日加特林的九个状态可分别重播。验收时对照「车库」「巡视动作」「击毁敌车」与「开火」的动作和发射方向。挂件的有限发射层使用 `socketBirthPoses` 中的逐粒出生位置和四元数，飞行期间沿出生时的方向移动。装甲查看器默认选择「无车库」。展台从 `/garage/index.json` 读取主车库的光照和 `environment.webp` 作为环境反射。点选车库才请求该车库的 `scene.glb`。旧包缺少主车库环境图时使用中性探针。

传奇涂装使用静态模型预览，普通涂装保留可解析的静态颜色与遮罩图案，动态特效及未解析的材质变体提示预览受限。厚度、穿深和战场视图使用原有装甲数据及车辆姿态；外观挂件跟随已选车辆的部件节点。旧资产包缺少相应清单时，原有查看器仍可用。

涂装 GLB 可以同时包含骨骼、材质滚动和粒子。查看器在涂装或挂件被选中时推进这些动效，随炮塔和炮管挂点更新位置。切换选项后应移除旧动效。若有部分客户端事件无法在查看器触发，支持的内容仍会显示。「缤纷」可用来确认相应 `pattern-mips/` 资源已加载，并比较拉远镜头时的色彩细节。

选择特斯拉炮后切换「挂件状态」。车库效果按原动作延后约 7.3 秒，战斗待机才播放基础循环，击毁状态额外播放一次击毁动作，自身被击毁时停止粒子。重播会重置当前状态的时钟。

普通装甲展台采用真实方向光阴影。IS-4 自动门禁在离屏目标上只切换炮管投影，检查车体受光差异。地面接影绘制在履带几何底面下方。

网格粒子会读取导出器支持的最多 64 个透明度关键帧。旧包的 `alphaSteps` 用安全整数表示阶跃，包含无法精确读取的掩码时跳过该粒子层。`alphaSegments` 使用逐段阶跃标志，不受位掩码宽度限制。验收时检查挂件的粒子层是否完整出现，以及透明度是否在声明的关键帧处阶跃。

### 真实场景与多实例验收

用同版资产的 `version.json`、`manifest.json` 及实际文件作为当前和对照目录。装甲对照所选的车辆在两侧都应有 `tank/<id>.json`、`glb/<id>/model.glb` 与 `collision.glb`。挂件和涂装目录分别提供同一客户端候选包、各自的索引及本地清单。例子中的四个车型用于演示参数，实际验收可追加更多 ID。

```sh
node frontend/scripts/browser-scene-playback.mjs /current high 5
node frontend/scripts/browser-scene-playback.mjs /current --armor /previous /candidate/attachments /candidate/camouflage 10785 15697 19009 19537
node frontend/scripts/browser-scene-playback.mjs /current --isolation /previous /candidate/attachments /candidate/camouflage 10785 15697 19009 19537
```

第一条命令使用五份仓库回放，画质可选 `mid`、`high`、`ultra`。均衡画质先加载简模，再用播放器开关加载精细模型。报告中的 `loadingMs` 与 `optionalModelsMs` 分别计时。后两条命令使用高画质。隔离检查要求每份有射击记录的回放至少有一发能同时确定双方配置和姿态时间线，目标还须有可预览的挂件与涂装。无射击记录时仅核对主回放。工具使用本地固定版本 WASM 和按清单校验的资源，不访问个人回放账户。

断言失败或 WebGL 异常以非零退出。退出码 2 还包括回放降级、未核实的资源、控制台错误、部分支持和缺少对应配置。`absent` 列出不在该发布清单中的请求，和清单中存在但本机文件缺失或损坏的 `missing` 分开看。独立场景与车库命令见[候选包检查](../operations/agent-asset-origin.md#车库地图及外观包的交叉验证)。

人工核对时，先在暂停的回放里移动相机、切图观察水面，再在射击页快速拖动，确认迟到的射手不跳回旧帧。用外观预览对照驯鹿的车库淡入淡出、加特林开火后回到待机、无人机的跳弹与未击穿状态、切换车库后旧粒子不残留。逐项标明客户端版本、数据集和画质。自动检查不替代客户端画面对照。

### 4.1 本机免登录测试页（本地测试要求；**本机自备，不入库**）

**要求**：本地前端测试（本仓）**必须给出免登录的测试页形态**——个人回放的 3D / 射击不再卡
生产 Keycloak 登录（匿名仅对"已验证的官方示例"放行这两个能力，见 §5）。本页的修改**不是
仓库代码**：测试者在本机 checkout 上自备一个 dev-gated 登录桩，只存在于本机、**随任何
PR / commit 一律排除**（提交纪律见文末）。

**做法（本机自备）**：在 `frontend/src/composables/useAuth.ts` 加一个 dev-gated 登录桩——
`resolveAuthProvider()` 顶部命中时返回本机桩 provider（替代 Keycloak）：`authenticated = true`、
角色恰为 `['wotbtools-user']`（普通用户）、`sub` 固定 `local-dev`。URL 带 `?localuser=1`
即挂载，个人回放的 3D / shots 门禁（`ReplayWorkspace.canUseDemoCapabilities`）随之解锁。
参考实现（按此在本机重打；Agent 仓另留有本机补丁 `tmp_analysis/wotbtools_localuser_dev_stub.patch`，
gitignored、不入库）：

```js
// useAuth.ts —— dev 构建 + URL ?localuser 时以本机桩替代 Keycloak（本机自备，不入库）
const DEV_LOCAL_USER = import.meta.env.DEV
  && typeof window !== 'undefined'
  && new URLSearchParams(window.location.search).has('localuser')

function createLocalDevAuthProvider() {
  const claims = Object.freeze({
    sub: 'local-dev', preferred_username: 'local-dev', displayName: 'local-dev',
    realm_access: Object.freeze({ roles: Object.freeze(['wotbtools-user']) }),
  })
  return {
    name: 'local-dev', async init() {},
    get authenticated() { return true }, get tokenParsed() { return claims },
    token() { return '' }, login() { return Promise.resolve() }, logout() { return Promise.resolve() },
    async ensureToken() { return false }, onAuthChanged() { return () => {} },
  }
}
// resolveAuthProvider() 顶部：if (DEV_LOCAL_USER) return createLocalDevAuthProvider()
```

边界：

- **不提供任何真实凭据**：桩的 `token()` 恒空、`ensureToken()` 恒 false ⇒ 一切需要真
  实鉴权的后端调用（AI 复盘 / 上传 / 管理 API）照常 401，fail-closed 不变（§5）。解锁的
  只是**纯本机**能力（3D / 射击：解析与资产全在本机）。
- **不做任何权限升级**：角色仅 `wotbtools-user`；`wotbtools-admin` / `HoF-admin` /
  `tournament-admin` / `content-admin` 都只认真实 token claims。`?localuser=1` 不得用于管理验收。
- 生效条件：`import.meta.env.DEV` 且 URL 存在 `localuser` 参数（实现为 `.has('localuser')`；
  模块加载时读取，不持久化，每次都要带）；Keycloak 在本态下**完全不初始化**（不发
  check-sso / 不触任何网络）。
- 该本机桩必须保持独立命名、显式用途，不能给 `admin` 或其它产品 query 增加认证/授权副作用。

**提交纪律（硬要求）**：登录桩与其回归用例**不得随任何 PR / commit 提交**。提交前自查：

```bash
git diff --stat            # useAuth.ts / useAuth.providers.test.js / src/test/useAuthTestHelpers.js 不应出现本机登录桩相关改动
# 或提交前直接还原（补丁在 Agent 仓 tmp_analysis/ 有留存，可随时重打）：
git checkout -- frontend/src/composables/useAuth.ts frontend/src/composables/useAuth.providers.test.js frontend/src/test/useAuthTestHelpers.js
```

## 5. 能力分层：本地能全用什么，什么要真角色

装甲查看器的涂装和挂件使用可搜索的图卡窗口。11.22.0 候选按客户端稀有度分组排序，显示名称取客户端原文键在简中、英文和俄文中的对应文案。打开 IS-4，检查传奇涂装排在通用涂装前，选择 Skilled 后拖动炮塔。打开挂件窗口检查名称、排序及适用范围。关闭车库展示期间，可以在展台拉远并旋转视角检查车辆。

射击复现读取同一发的服务器弹种。具有地形终点与爆炸反馈但缺少装甲命中令牌的发次，在地形轨迹视图显示落点和实际伤害，列表仍保留受影响车辆。

**普通登录用户即可使用**（数据链全在本机，无需 admin role）：3D 回放、射击分析 / 复现。**装甲查看器匿名可用**（Tankopedia 详情入口卡对全员开放，深链不设登录门）；**地图预览页自 2026-11-30 起匿名可用**（页面与地图清单不设登录门，2026-11-30 前需登录）。匿名可用数据、2D、地图预览与装甲查看器，并可看到全部四个能力标签（赛后数据 / 回放 / 射击分析 / AI 复盘）；已验证的官方示例额外匿名放行 3D / 射击，仍受各自连通性门禁约束，普通重选、追加、清空与 Android 导入撤销示例资格。匿名个人回放进入受限能力不会加载实际 pane、对应解析或资产；全部 AI（包括官方示例）仍要求真实登录，示例资格不放行服务端写操作。**本机验收免登录**见 §4.1（本机自备登录桩 + `?localuser=1`，仅 3D / shots 等纯本机能力；该改动不入库）。

**需要真实 realm 角色**（前端与后端都按真实 token claims 鉴权）：

| 功能 | 端点 | 需要的 realm 角色 |
|---|---|---|
| 用户管理 | `/api/admin/users/**` | `wotbtools-admin` |
| 名人堂管理 | `/api/admin/hof/**` | `HoF-admin` 或 `wotbtools-admin` |
| 联赛积分管理 | `/api/admin/tournaments/**` | `tournament-admin` |
| 推荐内容管理（含 UP 等级） | `/api/admin/recommendations/**` | `content-admin` |
| AI 复盘 | `/api/ai/**` | `wotbtools-user` 或 `wotbtools-admin` |

角色只能在 **Keycloak Admin Console** 授予（本仓只 provision realm JSON，没有授予 UI）。前端
Keycloak 配置是硬编码的生产（`auth.wotbtools.com` / realm `wotbtools` / client `wotbtools-web`，
见 `src/platform/browserAuthProvider.ts`），本机没有"本地 realm"开关。

## 6. 自检探针（不看画面）

- **版本比较**。用 Agent 静态资产服务提供两份已登记且有逐车、逐图变化的 dataset。从 WotbTools 的 `frontend/` 运行 `node scripts/browser-version-compare-compute.mjs`。可用 `WOTB_VERSION_DIFF_URL` 和 `WOTB_VERSION_DIFF_ASSETS` 指向实际端口。门禁确认旧比较接口不可用，再在浏览器 Worker 内算出摘要、逐车和逐图结果。
- **车辆列表与模型负载**。用超过 12 辆车的差异展开新增、移除、参数和装甲分组，各组每页最多 12 辆，分组标题保留总数，超出一页可按名称或车辆 ID 搜索。各车辆卡片独立展开。翻页或筛选应卸载离开列表的卡片，返回时恢复各卡展开状态。装甲预览随视口加载，离开视口或切换版本应释放场景。快速换车时检查 GLB 下载和解析合计最多 2 个进行中，取消的解析完成后释放。摘要只取 JSON，按哈希去重后普通输入最多并发 8 个，大于 4 MiB 的索引与场景输入共用另外 2 个名额。前端保持同一资产基址，来源由网关按发布索引确定。
- **更新版本比较器**。`frontend/src/version-compare/engine/sources.zip` 保留上游 Agent 的原始文件和相对路径。更新时从目标提交提取 `source.json` 列出的文件，在临时目录按原相对路径打包为 ZIP，并更新 `source.json` 的 `ref`、`archiveSha256` 与 `files` 逐文件 SHA-256。Vite 在构建时验证 ZIP 与逐文件哈希（失败即拒绝构建），浏览器门禁检查比较行为。Pyodide 运行时由锁定的 pnpm 依赖随 Web、Android 和桌面分发。

- **资产面**：`curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8123/index.json` → `200`。
- **引擎**（dev server 在跑）：

  ```bash
  REF=$(python3 -c "import json;print(json.load(open('deploy/agent/source.json'))['ref'])")
  curl -s -o /dev/null -w '%{http_code}\n' "http://localhost:5173/wasm/$REF/wotb_replay_wasm.js"   # 期望 200（带 ?import 也应 200）
  ```

- **场景**（浏览器控制台，`?debug`）：
  - `window.__gdbg.layers === true` —— 分层地表就绪；
  - `window.__pbV.filter(v => v.glb).length` 等于车辆数 —— 车模 GLB 全部挂上。
- **装甲判定快照**（`?view=agent-armor&…&armordebug=1`，仅 dev）：每次点击判定后，
  右下角出现 `#armor-debug-panel`（可「复制 JSON」），同一对象在
  `window.__armorDebugLast`，控制台另有 `[armor-debug]` 行。快照含 URL、坦克/配置、
  弹种、装备、相机位姿/FOV、点击 NDC、命中点/距离/入射方向、逐层原始命中、确定性
  结果、完整概率层链与卡片文案，便于按用户描述的情形复现。生产构建
  （`import.meta.env.DEV === false`）不挂载该面板，URL 参数无效果。

- **装甲原始像素对照（#711）**：热力图开启后调用
  `window.__armorRicochet.readPixels({x, y, width: 3, height: 3})`，参数为 viewport
  左上角 CSS 坐标；内部按 canvas rect / drawing-buffer 换算，并统一 readPixels 的 Y 方向。
  返回值含逐像素板索引（查 `identities` 得 meshName / plateId）、原网格局部 triangleId、
  原始 cls / rcDiag / probability，以及相同像素中心射线的 CPU 首命中和完整续飞层链。
  GPU 与 CPU 的 triangleId 均为原网格局部索引；CPU 另带 pack 全局 `slot`。
  同步 pass 使用全分辨率、单样本浮点 RT、NoBlending、最近邻、无色彩转换；第一遍固定 ID
  绕过续飞，随后读取真实 PBR 判定、跳弹世界坐标和反射方向；`cpuAtGpuInput` 使用 GPU
  实际几何输入再次模拟，区分光栅插值差异与求交差异。探针保留当前 Primary 的深度预通道，
  因而可检查其遮挡差异。`covered=false` 表示分类 pass 未写片元，不可解释为正常无续飞。
  `rcDiag`：0 正常无续飞、1 续飞击穿、2 续飞被挡、3 取数预算、4 层上限、5 DDA 步数上限。
  非跳弹像素的 cls 为显示分类，CPU `skip` 标记不参与续飞等价比较；不要把零对照样本当作通过。
  探针需要 `EXT_color_buffer_float`，不支持时显式报错；仅按需分配临时 geometry/material/RT，
  `finally` 恢复材质与 renderer 状态并释放临时资源。`readbackMs` 是同步 CPU+GPU 读回墙钟时间，
  **不是 GPU 热力图帧耗时**。大 ROI 的 CPU 对拍很慢，先单点、再小块连续采样。
  `info().gridGeneration / poseMatchesGrid` 可检查姿态同步：相机运动不重建网格；源矩阵变化后，
  网格必须在 RT1/RT0/Primary 之前完成重建，失败时所有通道统一关闭续飞。
  鼠标 5 px 内微动保持点击语义且不改炮塔/炮管角度；超过阈值才进入瞄准拖动。
  原始数据不能证明最终半透明画面的视觉效果，3D 画面仍由用户实际设备验收。

## 7. 故障对照

| 症状 | 原因 | 处置 |
|---|---|---|
| 回放能播，但地图/建筑/车模全没；控制台「资产源未配置」 | 资产面没接上 | §2/§3：`.env.local` + **重启 dev server** + 8123 在跑 |
| 同上但错误是 404 | 8123 起在了错误目录（根按 cwd 解析） | 到 Agent 仓根目录重启 |
| 同上但 `.env.local` 明明是对的 | URL/localStorage 里残留非空 `?assets=` | 带一次空 `?assets=` 清除 |
| 3D 回放/射击/装甲查看器"引擎加载失败"，`/wasm/<ref>/…` 404 | `source.json` pin 与 `common/assets/wasm/` 不一致（bump 后没重跑） | `bash scripts/fetch-agent-wasm.sh` |
| dev 下 `/wasm/*.js?import` 500 | Vite 拦截 publicDir 里的 .js（回归） | 检查 `vite.config.js` 的 `local-dev-public-wasm-as-module` 中间件 |
| pin 与产物都已更新，浏览器里却仍按**旧 ref** 跑（修复"不生效"） | Vite dev 的 define 表在**服务启动时**固化进 client/env.mjs 与页面全局；F5 只刷新页面不换 ref | 重启 `pnpm run dev`；可用 `/node_modules/vite/dist/client/env.mjs` 内的 `__AGENT_WASM_COMMIT__` 值核验当前 ref |
| 个人回放直连 `?view=agent-replay` / `agent-shots` 显示登录提示 | 当前未登录且所选文件不是已验证官方示例 | 普通账号登录，或选择官方示例；**本机验收免登录：按 §4.1 自备登录桩并加 `?localuser=1`（本机自备改动，不入库；仅解锁纯本机能力）**；`agent-armor` 本身匿名可用 |
| admin 页面能打开但数据 401/403 | 当前 token 缺少后端要求的真实 realm role | §5（使用具有对应角色的测试账号） |

## 8. 自动化测试与门禁

- 先跑与改动直接相关的：`pnpm exec vitest run <related-test-files>`；多文件 feature 再跑对应 suite；
  全量 `pnpm test`。不因小改动重复跑全量测试或 build。
- 浏览器门禁（真实 Chrome；**完整清单以 [`../../frontend/package.json`](../../frontend/package.json)
  的 `test:browser-*` scripts 与 `../../frontend/scripts/` 下的 gate 脚本为权威**，新增 gate 随其特性一起落地；改对应代码时保持通过）：
  - `pnpm run test:browser-layout` —— Playback 布局（PC / tablet / mobile 实际 CSS geometry 与 form isolation）。Chrome 若在用例开始前未发布调试端口，脚本清理首个进程和临时配置后重试一次。第二次启动失败或任一布局断言失败时，门禁返回失败；
  - `pnpm run test:browser-hof-admin-tabs` —— HoF 管理页吸顶标签栏与审核交互。Chrome 调试端口启动超时后以干净配置重试一次。第二次启动超时或用例失败时，门禁返回失败。
  - `pnpm run test:browser-mobility-readings` —— 机动读数的滑轨几何、快慢正反拖动、Alt 浮层滚动、触屏和大屏；可用 `CHROME_BIN` 指定浏览器，`MOBILITY_EVIDENCE_DIR` 保存截图、输入记录和带时间戳的录屏帧。CI 接入 `Browser fast gates`；原生 Windows Edge 菜单行为需在对应浏览器另验。
  - `pnpm run test:browser-mobility-picker` —— 使用 747 辆确定性夹具，真实应用与 portal 覆盖 440×956、360×640、390×844 的原生触摸和桌面；检查筛选可见可滚、完成后结果列表实际 `scrollTop` 变化、搜索/隐藏草稿/位置保留、Escape 焦点和确认添加。筛选滚动用例固定子面板测试视窗为 320px，先断言内容实际溢出，再以原生触摸验证；设备 CSS 视口保持不变，440×956 另有禁用滚动的负向对照，避免字体差异使不溢出的内容被误判为滚动失败。`PICKER_EVIDENCE_DIR` 保存截图、事件和几何 JSON；`PICKER_WIDTH` 可只选一个已定义宽度。修前对照在原始 main 的独立 worktree 中运行同一脚本并设置 `PICKER_BASELINE=1`。桌面触摸模拟不证明 Android / iOS 真机、系统输入法或系统返回键行为。
  - `pnpm run test:browser-interaction` —— 交互（hit target、pointer-events、capability 切换、认证门禁、播放控件）。CI 按同一场景清单的下标取模分四片并行。Chrome 关闭分页后，待处理和后续的分页命令会立即报错，Chrome 未回复的单条命令最迟 90 秒退出。
  - `pnpm run test:browser-armor-mobile` —— 装甲页三档布局与触控；选车弹窗与坦克百科共用 `TankCatalogMenu`，门禁通过真实名册响应覆盖共 121 张卡片（共享增量列表首屏 48，滚轮/哨兵/加载更多续页），在四季主题下（picker 全视口矩阵由 `summer` 代表，主题值断言由专用冬季场景承担）检查图片框、车型名和元数据不裁切、首末车型名实际可命中、内部滚动不带动外层页面、真实关闭按钮点击与弹窗关闭状态；手机上检查搜索框与筛选入口 44px；横屏短视口场景从场景根读取 `--hit-min-comfortable`（常规 44 / 紧凑 40）作为触控下限，筛选 chips 打开 sheet 后四个筛选控件可用，并覆盖 4K、筛选和视口扩大时的名册补齐。夹具只验证图片框几何，不证明真实缩略图加载或 3D 视觉效果。不带参数时跑完整 35 个场景；CI 用 `--shard 1/4` 至 `--shard 4/4` 分四片并行，本地可写 `pnpm run test:browser-armor-mobile -- --shard 1/4 [场景名]`，先按名过滤再分片，分片参数非法时直接失败。
  - `pnpm run test:browser-armor-aiming` —— 瞄准 / 指针交互；部位取样同时检查几何分类与
    `elementFromPoint` 实际命中 canvas，避免选车按钮等面板遮挡导致手势误入弹窗。
    既有像素扫描单测覆盖按钮 / 弹窗遮挡及空命中，浏览器门禁用临时覆盖控件验证重新取样。
    结果卡锚定也在这里用真实布局验证：先等相机 damping 停止，再追加页面滚动夹具，
    断言 `#traj-info` 的纵向位移跟随 canvas 的 `getBoundingClientRect()`（源码正则守卫
    不能证明定位函数真的执行）。
  - agent 运行环境起不了 Chrome 时：明确说明并交给 PR CI（本机起不来 ≠ 改动有问题）。
- 交互夹具的 Vite 依赖缓存隔离在 `node_modules/.vite-browser-interaction`，避免带 stub 的模块图使正在运行的开发页报 `504 Outdated Optimize Dep`。额外本地 smoke 也应使用独立 `cacheDir`；遇到旧缓存失效，停掉冲突实例并用 `pnpm run dev --force` 重启开发服务。
- 无 GPU 的隔离 Chrome 夹具显式使用 SwiftShader 软件 WebGL。`browser-chrome.mjs` 的 `--enable-unsafe-swiftshader` 只用于受控本地测试页面，不改产品设置，也不能用来代替真实 3D 视觉验收。缺 WebGL 导致 fixture 无法建场时，先区分运行环境失败与布局断言失败。
- 其余按需：`pnpm run typecheck`、`pnpm run build`、`pnpm run verify:agent-wasm`（build 后核对
  `/wasm/<ref>/` 与 pin 一致）、`pnpm run lint:css`。

### 版本变更页的视口与主题回归

首页和比较页默认从目录指定的正式版对比最新超测版。没有超测版时沿用相邻正式版。URL 明确指定的有效版本对优先，交换版本后保留用户选择的方向。

从 Agent 仓根目录启动静态资产服务，在 8129 端口提供版本目录与已登记资产。WotbTools 在浏览器 Worker 中运行随前端分发的比较引擎。

```sh
node scripts/serve_asset_pack.mjs 8129 release/asset_pack release/datasets
```

按 §4.1 启用免登录测试页并在 5199 端口运行 WotbTools，然后执行 `node scripts/browser-version-diff-mobile.mjs`。可通过 `WOTB_VERSION_DIFF_URL` 和 `WOTB_VERSION_DIFF_ASSETS` 指定这两个服务地址。

检查使用 `11.21.0_1 → 11.22.0` 的真实本地资源，覆盖 320 × 667、390 × 844、844 × 390 和 1280 × 800，以及冬、春、秋、夏四个主题。检查首条导航及文件差异图标、卡片底色、版本控件同排、交换后即时更新，以及首屏仅显示摘要和分组。断言固定版本对至少有两张装甲卡片并检查两张卡片可同时展开，再检查分界线手柄、触摸范围、装甲预览标注，以及 Lorraine、M47 和 TVP VTU 的实际参数行。门禁同时检查 Donnola 的金币车 → 收藏车和移动隐蔽变化。科技树布局由 `node scripts/browser-techtree-layout.mjs` 检查。

版本对比的逐车卡片按车辆 ID 汇总百科参数、装甲、研发配置和装配可用性。涂装、挂件、车库和语音按物品分组，
适用车数只用于外观条目的范围摘要。使用 `11.22.0 → 11.22.0_1` 检查 Vickers Light 的新增涂装和预览更新
只出现在外观区，车模变更留在坦克区。炮管耐久只有在两侧均有数值且发生变化时才进入车卡。单侧缺值按配置数汇总到数据说明，交换版本后仍按此规则处理。
研发模块增删和发动机条目中的客户端名称键只从已校验的两版目录中查找同车、同国别、同模块类别和同 stem 的唯一译名。找不到唯一名称时保留原键，译名不参与差异配对。
使用 `11.21.0_1 → 11.22.0` 检查 Lorraine 120 Alby 的新增可用消耗品与参数同卡，以及北极漂移只出现一次，
标记涉及 593 辆坦克。精确选择 `11.21.0 → 11.22.0` 时，外观区提示旧版缺少比较目录。

每次进入比较结果先呈现摘要和分组计数。展开分组呈现紧凑的车辆列表，展开单车后才加载该车的参数、装甲预览或新增／移除车型资料。Worker 在生成摘要时复用参数展示规则，标记哪些车辆有可展示的内容。当前组的单车结果可重复使用，切换版本对后只接受新组结果。读入资产时，短暂的连接失败、429 和部分 5xx 可从同一地址重试，每份输入仍按版本清单校验 SHA-256。装甲卡显示对比预览窗口，参数卡展示全部参数行。
研发模块与炮塔/炮管组合的新增/移除也直接出现在车卡上，不依赖详情弹窗；
只有这类增删、没有数值行变化的车辆不会从列表里消失。
未映射到百科参数的研究玩法字段（散布系数、地形阻力等）同样保留在车卡上；
模型原点、碰撞盒、炮塔挂点、车体偏移和节点编号仅保留在原始差异中。标签、价格和解锁信息不计为玩法参数。
Donnola 的移动隐蔽 14.6% → 28% 与装填时间、炮塔生命值直接可见。
没有可见参数行的车辆仅在车模资源更新时列在参数列表末尾。独立装甲分组仍按原始装甲差异显示。
原始研究标签不参与百科参数展示。页面只在车库条目提供缩略图路径时取图，
本地预览使用节日车库 480 × 270 的 WebP 检查该路径。

### 单发击穿判定的加载回归

`cd frontend && pnpm run test:browser-armor-shot-readiness`：复用浏览器门禁的应用/资产夹具，
验证弹药延迟时保持加载、不执行零穿深判定；弹药返回后按本发弹种自动完成首次判定；
初始化期间选车入口禁用且显示说明，就绪后恢复；离开页面后的迟到响应不覆盖新查看器；
弹药数据无效时显示“弹药数据”阶段错误，重试可恢复；目标加载失败的重试复用已就绪弹药，
恢复同一射手模型时也复用车辆 JSON，避免重复请求。
同时覆盖普通检视的配置弹表来源、深链选弹与无效下标回退、受击方换主炮不影响
射击方弹表（同车型也一样），以及单发复现的射手 `scfg` 弹表与回放选弹隔离。
突击弹场景在距离滑杆启用且显示突击弹伤害倍率后才输入 51 m。模型就绪与距离状态
更新各自异步完成。距离操作后继续检查中心距预估、实际命中距离及两处伤害倍率。
这条门禁由 `ci-frontend.yml` 的 `browser-medium` job 执行，随前端 PR 自动运行。
这条门禁负责异步初始化与销毁，独立于瞄准手势和移动端布局门禁，不做 3D 画面验收。
macOS 可指定 `CHROME_BIN='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'`。

单发检查的执行顺序是：射手弹药就绪 → 目标模型与配置就绪 → 恢复本发姿态和弹道、选弹
→ 更新世界矩阵 → 击穿判定。网络耗时不会被固定等待时间替代。缺失弹药不应显示为穿深 0
或模拟结果 `-`；加载失败可重试。此顺序修复不改变穿深公式，也不保证本地模拟与服务器结果
逐发一致；二者仍受回放数据精度和模拟模型差异影响。

**射击方弹表是独立状态**：射击方弹表只来自显式 `scfg` 或其自身默认顶级配置
（`configs` 末位，与 HUD/编辑器/fetchShells 同口径），不从受击方 `config` 推导；
受击方换炮/换发动机/换履带都不改变射击方弹表与选中弹种，只有射击方自己换炮才
重载弹表并清 `shell`。受击方装甲几何随之变化导致的判定结果变化属正常现象。

`shell` 保留为从 0 开始的弹表下标：上述普通检视对应射击方弹表，两个模型与配置完成后
恢复 URL 选弹；越界、负数、无效下标回退第一项。用户手动切换受击方配置时保留下标；
射击方换炮时清到新弹表第一项。单发复现则对应射手 `scfg` 弹表，回放 `shell_id` 的
自动匹配优先；目标 `config` 同样不参与射手弹表。

当前弹药缺失/无效仍采用页面级失败策略，普通装甲查看入口也同样处理，可通过重试恢复；
暂未提供仅保留模型、禁用弹药相关功能的降级模式。初始化先加载弹药再加载目标模型，
慢网络下首次模型显示会承担两阶段串行耗时，以保证首次判定只使用就绪数据。

## 9. 边界（必读）

- **视觉验收归用户**：agent 不驱动浏览器看 3D 画面、不以截图作验收证据；本 runbook 的探针都是
  协议/控制台级。
- **不提交**：`common/assets/wasm/`、Agent 仓 `release/asset_pack/`。
- **生产远端模式**（`dev:production-remote`）只使用明确获准的账号与数据，不上传测试或敏感数据。

## 射击复现的交战距离

Agent 标记 `quality.hit_attribution_ambiguous` 时，能由 method38 确认的原生判定继续显示。
无独立受击证据的连发在列表和 3D 世界视图均显示「命中归属未知」，不计入命中率分母。可用 Pz. II J 原回放在 71.252 秒核对该质量提示。

射击复现的交战距离取服务端解码的弹道折线长度（`ball_a → via… → ball_b` 折线总长，包含跳弹续飞段），而非相机距离；静态装甲检视则保持相机到命中点的距离。本地验证最快方式是通过 `storeShotsForViewer()` 注入夹具射击数据（参见 `frontend/scripts/browser-armor-shot-readiness.mjs`）。


## 3D 性能诊断

在回放或地图预览页面的 URL 加 `?perf`，打开开发者工具控制台。场景建立后可执行：

```js
__pbPerf.reset()
__pbPerf.startCapture({ scenarioId: 'recorder-armor-on', durationMs: 60000 })
// 固定片段与镜头路径播放后
const capture = __pbPerf.stopCapture()
const snapshot = __pbPerf.snapshot()
__pbPerf.report()
```

`scenarioId` 使用不含玩家、路径、令牌或资产 URL 的标签。结果只留在本机；将数据交给他人前仍需检查内容。采集到时或达到容量停止；场景失活时不能启动采集，采集中发生失活、清空或切换文件、画质或装甲设置变化时会标记中断，不能当作完整基准。`snapshot()` 的短窗口最多 240 帧；capture 的分位数使用实际 capture 样本。各指标分开阅读：帧间隔、CPU 提交、GPU 异步查询与加载等待不是同一种耗时；GPU 查询器状态包含 `not-initialized`（渲染器尚未创建）；每帧 `gpuStatus` 区分 `pending`、`complete`、`unsupported`、`context-lost`、`disjoint`、`invalid`、`dropped` 与 `error`；无可信结果时耗时为 null。`gpu_total_ms` 仅为成功测得的 render pass GPU 耗时之和，并非完整 GPU 帧耗时；部分结果或任一必需查询失败时总量为 null，不能把缺失 pass 当作 0。`snapshot().annotation` 和报告读取现有标注统计，不将其转换为帧分位数。RT 的 `colorEstimateBytes` 仅估算颜色纹理，不代表实际显存。

严格比较前记录构建 SHA、WASM 身份、回放内容摘要与时间区间、相机路径、画质、viewport/DPR、设备及 GPU、资产版本。资产版本未自动取得时人工核验并记录来源；身份不完整时不能声称条件一致。首次使用与预热稳态分别采集；稳态预热后每组测 60 秒、至少重复三次，`armorhl=0/1` 同片段交替运行，同时记录温度和电源状态；另做 `?perf` 开关对照评估探针开销。Browser 和 Android 真机的画面、后台恢复与资源变化需人工验收，mock 或自动化测试不能替代。


### 验证批量 3D 切场

在已准备真实 WASM 和地图、车模资产的本机测试服务上打开工作台。下面的命令在 `frontend/` 运行，`$files` 按希望测试的打开顺序传入不同回放的绝对路径，输出目录须尚未存在。测试服务可以替换登录边界，解析器、资产请求和 WebGL 渲染器须保持真实。

```powershell
node scripts/browser-replay-batch-lifecycle.mjs --origin http://127.0.0.1:5190 --out ../tmp/batch-run-1 --rounds 2 --deadline 200000 @files
```

每轮正序再反序，重合端点只计一次实际加载。单文件运行可先检验独播。采集器通过文件管理列表匹配源文件，逐场核对 SHA-256、Ultra、当前会话的首帧事件及画布采样，保存 JSON 和 CSV。错误、超时、身份不符、降级或无法取得画布样本会使进程返回非零。比较同一回放的耗时前须核对浏览器、资产版本、缓存状态和探针模式，并复核可选资产问题。画布多色采样只证明有内容绘制，地图和车辆显示是否正确由真机复核。

在手动诊断中，`?perf` 下的 `window.__pbPerf.loadSnapshot()` 可读取本场阶段事件、工作台重条目、车模模板和地图/车模物理任务数量。切场后仍占槽的旧任务计入 `draining`；`active` 包含它们。完整帧统计仍由 `snapshot()` 提供。

### 复测跟随视角的 CPU 长帧

准备与 `deploy/agent/source.json` 匹配的 WASM 于 `common/assets/wasm/<ref>/`，并在 `frontend` 安装锁定的依赖。从 `frontend` 启动本地页面，以下为 PowerShell 示例。

```powershell
$env:WOTB_ASSET_PROXY = 'https://assets.wotbtools.com'
$env:VITE_ASSET_BASE_URL = 'http://127.0.0.1:5190/__assets'
node ../docs/research/testing/3d-perf-728/scratch/dev-server.mjs
```

同一脚本支持 `--build` 和 `--preview`。在独立工作树的 `frontend` 目录沿用上面的环境，先构建再预览即可测本机生产包。两种模式均沿用测试登录替身和真实渲染器。使用其他端口时同步设置 `PORT`、`VITE_ASSET_BASE_URL` 和采集端 `ORIGIN`。

另开终端，从仓库根目录解析脚本路径，然后切到本机采集目录。原始帧、设备、回放和资产身份写到该目录的 `out/`。

```powershell
$env:VW = '678'
$env:VH = '298'
$env:VDPR = '1.25'
$env:DATASET = '11.21.0_1'
$env:BENCH_ASSET_ROOT = 'http://127.0.0.1:5190/__assets/v/11.21.0_1'
$scripts = (Resolve-Path 'docs/research/testing/3d-perf-728/scratch').Path
$runner = Join-Path $scripts 'run.mjs'
$captures = New-Item -ItemType Directory -Force (Join-Path $env:TEMP 'wotb-perf-728')
Push-Location $captures.FullName
foreach ($round in 1..3) {
  node $runner follow-mid 6 --fixture=example --secs=30 --run-id="before-$round" --tag="before-$round-"
}
node $runner follow-mid 6 --fixture=example --secs=30 --run-id=stacks --profile --tag=stacks-
node (Join-Path $scripts 'prof.mjs')
Pop-Location
```

6 是 CDP CPU 降速倍率，报告另记实际回放速度。预热后锁定镜头、回放时间区间、画质与数据集，记录软件/硬件渲染器、舞台像素和 DPR。硬件基准遇软件渲染会退出。mid 默认绘制简化车辆，高档位另验真实车辆 GLB。用 `--secs=60` 运行正式稳态组，`--no-perf` 采无场景探针的外部 rAF 对照。各轮独立打标签保存，plain/profiled 分开统计。跨工作树使用 `ORIGIN` 指向被测页面，并用 `BENCH_SOURCE_ROOT` 指定实际提供页面的检出，用于记录 HEAD 和已跟踪前端差异摘要。新增文件要另记版本。

生产包归因使用诊断模式 `--profile --trace --run-id=...`（会加载 `?perf`，因此**不能**与 `--no-perf` 混用），本机 `out/traces/` 保存 Chrome 时间线，`prof.mjs` 以同一时钟对齐 rAF 最慢 1% 的采样栈。该模式在隔离测试页临时测量 DOM 布局读取及 GL 缓冲提交。评分另跑 `--no-perf --cpu-metrics --run-id=...`，以 Chrome 主线程 TaskDuration 和样式重算次数除以同窗 rAF 帧数；评分路径还会独立校验生产包入口摘要、输入文件、相机、画质和 3D 画布像素，缺少 `BENCH_ASSET_ROOT` 或 `BENCH_ENTRY_SHA256` 会直接失败。评分会在整个计时窗口检查画布哈希变化；变化间隔超过两个允许的采样间隔即拒收，并报告同哈希样本跨度与变化最大间隔。固定回放片段执行 `--verify-resize` 可在计时结束后对比两档视口和 DPR 的名牌状态、逻辑位置与截图。

`?perf` 记录实际场景的三角数、DPR、动态分辨率开关、回放速度以及 >200 ms 帧数。可读的资产版本印记提供数据集 ID 和内容摘要；本地包缺印记时两项为空。地图预览用 mapId，回放用内容摘要。中途改速或切换 dynres 会中断 capture。旧 `renderMs` 保留原区间，`reflectionUpdateMs` 是水面更新的 CPU 区间，`mainSubmitMs` 是主绘制提交区间；有有效 GPU 查询的水面帧记录 `gpu_reflection_ms`。水面折射当前尚未实现（各画质档 `water.refraction` 均为 `false`），因此当前 `gpu_reflection_ms` 仅计镜像反射 pass。
