# WoT Blitz Tools - Java 主线

`java/` 是项目主线。基于同一套 Java 核心能力交付：

- **Web 版**：Spring Boot 4 后端，Vue 3 前端。**服务器没有 parser**：回放解析（上游 Rust Core WASM）与汇总 / 评分 / 导出 / 2D 数据都在浏览器完成，后端只负责存储、去重、授权、名人堂记录与 AI 编排（见 `../docs/architecture/replay-pipeline.md`）。

当前 Web 版已实现。

## 模块

| 模块/目录       | 说明                                                           |
|-------------|--------------------------------------------------------------|
| `wotb-core` | 共享模型（`Battle` / `PlayerResult` 事实形状）、车辆库映射、AI 复盘用的客户端投影解码（`ReplayFactsCodec`）与分析（evidence / feature / timeline）；不解析回放 |
| `wotb-ai`   | 独立 ai-service（AI 复盘与管理员积分赛截图识别） |
| `wotb-web`  | Spring Boot 4 REST API + PostgreSQL/Flyway/Keycloak，监听 `8087`（管理端口 `8088`，Actuator/Prometheus） |
| `frontend`  | Vue 3 + Vite + Vue Router 前端，单文件组件，开发端口 `5173`                   |
| `keycloak-wargaming-provider` | Keycloak 26 自定义 Identity Provider：Wargaming.net 登录 SPI（Provider ID `wargaming`，region 配置 ASIA/EU/NA → 官方 host 白名单：认证 `api.worldoftanks.*/wot/auth/`、账号 `api.wotblitz.*/wotb/account/`；ASIA/EU/NA 三个实例） |
| `deploy/test-keycloak-tofu.sh` | 独立 disposable PostgreSQL + Keycloak + local OpenTofu state 的 Keycloak realm 集成 smoke |

> 车辆库 `common/tankopedia-tier{1..10}.json` 与地图名映射 `common/map_names.json`（仓库根的共享目录）都会在 `wotb-core` 构建时自动复制到 classpath，无需在模块内再放副本。

联赛直播回放目录由 `wotb-web` 的 tournament 域内 `Broadcast*` 独立管理，公开 API 为
`/api/tournament-broadcasts/**`，管理 API 为 `/api/admin/tournament-broadcasts/**`（联赛管理员
`tournament-admin` 或全站管理员 `wotbtools-admin`）。它不关联积分榜赛事，五服／季赛／分类／根节点规则见
[功能契约](../docs/features/league-broadcasts.md)，可选 COS 封面配置和回收见
[运维说明](../docs/operations/league-broadcast-covers.md)。

bilibili UP/视频推荐使用独立 `creator` 域（Flyway `V35` 建立简版目录与无上传者图片回收台账，`V36` 改用事务级 advisory lock，`V37` 扩展为 `UP`/`VIDEO` 统一推荐目录），公开目录为 `/api/recommendations`（含 `/api/recommendations/categories`）；管理员在 `/api/admin/recommendations/**` 使用 `content-admin` 维护 `UP`（1–20 位纯数字 UID）或 `VIDEO`（`BV` + 10 位 ASCII 字母数字）条目、1–5 整星（默认 3，显示分数为星级×2）、分类、UP 专属实力等级与图片。旧 UP-only CRUD/格式适配已移除，既有图片仍由 `/api/creators/avatars/{id}` 读取；该角色不授予积分赛管理，`tournament-admin` 也不拥有内容管理权限。
UP 头像与视频封面随表单一次 multipart 提交（`payload` + 可选 `image`，`imageAction=KEEP|REPLACE|REMOVE`），缩放至最长边 256px（≤512 KiB），仅存小图；UTC+8 每日 04:00 回收未引用满 24 小时的图片。
推荐图片与联赛封面共用 `wotb.images.provider`（环境变量 `BUSINESS_IMAGE_PROVIDER`，默认 `cos`，支持 `cos` / `oss`）及对应存储凭据，使用独立前缀/namespace（`wotb.images.avatar-prefix`，默认 `creator-avatars/`）；完整规则见 [Bilibili UP 与视频推荐](../docs/features/bilibili-creators.md)。

`wotb-web` 还包含以下独立业务域与接口：
- **`battledata`**：匿名战斗数据采集 `POST /api/battle-data`（限流与去重，返回 201/204），站点管理员通过 `GET /api/admin/battle-data/{summary,battles,battles/{id}}` 检索汇总与明细（`wotbtools-admin`）。
- **`aireviewfeedback`**：登录用户通过 `POST /api/ai-review-feedback` 提交 AI 复盘反馈，站点管理员通过 `/api/admin/ai-review-feedback/**` 分页筛选、查看原文、更新 `PENDING`/`FIXED` 状态与硬删除（`wotbtools-admin`）。
- **`sitefeedback`**：登录用户通过 `POST /api/site-feedback` 提交站点反馈，作者侧通过 `/api/users/site-feedback/**` 查看列表/未读数/线程、回复与标记已读；站点管理员通过 `/api/admin/site-feedback/**` 管理状态、回复、已读与硬删除（`wotbtools-admin`）。
- **`observability`**：客户端观测事件上报 `POST /api/observability/events`（匿名允许、可选携带 JWT，返回 204 并受限流保护）。
- **新手引导记录（`user` 域）**：`GET /api/users/onboarding` 与 `PUT /api/users/onboarding`（需登录），读写当前账号的新手引导完成/跳过记录（`coreEpoch` / `disposition`）。

## AI Review Harness（双 Call + Team structured result）

