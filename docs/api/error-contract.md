# API Error Contract

WotBTools 的 HTTP 错误使用统一、可版本化的 JSON envelope。`contracts/http/schemas/api-errors.yaml`（经 `contracts/http/openapi.yaml` 索引）是完整错误码枚举（`ApiErrorCode`）与 wire envelope（`ApiError`）的唯一事实源。错误码是机器可读契约；用户文案由前端 zh/en/ru locale 根据 `errorCode` 渲染，后端不返回 exception message、stack trace、token、请求体或回放内容。

## Canonical response

```json
{
  "id": "54c91ba3-b12d-4490-ae80-fdbd8f5bf508",
  "errorCode": "AUTH_FORBIDDEN",
  "errorMsg": null,
  "status": 403,
  "retryable": false,
  "details": {},
  "timestamp": "2026-08-30T17:00:00Z"
}
```

按 `contracts/http/schemas/api-errors.yaml#ApiError` 定义，全部 7 个字段（`id` / `errorCode` / `errorMsg` / `status` / `retryable` / `details` / `timestamp`）在 JSON 对象中均**必填**（`required`），不允许额外字段（`additionalProperties: false`）；其中 `id`、`errorMsg`、`timestamp` 为 **nullable**，其余四项非空。`details` 必须是对象；无安全、稳定、可操作的结构化信息时返回空对象。HTTP status 必须与 `body.status` 相同。

- `id` 是本次错误的诊断标识（nullable）：`wotb-web` 的 typed `ApiException` 返回其异常实例 UUID（同时写进后端日志 `id=`），`wotb-web` 的非 typed / security / 兜底错误返回请求关联 ID（等于响应头 `X-Request-ID`）；`wotb-ai` 当前的 HTTP 错误处理器（`AiReviewExceptionHandler`、`TournamentRecognitionExceptionHandler`、`AiSecurityErrorWriter`）返回 `id: null`。用户将非空 `id` 提供给开发者后，后端日志可按同一 `id` 检索具体异常或请求。
- `errorCode` 是稳定大写机器码（`^[A-Z][A-Z0-9_]*$`）：typed 路径取 `ApiErrorCode` / 服务契约码，未迁移的领域异常保留稳定大写字符串码。
- `X-Request-ID` 响应头在 `wotb-web` 保留，作为请求级关联（与 `RequestIdFilter` 的 `requestId`/`traceId` 一致），body 中不提供 `traceId` 字段。

客户端分支只使用 `errorCode`、`status`、`retryable` 和明确的 `details` 字段；文案由前端按 `errorCode -> i18n` 渲染，后端不返回 `messageKey`。

## Backend model

`wotb-web` 新路径使用 `ApiException`，其内部结构为：

| 字段 | 类型 | 用途 |
|---|---|---|
| `id` | UUID string | 单个异常实例的内部诊断 ID |
| `errorCode` | `ApiErrorCode` enum | 稳定错误语义及默认 HTTP status / retryable |
| `errorMsg` | nullable string | 可选的安全诊断说明；为空时日志用异常 `id` |

`id` 进入响应与日志；`errorMsg` 是可选安全诊断说明，可进入响应与日志。对外不再使用 body 级 `traceId`。

Spring Security 不经过 MVC advice，两个服务的 401/403 边界不同：

- **`wotb-web`**：`SecurityConfig` 统一由 `CanonicalAuthenticationEntryPoint` / `CanonicalAccessDeniedHandler` 写入 canonical `ApiErrorResponse`（401 `AUTH_UNAUTHENTICATED` / 403 `AUTH_FORBIDDEN`），并保留 Bearer challenge / insufficient-scope 响应头。
- **`wotb-ai`**：`AiServiceSecurityConfig` 仅对 `/api/ai/tournament-groups/` 路径经 `AiSecurityErrorWriter` 写入 JSON `ApiErrorResponse`（`id: null`、401 `AUTH_UNAUTHENTICATED` / 403 `AUTH_FORBIDDEN`）；`/api/ai/reviews/**` 的 401/403 仍走 Spring Security 默认 `BearerTokenAuthenticationEntryPoint` / `BearerTokenAccessDeniedHandler`（无 JSON body，仅 Bearer 响应头）。

## 错误码清单（唯一 wire 事实源：`contracts/http/schemas/api-errors.yaml`）

