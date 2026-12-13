# Contribution Map

> 想接功能、改接口、补体验时，先用这张地图判断入口归属。具体细节以源码为准。

## Start before coding

| 入口 | 用途 |
|---|---|
| `../DEVELOPER_GUIDE.md` | 环境、模块、构建、运行方式总入口 |

## New feature entry points

| 你要做什么 | 先看哪里 | 常见落点 |
|---|---|---|
| 新增或修改 HTTP 接口 | `../../contracts/http/openapi.yaml` | 后端 `../../java/wotb-web/.../controller`、`service`、`dto`、`mapper`；前端 `../../frontend/src/api/` 或生成的 `../../frontend/src/api/generated/` |
| 调整 API path / security | `../../java/wotb-web/src/main/java/com/wotb/web/config/ApiPaths.java` | `SecurityConfig`、Controller、`ApiException` / `ApiErrorCode`、`../api/error-contract.md` |
| 新增数据库字段或表 | 目标 domain 的 `entity` / `repository` | `../../java/wotb-web/src/main/resources/db/migration` 新增 Flyway migration；不要改历史 migration |
| 新增 Replay 派生指标或导出列 | `../../frontend/src/replay-local/compute/`（导出在 `export/`） | 相关 golden（`../../frontend/src/replay-local/__golden__`）；缺回放字段先改上游 Rust Core |
| 新增 Replay Workspace 能力 | `../frontend/replay-workspace.md` | `../../frontend/src/composables/useReplay*.ts`、`useLocalReplayAnalysis.ts`、`../../frontend/src/replay-local/`、Replay 相关页面组件 |
| 改名人堂 / Hundred / Mark3 | 对应 `../features/*.md` | `../../java/wotb-web/src/main/java/com/wotb/web/hof`、`hundred`、`mark3`，以及前端对应页面 |
| 改登录、用户档案、WG 账号绑定 | `../auth/*.md` | `../../java/wotb-web/src/main/java/com/wotb/web/user`、Keycloak 配置、`../../frontend/src/composables/useAuth.ts` |
| 新增前端页面或视图 | `../frontend/architecture.md` | `../../frontend/src/app/viewRegistry.js`（组件与能力映射）、`navigation.js`（allowlist / 导航 / query 契约）、`router.js`、`../../frontend/src/components/`、`../../frontend/src/locales/*.json` |
| 改新手引导或官方示例 | `../features/onboarding.md` | `../../frontend/src/composables/useOnboarding.ts`、`../../frontend/src/components/OnboardingHost.vue`、typed `shared/onboarding.ts`、`../../common/assets/onboarding/manifest.json` 与版本化示例 |
| 新增静态数据或资源 | `../architecture/tankopedia-reference-data.md` 或相关 assets 文档 | `../../common/`、`../../frontend/public/`、`../assets/...`；避免多处手写同一份映射 |

## Backend map

后端优先按 12 个业务域分包查找：`user`、`hof`、`hundred`、`mark3`、`admin`、`creator`、`tournament`、`battledata`、`sitefeedback`、`aireviewfeedback`、`observability`、`replay`（另有 `config`、`exceptionhandler`、`replayfile`、`util` 四个支撑包）。典型路径是 Controller 接 HTTP、Service 放业务编排、Repository 管持久化、Mapper 管 DTO 转换。

服务器没有 parser：回放解析在上游 Rust Core（WASM），汇总 / 评分 / 导出 / 2D 数据在 `../../frontend/src/replay-local`；`/api/health` 归属 `observability` 域的 `BackendHealthController`（同域另承载 `/api/observability/events`），`replay` 域仅剩名人堂共用的 `ReplayCapacityLimiter`（与 `ReplayBusyException`）；`wotb-core` 保留共享模型、车辆参考数据与 AI 复盘的客户端投影分析。

## Frontend map

前端页面从 `../../frontend/src/app/viewRegistry.js`、`navigation.js` 与 `router.js` 定位，再沿 `ViewHost.vue` 到对应 `../../frontend/src/components/`。回放六条深链（`replay`、`battle-playback`、`agent-replay`、`agent-events`、`agent-shots`、`ai-review`，统一收敛为四个顶层能力标签）复用 `ReplayWorkspace.vue`，不另建 3D / 射击页面；官方示例的匿名资格由 `replay-local/demo.ts` 验证 File 身份，并由 `useReplaySession.ts` 持有，不能按路由或文件名放行。共享状态与业务组合逻辑优先放 `../../frontend/src/composables/`，接口边界放 `../../frontend/src/api/`，多语言文本同步维护 `../../frontend/src/locales/zh.json`、`en.json`、`ru.json` 以及 `feature-messages.json`、`tournament-messages.json`、`creator-messages.json`。

生成代码目录 `../../frontend/src/api/generated/` 不手工编辑；OpenAPI 变更后通过契约生成流程刷新。

## Verification map

| 改动类型 | 最小验证 |
|---|---|
| HTTP contract | `pnpm run api:lint`、`pnpm run api:generate`、`pnpm run api:check`、`pnpm run api:fixture` |
| Java domain / service | 在 `java/` 下执行使用 `-s settings.xml`（在仓库根执行使用 `-s java/settings.xml`）跑目标模块或目标测试 |
| Frontend route / component / API | 跑相关前端测试、typecheck 或 build；涉及页面布局时补浏览器检查 |
| Replay parser / playback / derived data | 跑对应 golden / fixture / pixel 或数据一致性检查，确认没有 schema drift |
| Docs only | 链接存在性、`git diff --check`；必要时说明未跑业务测试 |