随机战个人复盘（ZH）在重建与特征可用时走 `TacticalReviewHarness`（双 Call）：Call #1 用双方阵容 + `common/tank_tactical_profiles.json` + 地图语义（`common/map-semantics/*.semantic.json`，由 `map-semanticizer` 从 Wot Blitz 客户端 SC2 + heightmap 解码生成）建立赛前战略基线（不含任何战斗结果），Backend Evidence Skills（HpMomentum / EngagementTrade / LocalSupport / DeathCascade / Route / CriticalWindow）输出确定性战术证据，Call #2 按 Priority Bookends 对照「预期 vs 实际」输出复盘，输入含走位/区域时间线、逐次对炮明细、≤8 个关键决策窗口完整证据与口语化语气约束；随机战斗不评判 MVP/战犯。任何前提不满足自动降级旧单 Call 路径；EN/RU 保持旧路径。地图战术语义层（`MapTacticalSemanticsRegistry`）：按 `mapCodes` / `mapId` / token 边界别名查询，未收录地图明确 UNKNOWN（禁止编造区域语义）；语义数据 `displayName` 用 `map_names.json` 的 en 名（未收录回退 mapId），Call #1 语义段显示可读地图名 + 内部 code；语义 AREA 标注 `gridRegions`（GRID_REGION_1~9），与 `MapRegionResolver` 同一坐标约定（±250 m → 500×500 → 3×3），回放定位与地图语义共用同一九宫格；Call #1 有独立 45s stage 预算，Call #2 使用剩余预算并留安全余量，整体不超过 `AI_CALL_TIMEOUT_SEC`。**Thinking 控制**：Call #1（赛前战略先验）在请求层硬编码关闭 thinking（`thinkingEnabled=false`、`reasoningEffort=null`）；Call #2（个人与团队主复盘）受 `call2ThinkingEnabled`（环境变量 `AI_THINKING_ENABLED_CALL2`，默认 `false`）控制。Call #1 与团队 Call #2 在请求层按各自 JSON contract 发送（Call #2 使用 `TeamAiReviewResult` + `TeamAiReviewResultParser`，含确定性 salvage / normalization；生产链没有 Team Autopsy、没有 legacy envelope / claims validator）；Call #2 生产结果在 SSE `done.teamReview` 一次性传输，前端负责标题和可选区块渲染。团队复盘（训练房/联赛，`TeamReplayAnalysisService`）与随机战一样**先执行 Call #1**（地图 + 双方阵容赛前先验，按视角队伍重标 TEAM_A=你的队伍 / TEAM_B=对方队伍 后注入团队 Prompt）；该 prior 只是战略基线/可能性空间，不是队伍实际计划，Call #2 只按可观察执行与确定性证据判断，Call #1 失败仅缺 prior 段不阻断复盘。团队输入含每名成员整场路线序列（九宫格）；production Team Review 没有第三次模型调用，也没有 settlement-only autopsy 阶段；Call #2 由 `TeamAiReviewResultParser` 校验 JSON/schema/roster/episode references。

## Web 版（本地开发）

仓库不再提供本地完整 Docker Compose 开发入口。后端和前端分别按本 README 的 Java
与 Node 说明启动；Keycloak realm 的完整配置链由
`deploy/test-keycloak-tofu.sh` 在 disposable PostgreSQL、Keycloak 与 local OpenTofu
state 中独立验证，不访问 production state。

赞助页（`/sponsor`）的运行时配置与收款码作为 pin 住的 Release 资产存放，构建期注入并随 Frontend 镜像与 APK bundle 发布（Git 历史里没有明文副本）；轮换与不变量见 `docs/operations/sponsor-runtime-content.md`。

### CI/CD 与部署所有权

`ci-gate.yml` 是唯一的 Pull Request 验证入口，并负责 `CI / Required Gate`。它按变更选择后端、前端、契约、Android、部署和 OpenTofu 验证，不读取生产凭据，也不执行生产部署。

推送到 `main` 后由独立 workflow 负责各自服务：`business-api.yml`、`frontend.yml`、`keycloak.yml` 和 `ai-service.yml` 分别构建或复用并部署一个精确镜像身份。`caddy.yml` 单独保证 TX 网关可用。两个 PostgreSQL root 与 Observability 也各有独立 owner workflow。三个数据更新 workflow 继续独立运行，并为生成的精确 head 创建或更新 PR，再触发 CI 验证。

线上诊断由 `prod-diagnostics.yml` 提供。Yecao 承载独立 AI Service、Observability 与 Komodo Core；服务器没有 parser worker。Business API、Keycloak、Business PostgreSQL 与 Caddy 在 TX1，Frontend 运行于 TX1 / TX2。

## 本地开发

后端需要 JDK 25（parent Enforcer 限制 `[25,26)`）和 Maven 3.9.0 或更新的 Maven 3 版本（Maven 4 不在支持范围内）。Parent POM 会拒绝重复 dependency 声明，并在 `mvn test` 执行 advisory dependency analysis；analysis warnings 不会令构建失败，当前未启用 `dependencyConvergence`。SpotBugs 4.10.5.0 在 `mvn verify` 分析 production classes：High finding 阻断，Medium/Low 仅报告，分析进程/执行失败会阻断；测试 class 排除。SpotBugs 对可恢复的单 class 扫描诊断会记录后继续。日常 targeted/module `test` 不执行 SpotBugs，两个 Java PR owner 使用 `verify`。本地完整 Docker Compose 入口已退役。需要验证 Keycloak realm 时运行
`deploy/test-keycloak-tofu.sh`，它自己启动 disposable PostgreSQL/Keycloak 并使用 local
OpenTofu state；不需要 production secrets。

```bash
cd java
set JAVA_HOME=<JDK 25 安装目录>
mvn -s settings.xml test
```