`contracts/http/schemas/api-errors.yaml` 当前定义 83 个 `ApiErrorCode` enum 值，按生产归属分为三类。

### `wotb-web` 活跃错误码（`com.wotb.web.util.apierror.ApiErrorCode`，41 项）

| errorCode | status | retryable | category | usage |
|---|---:|:---:|---|---|
| `AUTH_UNAUTHENTICATED` | 401 | false | authentication | 未登录、token 缺失/无效/过期 |
| `AUTH_FORBIDDEN` | 403 | false | authorization | 已登录但角色或资源权限不足 |
| `INVALID_ARGUMENT` | 400 | false | validation | 参数值/类型不合法 |
| `MISSING_PARAM` | 400 | false | validation | 必填 request parameter 缺失 |
| `INVALID_REQUEST` | 400 | false | validation | JSON、Bean Validation 或请求结构不合法 |
| `RATE_LIMITED` | 429 | false | capacity | 匿名 Battle Data Collector 请求超过每源或进程限额；客户端静默丢弃，不重试 |
| `SERVICE_UNAVAILABLE` | 503 | true | availability | 服务入口关闭或不可用（如 Battle Data Collector 关闭接收或上游暂不可用） |
| `FILE_TOO_LARGE` | 413 | false | validation | 文件超过对应入口的字节上限（如 CSV 限制 2 MiB、单回放 20 MiB 等） |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | false | protocol | Content-Type 不支持 |
| `METHOD_NOT_ALLOWED` | 405 | false | protocol | HTTP method 不支持 |
| `RESOURCE_NOT_FOUND` | 404 | false | resource | 通用资源不存在 |
| `REPLAY_BUSY` | 503 | true | capacity | Replay 容量许可（`ReplayCapacityLimiter`）暂时满载 |
| `TOURNAMENT_VERSION_CONFLICT` | 409 | false | tournament | 赛事、规则、日草稿或全局默认版本已变化（或未确认覆盖现有默认），须刷新后重试 |
| `TOURNAMENT_CSV_INVALID` | 400 | false | tournament-csv | CSV 文件格式、编码、列或积分不合法；`details` 提供 `rowNumber`、`column` 和稳定英文 `reason` |
| `TOURNAMENT_CSV_WORKSPACE_BUSY` | 409 | false | tournament-csv | 目标季赛存在共享草稿或进行中的修正，须先完成或丢弃 |
| `TOURNAMENT_LOCKED` | 409 | false | tournament | 赛事结构、已发布日或历史导入目标已锁定，不允许当前写操作 |
| `TOURNAMENT_RULES_INCOMPLETE` | 409 | false | tournament | 积分规则不完整（缺某日或对应名次分值），无法开放统计、保存默认或算分 |
| `TOURNAMENT_GROUP_CONFLICT` | 409 | false | tournament | 同日同军团跨组重复、重复截图哈希或历史导入同日积分冲突 |
| `TOURNAMENT_DUPLICATE_GROUP` | 409 | false | tournament | 目标小组号已存在且未指定替换/跳过策略 |
| `TOURNAMENT_NEW_CLAN_CONFIRMATION_REQUIRED` | 409 | false | tournament | 存在未登记的新军团简称，须显式确认新增（`details.clanTags`） |
| `TOURNAMENT_GROUP_COUNT_MISMATCH` | 409 | false | tournament | 应上传小组数未配置，或有效小组数量与应上传数不一致/超出上限 |
| `TOURNAMENT_RECOGNITION_UNAVAILABLE` | 503 | false | tournament | 业务侧未配置有效的 `TOURNAMENT_RECOGNITION_SIGNING_KEY` 或签发许可失败 |
| `TOURNAMENT_ALREADY_EXISTS` | 409 | false | tournament | 相同「年份 + 区服 + 季赛」的赛事已存在 |
| `TOURNAMENT_EVIDENCE_INVALID` | 400 | false | tournament | 赛事截图证据缺失、格式/哈希不合法或与当前日/修正期不匹配 |
| `TOURNAMENT_STORAGE_FULL` | 507 | false | tournament | 赛事证据目录磁盘剩余空间低于阈值 |
| `TOURNAMENT_STORAGE_ERROR` | 500 | false | tournament | 赛事证据本地文件读写失败 |
| `BROADCAST_VERSION_CONFLICT` | 409 | false | broadcast | 直播季赛版本已变化，须刷新后重试／重新确认删除数量 |
| `BROADCAST_NODE_CONFLICT` | 409 | false | broadcast | 重复积分轮次或已存在的八强／四强阶段根节点 |
| `BROADCAST_COVER_INVALID` | 400 | false | broadcast | 封面格式、实际解码、字节或尺寸不合法 |
| `BROADCAST_STORAGE_UNAVAILABLE` | 503 | false | broadcast | 直播封面对象存储未完成配置 |
| `BROADCAST_STORAGE_ERROR` | 502 | true | broadcast | 直播封面对象存储上传、读取或删除失败 |
| `CREATOR_UID_ALREADY_EXISTS` | 409 | false | creator | 规范化 UID 已被另一 UP 使用 |
| `RECOMMENDATION_ID_ALREADY_EXISTS` | 409 | false | creator | 规范化外部 ID（如 `VIDEO` 的 BV 号）已被同类型另一推荐条目使用 |
| `CREATOR_NOT_FOUND` | 404 | false | creator | 推荐条目、类别或等级记录不存在 |
| `CREATOR_INVALID_REQUEST` | 400 | false | creator | 推荐字段、UID/BV、整星、图片动作或输入结构不合法 |
| `CREATOR_CATEGORY_IN_USE` | 409 | false | creator | 删除类别会使至少一条推荐没有类别；先补配其他类别 |
| `CREATOR_LEVEL_IN_USE` | 409 | false | creator | 等级仍被 UP 引用；先更换等级或关闭实力评估 |
| `CREATOR_CONFIG_CONFLICT` | 409 | false | creator | 条目版本或引用的类别/等级配置已变化；保留草稿，重新加载最新资料后重试 |
| `CREATOR_STORAGE_UNAVAILABLE` | 503 | false | creator | 推荐图片存储未就绪，无图目录维护仍可独立使用 |
| `CREATOR_AVATAR_NOT_FOUND` | 404 | false | creator | 图片资源不存在或不可用于当前操作 |
| `INTERNAL_ERROR` | 500 | true | internal | 未分类服务端异常 |