推送前从仓库根目录使用[统一 PR 预检](../docs/development/pr-preflight.md)。先运行 `node scripts/pr-preflight.mjs plan --mode prepush --base origin/main`，再对干净提交运行 `node scripts/pr-preflight.mjs prepush --base origin/main --owner business_api`。后端档需要可用的 Testcontainers、Node 24 和固定版 pnpm，验证 parent、core、web 及共享 HTTP 契约。查看 Maven 退出码和实际测试覆盖，AI Service、镜像和启动就绪仍需远端 CI。

前端：

```bash
cd frontend
pnpm install
pnpm run dev
```

Vite 开发服会把 `/api` 代理到 `http://localhost:8087`。

## API

### 积分赛榜单与管理

`GET /api/tournaments` 和 `GET /api/tournaments/{eventId}/standings` 公开读取正式成绩；
`/api/admin/tournaments/**` 管理规则、共享草稿、发布、修正和证据，要求 `tournament-admin`（`wotbtools-admin` 通过 Keycloak composite role 继承该权限）。
`POST /api/ai/tournament-groups/recognize` 由独立 AI Service 处理，需要管理员 JWT 和业务签发的短期图片许可。
截图识别共用已有 `AI_API_KEY`；`TOURNAMENT_RECOGNITION_MODEL` 仅选择识别模型，
内部 `TOURNAMENT_RECOGNITION_SIGNING_KEY` 同时注入 Business 和 AI 运行时，不是第二个 provider key。
完整流程、配置锁定与数据生命周期见 [`docs/features/tournament-points.md`](../docs/features/tournament-points.md)，
实际 wire shape 以 `contracts/http/openapi.yaml` 为准。

### `GET /api/health`

返回服务状态与已加载车辆数量。

所有 JSON API 只返回英文 key 与 raw enum；失败统一返回 canonical `ApiErrorResponse`（`id/errorCode/errorMsg/status/retryable/details/timestamp`，不含 `messageKey` 与 body 级 `traceId`），不返回本地化 `*Label`、exception message 或 stack trace。尚未迁移为 `ApiException` 的领域异常由 `GlobalExceptionHandler` 适配为同一 envelope 并保留稳定错误码。前端通过三语 locale 显示状态、成功和错误文案；完整契约见 `../docs/api/error-contract.md`。
未显式声明的 `/api/**` 默认拒绝；其他 admin 域一律要求 `wotbtools-admin`。


列定义、汇总、League Rating、战斗表现与 xlsx 导出都在客户端 `frontend/src/replay-local/`（移植自已删除的 Java
`Columns` / `AggregateColumns` / rating / export，逐字段对齐 golden）；前端用 `vue-i18n` 三语 locale 映射显示名。

地图名由共享字典 `common/map_names.json` 提供 `zh/en/ru` 三语映射；前端 `mapLabel()` 按当前 locale 取值。

已删除（2026-10-02，服务器没有 parser）：`/api/replay/processing-jobs*`、`/api/replay/export-jobs*`、
`/api/replay/map-overview`、`/api/replay/battle-playback-v2`、`/api/replay/process`、`/api/replay/reconstruct-batch`、
`/api/preview`、`/api/export`、`/api/columns`。AI Review 的旧 `POST /api/replay/analyze` 也已移除，新入口是独立
`ai-service` 的 `POST /api/ai/reviews`（见 `docs/operations/ai-service.md`）。

全局 `ReplayCapacityLimiter`（`REPLAY_MAX_CONCURRENT_JOBS`，默认 2）只用于名人堂 / 百场 / 三环提交的回放证据落盘，
容量满返回 `503 REPLAY_BUSY`。

### AI 复盘（独立 ai-service，wotbtools-user / wotbtools-admin）

AI Review 已从 Business Backend 拆出，运行在 Yecao 的独立无状态 `ai-service`（Maven module 仍叫
`wotb-ai`，镜像 `ghcr.io/a158coke/ai-service`）：无数据库、无 MinIO、无 Business Backend 依赖，
只保留内存态的活跃请求 / 取消注册表 / 准入状态。**Business Backend 不再承载或代理 AI 请求**。

战局回放（2D）的数据在浏览器本机生成（`frontend/src/replay-local/playback`）；AI 复盘只消费客户端投影，
服务端不再有重建器（恢复 AI 复盘时基于上游 `parseAiReview` 重建投影）。

代码按独立运行时归属在 `com.wotb.ai`：`config`、`gateway`、`prompt`、`review` 和 `tournament`。
Gateway 由 Review 与 Tournament 共用，两项 feature 保持隔离；Spring 从 `AiServiceApplication`
根包自然扫描。Maven 依赖方向为 `wotb-ai → wotb-core`，不依赖 `wotb-web`。

- `POST /api/ai/reviews`（独立 `ai-service`）— JSON body `AiReviewRequest = {locale, correlationId, battle, projection}`
  （唯一事实源 `contracts/http/openapi.yaml`，required 恰为这四个字段；**没有** `schemaVersion`）：
  `locale` 白名单 `zh-CN`/`en-US`/`ru-RU`，`correlationId` 为 canonical UUID，`battle` 与 `projection`
  分别是客户端 canonical 结算事实与 AI 投影（`ClientAiReviewProjection`）。处理链为
  `AiReviewSubmissionController` → `AiReviewRequestConverter` → `AiReviewSubmissionService`；locale 与
  correlationId 校验后，投影/战斗结构不合法统一 → `INVALID_AI_REQUEST`。客户端负责解析与事实投影，
  服务端不读 processing dataset。稳定错误码：`INVALID_AI_REQUEST` / `UNKNOWN_LOCALE` /
  `INVALID_CORRELATION_ID` / `DUPLICATE_CORRELATION_ID`（409）/
  `UNSUPPORTED_BATTLE_CATEGORY`（422）/ `AI_REQUEST_TOO_LARGE`（413，16 MiB 上限，gzip 解压后同样受限）/
  `AI_REVIEW_BUSY`（503，有界准入饱和）。取消：`POST /api/ai/reviews/{correlationId}/cancel`
  （幂等 `204`：请求已完成、已取消或未注册也视为目标状态已达成）。公开入口经 TX `/api/ai/**` 私网反代，服务本身无公网端口。
  完整协议见 `contracts/http/openapi.yaml` 与 `docs/features/team-ai-review.md`。

**策略**：系统按 battle + perspective 分组。随机战斗分析录像者个人；训练房/联赛分析录像者所在整队，录像者只用于解析 `perspectiveTeam`。同场同队回放只选一个代表，同场双方保持独立；未点亮敌人仍未知，不能跨录像补全视野。

团队总伤害、承伤、助攻、格挡、击杀、存活和业务死亡秒值来自 `battle_results.dat` 权威结算（`#301 field24 lifeTime`）；Playback/live reconstruction 仅服务播放、HP/动画与诊断，不能覆盖或回写 settlement `PlayerResult`。`deathTimeMillis`/`survivalTimeSec` 仅保留兼容投影，legacy 启发式不作为死亡 authority；事件流伤害只作为观测子集。重建可用时补充每名队员独立移动、阵型、交火和关键事件；重建不可用时仍可生成明确标注的权威结算 fallback。AI 输入不包含原始事件流，prompt 长度由 token 估算器（`AiTokenEstimator`）按 `AiModelProperties` 预算控制（`singleReplayMaxInputTokens` 等），不再使用固定成员数/事件数/字符数截断；超限时返回 `AI_INPUT_TRUNCATED` limitation。

AI 上游与数据错误只向 API 返回稳定英文码（含 `AI_TIMEOUT`、`AI_CANCELLED`、`AI_UPSTREAM_UNAVAILABLE` 等），前端以 zh/en/ru 本地化。`/api/ai/tournament-groups/**` 需要 `tournament-admin` 角色（`wotbtools-admin` 通过 Keycloak composite role 继承），其余 `/api/ai/**` 需要 `wotbtools-user` 或 `wotbtools-admin` 角色；未配置 `AI_API_KEY` 时 `POST /api/ai/reviews` 的 SSE `error` 事件返回 `AI_NOT_CONFIGURED`，应用其余功能不受影响。全链路超时对齐：整体 deadline 默认 1100s（Call #1 + Call #2 + 至多一次 recovery + 余量，`AI_REVIEW_WORKER_OVERALL_DEADLINE_SEC`）→ 前端 review 安全超时 1100s < TX ingress `/api/ai/**` 1120s，`ai-service` AI 单次预算 `AI_CALL_TIMEOUT_SEC=315s` + 解析余量；`AI_TIMEOUT` 不再自动重试（上游可能已计费）。

### 名人堂（Hall of Fame）

每条记录 = 录像者本人在一场**随机战斗**（`arenaBonusType==1`）或**评级战斗**（`==7`）中用某辆车打出的单场伤害（战斗模式判断集中在 `HallOfFameBattleTypePolicy`，其余模式 → 400 `UNSUPPORTED_BATTLE_TYPE`，零持久化）；通过名人堂上传入口写入（去重键 `arena_id + account_id`）。