### `wotb-ai` 活跃错误码（29 项，外加 1 项未入 OpenAPI 现状）

`wotb-ai` 的 HTTP 错误由 `AiReviewExceptionHandler` / `TournamentRecognitionExceptionHandler` / `AiSecurityErrorWriter` 统一返回 `ApiErrorResponse`（当前 `id` 为 `null`，`retryable` 按 `status == 503` 判定）；SSE 建流后的业务/上游错误通过 `error` 事件 `{"id": correlationId, "errorCode": "..."}` 传达。

#### 积分赛截图识别（`POST /api/ai/tournament-groups/recognize`）

| errorCode | status | retryable | usage |
|---|---:|:---:|---|
| `INVALID_RECOGNITION_REQUEST` | 400 / 415 | false | multipart / 参数缺失或请求媒体类型不支持 |
| `INVALID_RECOGNITION_PERMIT` | 403 | false | 业务签发的识别许可缺失、过期、签名无效或与图片/调用者不匹配 |
| `TOURNAMENT_RECOGNITION_NOT_CONFIGURED` | 503 | true | AI 侧未配置有效的 `TOURNAMENT_RECOGNITION_SIGNING_KEY` |
| `TOURNAMENT_RECOGNITION_BUSY` | 503 | true | 截图识别并发许可（`TOURNAMENT_RECOGNITION_MAX_CONCURRENT`）满载 |
| `TOURNAMENT_RECOGNITION_RATE_LIMITED` | 429 | false | 截图识别超过每分钟调用预算（`TOURNAMENT_RECOGNITION_CALLS_PER_MINUTE`） |
| `INVALID_TOURNAMENT_IMAGE` | 400 | false | 截图为空、无法读取或解码失败 |
| `INVALID_TOURNAMENT_IMAGE_DIMENSIONS` | 400 | false | 截图宽高不在 16–8192 px 或总像素超 2000 万 |
| `TOURNAMENT_IMAGE_TOO_LARGE` | 413 | false | 截图超过 10 MiB 上限 |
| `UNSUPPORTED_TOURNAMENT_IMAGE` | 415 | false | 截图魔数非 PNG/JPEG |