- `GET /api/hof?battleType=RANDOM|RATING&nation=&vehicleType=&tier=&tankId=&nickname=&page=&size=` — 统一公开查询（匿名；国家/车种/等级无需先选车辆即可独立过滤，所有非空车辆条件与 `tankId` 取交集；排序 damage DESC → RATING 优先 → battleTime ASC NULLS LAST → createdAt → id；rank = 完整 filter 上下文位置排名）。
- `GET /api/hof/vehicle-options` — 匿名车辆选项（当前单场名人堂实际存在车辆的名称、国家/系别、车种、等级），供公开页与管理页无序交集筛选复用。
- `POST /api/hof/upload` — 上传单场回放（**需登录**；multipart `file` = 回放附件，`facts` = 浏览器本机解析的结算事实 `Battle` JSON，服务端只做结构校验 `INVALID_REPLAY_FACTS`，防伪造靠管理员审核）；不支持战斗模式 → 400 `UNSUPPORTED_BATTLE_TYPE`；其余跳过时返回英文 `reasonCode`（`DUPLICATE_OR_UNKNOWN_RECORDER` / `REPLAY_HASH_CONFLICT`），由前端本地化。
- `GET /api/hof/{id}/replay` — 下载该记录原始回放文件（**需登录**，任意已登录用户；无文件 → 404 `REPLAY_FILE_NOT_FOUND`）。
- 管理后台（**需 `HoF-admin` 或 `wotbtools-admin`**）：`GET /api/admin/hof`（国家/车种/等级可独立真实筛选并与具体车辆取交集，另支持搜索/排序/分页；不暴露 Arena ID 或原始 `arenaBonusType`）、`GET /api/admin/hof/vehicle-options`（复用公开车辆选项实现）、`GET /api/admin/hof/audit`（操作日志，只读）、`GET /api/admin/hof/{id}/replay`（下载）、`DELETE /api/admin/hof/{id}`（hard delete，audit+delete 单事务，最后引用清理物理文件；删除后同一回放可重新上传）、`POST /api/admin/hof/records/bulk-delete`（body `{ids}`，**无 reason**——单场删除没有 reason 语义；逐条复用单条 hard delete 语义，每条独立事务 + commit 后引用计数清理物理文件，允许 partial success，去重后上限 100 → 400 `BULK_LIMIT_EXCEEDED`；不存在的 id 逐条以 `HOF_ENTRY_NOT_FOUND` 失败）。
- 原始 .wotbreplay 以 SHA-256 内容寻址存 `HOF_REPLAY_DIR`（默认 `data/replays`，生产 volume `/data/replays`）；老记录无文件不显示下载按钮。
- **HoF identity 按业务域分别定义**：单场 `hall_of_fame_record` 的归属与个人查询只按 `account_id`，跨服相同 `accountId` 视为同一身份，这是已确认的业务决策；去重键仍为 `(arena_id, account_id)`。百场与三环各自按 `(server, accountId)` 确定 submission owner。详情见 [`docs/features/hall-of-fame.md`](../docs/features/hall-of-fame.md) 与 [`docs/architecture/http-contracts.md`](../docs/architecture/http-contracts.md)。
- **百场（Hundred Battles）**：Tier X 车辆独立的生涯场均伤害排行榜，所有用户统一使用人工证据审核（`com.wotb.web.hundred` 域）：
  - `GET /api/hof/hundred?nation=&vehicleType=&vehicleId=&page=&size=` — 公开排行榜（匿名；三项交集：全空为全站 CURRENT Top 10，仅分类为分类交集 Top 10，具体车辆为该车独立分页；competition ranking 与筛选上下文一致）。
  - `POST /api/hof/hundred/submissions` — 提交百场成绩（**需登录** + Profile gameId/nickname 已配置；multipart：vehicleId/averageDamage/battleCount/screenshot(base64)/replays×5/facts×5（客户端结算 JSON，与 replays 同序））。硬门禁：Tier X authoritative 校验、5 份客户端结算 facts 均通过结构校验且 gameId/vehicleId 匹配、5 场不同 battle；任一失败整单拒绝不进入 PENDING。同车已有 PENDING → 409 `HUNDRED_PENDING_EXISTS`；新成绩未严格高于 CURRENT → 409 `HUNDRED_NOT_HIGHER`。
  - `POST /api/hof/hundred/submissions/{id}/cancel` — 用户撤销自己的 PENDING（**需登录**）。归属按当前登录用户绑定的 `(区服, WotB 账号)` 判定：区服或账号任一不匹配、或未绑定账号 → 403 `HUNDRED_FORBIDDEN`；记录创建后改绑到别的区服/账号时记录仍属原 `(区服, 账号)`，不可再取消。
  - `GET /api/users/hundred/status` — 个人中心百场状态（CURRENT / PENDING / 最近拒绝；**需登录**）；按当前绑定的 `(区服, WotB 账号)` 查询，未绑定账号时三个列表均为空。
  - 管理后台（**需 `HoF-admin` 或 `wotbtools-admin`**）：`GET /api/admin/hof/hundred/submissions?status=&nation=&vehicleType=&vehicleId=`（状态/国家/车种/车辆可独立筛选并取交集；摘要返回通过后的 approved 值）、`GET .../submissions/{id}`（所有状态详情，PENDING 返回 proof）、`GET .../submissions/{id}/replays`（PENDING 回放证据 metadata）、`GET .../submissions/{submissionId}/replays/{replayId}`（下载原始 .wotbreplay，ownership 校验 + UTF-8 filename）、`POST .../{id}/approve`（无请求体；校验证据后以 MANUAL 原申报值原子替换 CURRENT）、`POST .../{id}/reject`（原因强制）、`POST .../{id}/delete`（状态无关物理删除：任意状态含 DELETED 墓碑均真删行，原因强制，补充说明 trim 后 ≤500（超长 400 `HUNDRED_DELETE_REASON_TEXT_TOO_LONG`，批量为批次级校验）；同事务写 `hundred_admin_log` 审计快照（删除前原始状态；V50 之前的 DELETED 墓碑另存 previous_* 四列保留原软删事件操作者/时间/原因），commit 后跨域引用计数清理回放文件；不恢复 SUPERSEDED）、`POST /api/admin/hof/hundred/submissions/bulk-delete`（body `{ids, reason, reasonText}`；逐条复用单条删除语义、每条独立事务，允许 partial success，去重后上限 100 → 400 `BULK_LIMIT_EXCEEDED`；不存在的 id 逐条以 `HUNDRED_SUBMISSION_NOT_FOUND` 失败且不阻塞其他记录；reason 是批次级参数，先整体校验一次）。
  - 数据模型：`hundred_battle_submission` 单表生命周期（Flyway `V18`；`V22` 把 ownership 由 Keycloak 身份改为 `(区服, WotB 账号)`），partial unique index 保证 **区服 + WotB 账号 + vehicle** 最多一个 PENDING 和一个 CURRENT（`uk_hundred_battle_pending_account_vehicle` / `uk_hundred_battle_current_account_vehicle`，均为 `(wotb_server, wotb_account_id, vehicle_id)`，两个**独立** partial index，`V22` 前为 `..._user_vehicle`）；榜单 owner 列为 `wotb_account_id`（`V22` 前名为 `game_account_id_snapshot`）加 `wotb_server`（V22 新增 `varchar(16) NOT NULL` 快照列，CHECK `ck_hundred_wotb_server` 取值 `CN|ASIA|EU|NA`），`user_keycloak_id` 已删除；查询索引 `idx_hundred_battle_submission_account (wotb_server, wotb_account_id, status, submitted_at desc)`。admin 列表/详情 DTO 均返回 `wotbServer`。V22 是 **fail-fast preflight**：区服无法解析或新 ownership 键下出现重复 active 记录时直接报错回滚（Flyway 单事务，库停留在 V21），不自动选 winner、不改 status、不删 evidence、不清空截图、不猜区服；冲突由管理员有意 bulk-delete 后重跑迁移。V20 的历史 source/snapshot 列保留为 retired schema residue，不再由应用映射。proof 截图和 5 个原始 replay 仅 PENDING admin-only 保留，终态立即清理。

- **三环（Mark 3）**：Tier X 单车最速三环排行榜，仅走人工审核（`com.wotb.web.mark3` 域）：
  - `GET /api/hof/mark3?nation=&vehicleType=&vehicleId=&page=&size=` — 公开排行榜（匿名；与百场相同的国家/系别、车种、车辆交集；全空或仅分类时为 CURRENT Top 10，选择车辆后为该车独立分页；按 approvedBattleCount ASC，场数相同为 competition rank，稳定展示按 approvedAt ASC、id ASC）。
  - `POST /api/hof/mark3/submissions` — 提交三环成绩（**需登录** + Profile gameId/nickname 已配置；multipart：vehicleId/battleCount/averageDamage/winRate/proofScreenshots×1–2（单张不超过 4 MiB 的 base64 `data:image/`）/replays×5/facts×5（客户端结算 JSON，与 replays 同序））。仅 authoritative Tier X；胜率为 0–100 的百分数且最多两位小数；5 份客户端结算 facts 均须通过结构校验、匹配账号与车辆且 arenaId 不重复。附件读取/结构校验/落盘/事务全程通过全局 `ReplayCapacityLimiter`，容量满在附件处理前返回 503 `REPLAY_BUSY`。截图只校验图片数量/格式：从 0 场开始打三环的新车可 1 张，其他申请由管理员核验 0% 与 95% 起止截图。
  - `POST /api/hof/mark3/submissions/{id}/cancel` — 用户撤销自己的 PENDING（**需登录**）。归属按当前登录用户绑定的 `(区服, WotB 账号)` 判定：区服或账号任一不匹配、或未绑定账号 → 403 `MARK3_FORBIDDEN`。
  - `GET /api/users/mark3/status` — 个人中心三环状态（CURRENT / PENDING / 最近拒绝；**需登录**）；按当前绑定的 `(区服, WotB 账号)` 查询，未绑定账号时三个列表均为空。
  - 管理后台（**需 `HoF-admin` 或 `wotbtools-admin`**）：`GET /api/admin/hof/mark3/submissions?status=&nation=&vehicleType=&vehicleId=`（状态/国家/车种/车辆交集筛选）、`GET .../submissions/{id}`（详情与 PENDING proof）、`GET .../submissions/{id}/replays` 与 `GET .../submissions/{submissionId}/replays/{replayId}`（仅 PENDING 回放证据）、`POST .../{id}/approve`（无请求体，冻结原申报数据）、`POST .../{id}/reject`、`POST .../{id}/delete`（原因强制）、`POST /api/admin/hof/mark3/submissions/bulk-delete`（body `{ids, reason, reasonText}`；逐条复用单条删除语义、每条独立事务，允许 partial success，去重后上限 100 → 400 `BULK_LIMIT_EXCEEDED`；非 CURRENT / 不存在逐条以 `MARK3_NOT_CURRENT` / `MARK3_SUBMISSION_NOT_FOUND` 失败且不阻塞其他记录）。管理员不能改写场数、场均或胜率。
  - 数据模型：`mark3_submission` / `mark3_replay_evidence`（Flyway `V21`；`V22` 把 ownership 由 Keycloak 身份改为 `(区服, WotB 账号)`）；状态仅 PENDING/CURRENT/REJECTED/CANCELLED/DELETED，禁止 `SUPERSEDED` 和任何 CURRENT 替代。active 唯一性由**单个组合** partial index `uk_mark3_submission_active_account_vehicle (wotb_server, wotb_account_id, vehicle_id) where status in ('PENDING','CURRENT')` 保证（因此同账号同车出现 CURRENT 与 PENDING **跨状态**即冲突，与百场的两个独立索引口径不同）；owner 列为 `wotb_account_id`（`V22` 前名为 `game_account_id_snapshot`）加 `wotb_server`（V22 新增 `varchar(16) NOT NULL`，CHECK `ck_mark3_wotb_server`），`user_keycloak_id` 已删除，查询索引 `idx_mark3_submission_account (wotb_server, wotb_account_id, status, submitted_at desc)`。同 `(区服, WotB 账号)` 同车已有 CURRENT 时拒绝新提交/通过；REJECTED/CANCELLED/DELETED 后允许重提。V22 的 fail-fast preflight 与管理员清理 runbook 同百场（见 `docs/features/hall-of-fame.md`）。截图与 5 个回放仅在 PENDING admin-only 保留，所有终态立即清理。

### 用户资料（WoTB 账号）