（该端点同时共用 `AUTH_UNAUTHENTICATED`、`AUTH_FORBIDDEN`、`METHOD_NOT_ALLOWED`、`INTERNAL_ERROR`、`AI_NOT_CONFIGURED`、`AI_TIMEOUT`（504）、`AI_RESPONSE_INVALID`（502）与 `AI_*` 上游码。）

#### AI Review HTTP 前置校验与准入（`POST /api/ai/reviews`、`POST /api/ai/reviews/{correlationId}/cancel`）

| errorCode | status | retryable | usage |
|---|---:|:---:|---|
| `AI_REVIEW_BUSY` | 503 | true | AI Review worker 池与有界队列满载 |
| `AI_REQUEST_TOO_LARGE` | 413 | false | 请求传输体或 gzip 解压后超过 16 MiB |
| `INVALID_AI_REQUEST` | 400 | false | JSON 语法、battle/projection 结构或装配校验失败 |
| `UNKNOWN_LOCALE` | 400 | false | `locale` 不在 `zh-CN` / `en-US` / `ru-RU` 白名单 |
| `INVALID_CORRELATION_ID` | 400 | false | `correlationId` 非 canonical UUID |
| `DUPLICATE_CORRELATION_ID` | 409 | false | 同 `correlationId` 仍有活跃进行中的复盘请求 |
| `UNSUPPORTED_BATTLE_CATEGORY` | 422 | false | 战斗模式归类为 `UNKNOWN`，不支持复盘 |

> **现状差异**：`AiReviewRequestConverter` 收到非 `identity` / `gzip` 的 `Content-Encoding` 时返回 `415 UNSUPPORTED_CONTENT_ENCODING`，该错误码当前尚未补入 `contracts/http/schemas/api-errors.yaml` 的 `ApiErrorCode` enum。

#### AI Review 运行时与上游（SSE `error` 事件，部分同时用于截图识别 HTTP）

| errorCode | usage |
|---|---|
| `AI_RATE_LIMITED` | 上游 provider 返回 429 限流 |
| `AI_UPSTREAM_UNAVAILABLE` | 上游 provider 5xx、网络异常或未分类运行时错误 |
| `AI_TIMEOUT` | 单次/整体调用预算耗尽或上游 408 / 读超时（不自动重试） |
| `AI_CANCELLED` | 请求被客户端取消端点或断连中止 |
| `AI_NOT_CONFIGURED` | 未配置 `AI_API_KEY` |
| `AI_INVALID_REQUEST` | 上游 provider 返回 400/422 或其他非预期 4xx |
| `AI_AUTHENTICATION_ERROR` | 上游 provider 返回 401/403 鉴权失败 |
| `AI_CONTEXT_TOO_LARGE` | 上游 provider 返回 413 或上下文长度超限 |
| `AI_EMPTY_RESPONSE` | 上游返回空内容（Team Call #2 触发一次 recovery，recovery 仍空则转 `AI_REVIEW_SCHEMA_FAILED`） |
| `AI_RESPONSE_INVALID` | 上游响应反序列化失败或截图识别 JSON 无法解析 |
| `AI_REVIEW_SCHEMA_FAILED` | Team Call #2 的 primary 与唯一一次 fresh JSON recovery 均未满足 `TeamAiReviewResult` contract（502 / SSE error） |
| `AI_TIMELINE_UNUSABLE` | Canonical `BattleTimeline` 无法构建或校验失败（hard gate，不调用 LLM） |
| `AI_PROMPT_MANDATORY_SECTION_TOO_LARGE` | 不可裁剪的必选 Prompt 段超出 token 预算 |

### 已退役 / 无活跃生产者的 wire 保留值（13 项）

以下枚举值仍保留在 `contracts/http/schemas/api-errors.yaml` 以维持 wire contract 兼容，当前**没有任何活跃 Java 生产者**（服务器无回放解析器，原 Processing/Export/Dataset 端点已删除）：

- Processing / Export / Dataset 已退役码：`PROCESSING_QUEUE_FULL`、`EXPORT_QUEUE_FULL`、`DATASET_REFERENCE_REQUIRED`、`JOB_NOT_FOUND`、`SOURCE_NOT_FOUND`、`SOURCE_NOT_READY`、`SOURCE_PROCESSING_FAILED`、`DATASET_UNAVAILABLE`。
- AI Grounding 与通用上游保留码：`AI_REVIEW_GROUNDING_FAILED`、`AI_QUEUE_FULL`、`AI_UPSTREAM_TIMEOUT`、`UPSTREAM_UNAVAILABLE`、`UPSTREAM_TIMEOUT`（后四项仅留在 `wotb-web` `ApiErrorFactory.retryable` 的分类表里，无实际抛出路径）。