- `GET /api/users/profile` — 当前用户资料；未创建返回 404 `PROFILE_NOT_FOUND`（已认证用户经全局 self-heal 后必然存在）。
- `PUT /api/users/profile` — **幂等 ensure**（account bootstrap 的唯一入口，取代原先的 `POST` 懒创建）。已存在 → 200 原样返回，**不改写任何绑定**（`wotb_server` / `wotb_account_id` / `wotb_nickname` / `wotb_account_source` / `wotb_account_verified_at`）；不存在 → 按 canonical provisioning 创建：JWT 带可信 WG claims（`wotb_verified=true` 且 `wotb_region ∈ {ASIA,EU,NA}` 且账号/昵称有效）时创建对应区服资料（`wotb_account_source=WARGAMING`、`wotb_account_verified_at=首次同步时间`），否则按 CN（`MANUAL`）创建。并发 ensure（同 sub）两个调用方都成功且只留 1 行：`keycloak_user_id` 唯一冲突的败者重读胜者；`(wotb_server, wotb_account_id)` 冲突是真实账号占用，仍返回 409 `WOTB_ACCOUNT_ALREADY_USED`。身份只取自 JWT，不接受 body。
- `GET /api/users/onboarding` / `PUT /api/users/onboarding` — 读写当前账号的新手引导完成/跳过记录（`coreEpoch` / `disposition`）。
- `PATCH /api/users/wotb-account` — CN 手动绑定（仅允许 `wotbServer=CN`）；WARGAMING source 资料返回只读错误（ASIA 为 400 `ASIA_PROFILE_READONLY`，EU/NA 为 400 `WARGAMING_PROFILE_READONLY`）。
- `PUT /api/users/wotb-account/from-login` — WG 登录后的幂等同步（无 body，只读 JWT）；Profile 不存在时原子创建 WARGAMING、空 Profile 升级为 WARGAMING、同 (region, account_id) 刷新官方昵称（不刷新 verified_at）。已绑定 CN 覆盖或跨区服返回 409 `PROFILE_REGION_MISMATCH`、换账号返回 409 `WOTB_ACCOUNT_MISMATCH`、账号被他人占用返回 409 `WOTB_ACCOUNT_ALREADY_USED`、Claims 缺失返回 400 `WOTB_CLAIMS_INVALID`。
- `DELETE /api/users/wotb-account` — 解绑；WARGAMING source 资料返回只读错误（ASIA 为 400 `ASIA_PROFILE_READONLY`，EU/NA 为 400 `WARGAMING_PROFILE_READONLY`）。
- **用回放验证** — `POST /api/users/wotb-account/verify-replay`（body `{recorderAccountId}`）：个人主页按钮在浏览器本机解析回放（服务器没有 parser），只提交录像者数值 accountId；与当前绑定账号**数值相等**才把 `wotb_account_verified_at` 置为首次验证时间（已验证则原样返回）；不一致 409 `REPLAY_RECORDER_MISMATCH`，未绑定 400 `WOTB_ACCOUNT_NOT_BOUND`，缺录像者 400 `REPLAY_RECORDER_REQUIRED`。录像者 accountId 来自客户端，已验证状态只用于主页徽章、不授予权限。换绑（`(wotb_server, wotb_account_id)` 任一变化）与解绑会清空验证，与账号身份无关的编辑（如昵称）不清空。列由 `V12__add_wotb_asia_fields.sql` 引入。

资料 DTO 含 `wotbAccountSource`（MANUAL/WARGAMING）与 `wotbAccountVerifiedAt`（ISO 时间或 null）。JWT claims 由 Keycloak realm 的 5 个 protocol mapper 提供（另含 `displayName→displayName`；业务 claims 为 `region→wotb_region`、`wotb.account_id→wotb_account_id`、`wotb.nickname→wotb_nickname`、`wotb.verified→wotb_verified(boolean)`）；WG 登录所需 `WG_APPLICATION_ID` 仅注入 Keycloak，backend 不再调用 WG stats。详见部署手册 [docs/auth/wargaming-asia-deployment.md](../docs/auth/wargaming-asia-deployment.md) 与业务契约 [docs/features/user-profile.md](../docs/features/user-profile.md)。

### 管理后台：用户管理（`/api/admin/users/**`，需 `wotbtools-admin`）

- `GET /api/admin/users?query=&segment=&idpAlias=&page=0&size=25` — 用户列表，**服务端分页**，返回 `{items, page, size, totalItems, totalPages}`（`page` 0-based，`size` clamp 到 1..100）。**旧的 `?limit=` 参数已移除**（不再有 `limit=200` 的假分页）。
  - `segment=keycloak`（默认）：权威源是 Keycloak realm users，本地 profile 按当前页做一次 IN 查询增强；**没有本地 profile 的 Keycloak-only 用户也能被找到并删除**（历史第三方 IdP 用户清理的前提），支持 `idpAlias` 过滤。
  - `segment=local`：权威源是本地 `user_profile`，用于暴露 Keycloak 侧已不存在的**孤儿绑定**（行上 `keycloakUserMissing=true`），删除它可释放 `(wotb_server, wotb_account_id)` 唯一槽位。传 `idpAlias` → 400 `IDP_FILTER_REQUIRES_KEYCLOAK_SEGMENT`；未知 segment → 400 `INVALID_USER_SEGMENT`。
  - 列表行 DTO（`AdminUserListItemDto`，旧 `AdminUserDto` 已删除）：`keycloakUserId, keycloakUsername, keycloakEmail, keycloakEnabled, profileId, displayName, wotbAccountId, wotbNickname, wotbServer, profileCreatedAt, hasLocalProfile, keycloakUserMissing`。
  - 能力边界（Keycloak 无按 ids 批量查询用户的能力、admin-client 26.0.9 的 IdP 过滤重载缺口）见 [docs/auth/keycloak-admin-user-search.md](../docs/auth/keycloak-admin-user-search.md)。
- `GET /api/admin/users/{keycloakUserId}` — 用户详情（本地 profile + Keycloak 信息）；Keycloak 用户不存在时返回 `KEYCLOAK_USER_NOT_FOUND` warning。
- `DELETE /api/admin/users?confirm=true` — 删除用户：**请求体是 Keycloak sub 的 JSON 数组**（删除单个用户就是长度为 1 的数组，因此没有单独的批量端点，也没有单条 `/{keycloakUserId}` 删除端点）。每个 id 都先删本地 profile 再删 Keycloak 用户（`confirm` 缺失/false → 整个请求 400 `CONFIRMATION_REQUIRED`；不能删除自己 → `CANNOT_DELETE_SELF`；有依赖 → `USER_HAS_DEPENDENCIES`）。去重后上限 100 → 400 `BULK_LIMIT_EXCEEDED`；**每个用户独立事务**，允许 **partial success**，返回 `{requested, deleted, failed, results:[{userId, deleted, errorCode}]}`。**删除用户必须走本 API**：绕过它直连 Keycloak 会留下孤儿 profile 并阻塞后续重绑（HoF 数据本身不会被连带删除，见下）。