`ApiErrorCode` 是从 OpenAPI 生成的 known-server registry，不会把 `NETWORK_ERROR`、`REQUEST_ABORTED`、`MALFORMED_ERROR_RESPONSE`、`UNKNOWN_ERROR` 或 `HTTP_<status>` 等浏览器/application fallback 当成服务端码；前端 `ApiError.errorCode` 仍保持 string，以容纳未列入 `ApiErrorCode` 的稳定领域码。新增 error code 必须同时更新 `contracts/http/schemas/api-errors.yaml`、后端测试与三语前端 locale；禁止为不同语义复用同一 `errorCode`。

## Frontend contract

HTTP boundary 直接使用生成的 `components['schemas']['ApiError']` wire type。parser 先按该 schema 校验 canonical response，再适配为前端 `ApiError` application model；application model 可以保留 nullable `status`、legacy correlation compatibility 与 client-local synthetic code，但这些字段/码不反向放宽或污染 OpenAPI wire contract。所有 API transport failure 最终规范化为 `ApiError`：

1. 优先解析 canonical `errorCode` 及其全部字段。
2. 兼容 legacy `{ "error": "CODE" }` 和纯稳定大写错误码文本。
3. 空 body、HTML proxy body、坏 JSON 依 HTTP status 映射稳定 fallback。
4. fetch `TypeError` 映射 `NETWORK_ERROR`；`AbortError` 映射 `REQUEST_ABORTED`。
5. feature panel 用 `apiErrorLabel` 展示本地化文案与诊断 ID（`errorCode -> i18n`，`id` 作为诊断 ID）；Retry 只由 `retryable` 驱动。局部错误不自动升级成全局 dialog。

`normalizeJobError`（`frontend/src/utils/http.ts`）仅作为前端历史兼容 helper 保留（服务端 Processing/Export Job 已退役），禁止继续扩展 per-code `if/else`。

HTTP status 按具体端点的 OpenAPI 定义解释：`204` 表示删除完成、写入成功无返回体或 AI 取消成功，不统一等同于 capability unavailable（与 `docs/architecture/http-contracts.md` 一致）。客户端本地解析/回放链路（如 Battle Playback）明确区分未登录、权限不足、网络问题、服务端错误与本地数据不足/不可用态，不得把数据不足伪装成 5xx。

## Logging and tracing

- `RequestIdFilter`（`wotb-web`）继承或生成最多 128 字符的安全 `X-Request-ID`，写入 request attribute 及 MDC 的 `requestId`/`traceId`。
- handled 4xx 以无 stack trace 的 INFO 记录；5xx 以 ERROR 记录完整 stack trace，并包含 `traceId`（请求关联）、错误 `id`（= 响应 body 的 `id`）、`errorCode`、status、method、path、errorMsg。
- 用户把非空错误 `id` 交给开发者后，可在日志中用 `id=<value>` 检索到同一异常实例（typed `ApiException` 的异常 id）或同一请求（非 typed / security / 兜底错误的请求关联 id）。
- client disconnect / broken pipe 保持 WARN，避免产生误导性 5xx response 和 ERROR stack trace。
- 不记录 Authorization、token、API key、密码、用户上传内容、完整 prompt / AI response 或自由格式请求体。

## 未类型化领域异常的统一兜底

`wotb-web` 中尚未迁移为 `ApiException` 的领域异常（如 `IllegalArgumentException`、`IllegalStateException`、`ResponseStatusException` 以及 `AdminBadRequestException` / `AdminConflictException` / `AdminInternalException`）均由 `GlobalExceptionHandler` 统一截获：从异常消息或 reason 提取符合 `^[A-Z][A-Z0-9_]*$` 的稳定错误码，按约定映射 HTTP status 与 `retryable`，包装为同一 canonical `ApiErrorResponse` envelope，同时补齐请求关联 `id` 与 `timestamp`，避免泄露自由格式异常文本或 stack trace。