**删除用户 ≠ 删除 HoF 记录**：HoF 数据属于 WotB 游戏账号，仓库中没有任何 FK 指向 `user_profile`（业务证据表的内部外键不会将游戏账号成绩归属绑定到登录用户资料），因此删除 Keycloak 用户不会连带删除任何 HoF 行。

## 测试

```bash
cd java
set JAVA_HOME=<JDK 25 安装目录>
mvn -s settings.xml test
```

测试覆盖：

- `wotb-ai` 的 AI 契约测试：三语 prompt、v0.5 recovery、output cap、timeline gate，以及 `ClientAiProjectionParityTest`（客户端 AI 投影 parity，读 `common/fixtures/ai-projection/`）。Java 侧的解析 / 字段不变量 / 去重 / 汇总 / xlsx 导出集成测试已随服务端解析器退役。
- `wotb-core` 的单测覆盖 canonical 事实模型与领域规则（`SettlementCanonicalModelTest`、`PointsSituationSkillTest` 等）。
- 客户端 golden 基线在 `frontend/src/replay-local/__golden__/`（`compute.golden.test.ts` / `export.golden.test.ts` / `playback.golden.test.ts`）。
- `wotb-web` 的 hof / security / API 契约单元测试都会执行；无需数据库的 controller 契约已拆出，始终运行。
- 架构测试：`CoreArchitectureTest` / `WebArchitectureTest`（ArchUnit）守护模块边界与分层，随 `mvn test` 自动执行。
- `HallOfFameReplayApiIntegrationTest`、`HallOfFameConcurrencyIntegrationTest`、`PublicSearchIntegrationTest` 与 `HallOfFameAdminApiIntegrationTest` 覆盖原 `WebApiTest` 的 PostgreSQL/真实回放集成路径；无 Docker 或缺少所需真实回放夹具时按条件跳过。

测试优先使用仓库根目录的 `common/fixtures/replays/`；`common/data/` 为开发者本地未追踪的扩充样本目录（不随仓库分发）。

前端测试与构建：

```bash
cd frontend
pnpm test
pnpm run build
```

## 生产备份与恢复

- `.github/workflows/database-backup.yml` 每日香港时间 03:15 分别运行 Business PostgreSQL 和 Keycloak PostgreSQL 的 TX owner backup 脚本。
- Business PostgreSQL 归档位于 `/opt/wotb-tx/backups/business-postgres/`；恢复与校验命令见 [`docs/operations/business-postgres.md`](../docs/operations/business-postgres.md)，恢复目标必须是经确认的 disposable 数据库。
- Keycloak PostgreSQL 归档由 `deploy/tx/keycloak-postgres-backup.sh` 写入 `/opt/wotb-tx/backups/keycloak-postgres/`，必须使用独立 Keycloak 备份流程处理；不得传给 Business PostgreSQL restore 工具。

## 构建配置

项目使用独立 Maven 配置，避免污染或依赖用户全局 Maven 设置：

- `java/settings.xml`：仓库跟踪的可移植本地 Maven settings；在 `java/` 目录执行时使用独立仓库 `java/.m2repo`，干净 clone 无需生成。
- `java/settings-ci.xml`：GitHub Actions 专用 Maven settings，不配置 mirror，让 CI 按 Maven 默认 repository 规则解析；本地开发仍使用 `settings.xml`。
- `java/settings-docker.xml`：Docker 构建用 Maven settings。
- Parent POM 的 Enforcer 在构建时检查 Java/Maven 下限与重复 dependency 声明；Dependency Plugin 在 `test` 阶段报告 advisory analysis warnings，不会阻断构建。SpotBugs Maven Plugin 4.10.5.0 在 `verify` 分析 production classes，High 阻断、Medium/Low 仅报告，分析进程/执行失败会阻断；test classes 不分析。可恢复的单 class 扫描诊断会记录后继续。
- `frontend/pnpm-lock.yaml`：固定前端依赖版本（pnpm，安装策略见 `frontend/pnpm-workspace.yaml`）。

核心运行配置位于 `wotb-web/src/main/resources/application.yml`（节选关键项，完整配置以该文件为准）：

```yaml
server:
  port: 8087
battle-data:
  enabled: ${BATTLE_DATA_ENABLED:true}
management:
  server:
    port: 8088   # 独立管理端口：health/info/metrics/prometheus（仅 Docker 内部网络，不映射公网）
spring:
  threads:
    virtual:
      enabled: ${WOTB_VIRTUAL_THREADS_ENABLED:true}
  servlet:
    multipart:
      max-file-size: 20MB
      max-request-size: 200MB
  jpa:
    open-in-view: false
    hibernate.ddl-auto: validate
  flyway:
    enabled: true
wotb:
  images:
    provider: ${BUSINESS_IMAGE_PROVIDER:cos}   # cos 或 oss
    cover-prefix: ${wotb.broadcast.cos.prefix:league-broadcasts/covers/}
    avatar-prefix: ${wotb.creator.cos.prefix:creator-avatars/}
  replay:
    max-concurrent-jobs: ${REPLAY_MAX_CONCURRENT_JOBS:2}
  hof:
    replay-dir: ${HOF_REPLAY_DIR:data/replays}
```

## 维护注意

- 列定义在客户端 `frontend/src/replay-local/compute/columns.ts` 集中管理（移植自已删除的 Java `Columns`），批次计算的 Preview 结果携带列定义，表格不硬编码业务字段。
- 车辆库单一来源在 `common/tankopedia-tier{1..10}.json`（由 `common/python/update_tankopedia.py` 从 blitzkit 游戏客户端数据同步，按等级拆分 10 个文件，`vehicles` 数组全英文格式，含手工 `extraInfo` 每车知识点；物资/消耗品/装备 reviewed 建模仍限 7–10 级）；`wotb-core` 构建时自动复制到 classpath，勿在模块内再放副本。
