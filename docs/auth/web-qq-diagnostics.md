# Web QQ 登录诊断（`cookie_not_found` 取证手册）

Web QQ 登录排障原则：**先取证再修复，不凭猜测修改认证链路**。本文档定义 SPA 侧诊断事件的
schema、失败分类法，以及需要在 TX 生产环境执行的取证清单。前端只拥有「SPA 能看到的
少数事实」；决定性证据在 Keycloak / Caddy 侧，按下文清单逐项取证。

## 1. SPA 侧诊断事件（`[auth-diag]`）

`frontend/src/platform/authDiagnostics.ts` 将诊断事件以单行 JSON 输出至浏览器控制台（`console.info('[auth-diag]', …)`，
可 grep / jq），并在模块内部维护最近 30 条事件的环形缓冲，通过模块导出函数 `snapshot()` 读取
（不向 `window` 暴露全局挂载对象）。

| 事件 | 字段（全部布尔 / 枚举） | 含义 |
|---|---|---|
| `login_started` | `destination`（view 名或路径） | 用户点了登录、SPA 即将整页跳向 Keycloak |
| `return_facts` | `hasCode` / `hasState` / `hasSessionState` / `hasIss` | 回程 URL 上 OIDC 参数的**存在性** |
| `return_facts` | `hasError` + `error`（固定枚举码） | Keycloak 把登录失败弹回了 SPA（如 `identity_provider_login_failure`、`access_denied`） |

字段纪律：**只读参数存在性，绝不复制参数值**——code / state / token / cookie 值一律不落。
`useAuth` 既有 `[auth] init_started / init_completed / init_failed / init_timeout` 行与之配对
（generation 可串联）。

时间线读法：`login_started(T0)` →（用户在 Keycloak/QQ 上操作）→
`return_facts(T1)`：

- **有 `code`**：Keycloak 完整走完 broker 并签发了授权码 → 断点不在 broker cookie，
  看 token 交换与后续；
- **有 `error`**：Keycloak 主动把失败弹回 → 取 error 码对应类别（见下节）；
- **什么都没有（用户手动返回/刷新）**：用户停在了 Keycloak 的错误页 →
  决定性证据在 Keycloak 服务端日志与 cookie（下节清单）。

## 2. 失败分类法（不要把四类混成一个数字）

| 类别 | Keycloak 事件 / 错误 | 含义 | 典型根因方向 |
|---|---|---|---|
| A | `cookie_not_found` | broker 回调时读不到 auth session cookie | cookie 属性 / 代理头 / 会话被重启清掉 |
| B | `Failed to verify login action` | first-broker-login 表单校验失败 | **多数是 A 的下游症状**；也可能主题（`login_theme=wotbtools`）部署漂移 |
| C | `expired_code` | 授权码过期 / 重复 callback | 用户停留过久、刷新、重复提交 |
| D | `identity_provider_login_failure` | QQ 侧失败 | QQ App 凭据 / API / provider 故障 |

**噪音**（不得计入生产登录可靠性指标）：localhost `silent-check-sso.html` 的
`invalid_redirect_uri`、invalid password、user_not_found、admin-console 操作。

## 3. 服务端取证清单（TX 生产环境执行）

### 3.1 核验线上实际下发的 cookie 属性（A 类第一判据）

```bash
curl -sI 'https://auth.wotbtools.com/realms/wotbtools/protocol/openid-connect/auth?client_id=wotbtools-web&redirect_uri=https%3A%2F%2Fwotbtools.com%2F&response_type=code&scope=openid&state=diag' \
  | grep -i 'set-cookie'
```

对每一枚 `AUTH_SESSION_ID` / `AUTH_SESSION_ID_LEGACY` / `KC_RESTART` 核对：
`Secure` 存在、`SameSite` 值、`Path`、`Domain`（host-only 还是 domain 形）。
`--proxy-headers=xforwarded` 下 Keycloak 必须知道自己是 https——若看到缺 `Secure`
的 `SameSite=None`，现代浏览器会**直接拒收**，这正是 `cookie_not_found` 的经典机制。

### 3.2 核验运行中的容器参数与仓库一致

```bash
# TX 生产 Compose project 为 deploy，容器名为 deploy-keycloak-1（或用 docker ps -qf label=com.docker.compose.service=keycloak 定位）
docker inspect -f '{{.Config.Cmd}}' deploy-keycloak-1
docker inspect -f '{{.State.StartedAt}}  restarts={{.RestartCount}}' deploy-keycloak-1
```

必须包含 `--hostname=https://auth.wotbtools.com --proxy-headers=xforwarded`。
**旧容器若先于某次配置修复启动，跑的仍是旧参数**——以运行中实例为准，不以仓库为准。

### 3.3 时间线相关性（A 类 vs 部署事故）

```bash
docker logs --timestamps deploy-keycloak-1 2>&1 | grep -E 'cookie_not_found|Failed to verify login action'
docker inspect -f '{{.State.StartedAt}}' deploy-keycloak-1
```

把 `cookie_not_found` 的时间戳与 Keycloak 重启 / `administrator command` /
JGroups `connection closed`（日志已出现）对齐：**重启后 in-flight 登录的 auth session
丢失属预期行为**，不属于 cookie 策略问题；只有稳定复现于正常操作路径的才算 blocker。

### 3.4 broker 回调的 HTTP 层证据（已上线的受控访问日志）

`deploy/tx/Caddyfile` 为 `auth.wotbtools.com` 开启受控访问日志（Caddy 的 `log` 是站点级指令，无法只挂某条路径；路径筛选交给下面的 LogQL），并且
**在写 stdout 之前**由 Caddy 的 filter 编码器按**白名单**剥掉内容：原始 `request>uri`
（连同整个 query string）、全部请求头与全部响应头都被删除，再由 `log_append` 只写回
`path` 与 `ua`。经 `deploy/tx/alloy` 送 Loki，标签 `container_name="caddy"`，并带
`compliance="security"`（留存 190 天，见
[`operations/security-log-retention.md`](../operations/security-log-retention.md)）；校验脚本断言字段白名单齐全，且配置用真实 Caddy（`caddy validate`）在 CI 中适配通过。

> 2026-10-16 起不再是「删掉 code / state / session_state / iss 几个已知 query 参数」的
> 黑名单口径：RP-initiated logout 会把完整 ID token 作为 `id_token_hint` query 参数发到本
> 站点，授权回程的 `Location` 响应头同样带 code / state，黑名单挡不住它们。整体删除严格
> 强于逐参数删除，原先被点名的参数仍然不可能出现。

保留的字段足以回答两件事：

```logql
# 谁在打 broker 回调（UA / 路径 / 状态码；IP 是 datacenter 还是住宅网段）
{container_name="caddy"} |~ "broker" | json | line_format "{{.ua}} {{.path}} {{.status}}"
```

- **真实用户 vs 机器人**：UA 与来源 IP 网段；实测 72h 内 234 条 `cookie_not_found` 里约
  83 条来自腾讯云机房段且表现为"同一秒 8–10 个不同 IP 齐打"（扫描器），151 条来自住宅 /
  移动网段（真实用户，同一 IP 反复重试）。
- **哪类客户端**：移动 QQ 内置浏览器 / WebView / 桌面 Chrome 在 UA 上可分辨——这正是
  "cookie 从未送到"与"送到了但被过滤"之外的第三条判别线。

查询方式（从任意能连 WireGuard 的 TX 主机；生产 Grafana 的 Keycloak 看板另有对应面板）：

```bash
curl -sG 'http://10.20.0.2:3100/loki/api/v1/query_range' \
  --data-urlencode 'query={container_name="caddy"} |~ "broker"' \
  --data-urlencode "start=$(date -d '-2 hours' +%s)000000000" \
  --data-urlencode "end=$(date +%s)000000000" --data-urlencode 'limit=50'
```

### 3.4b 一次失败登录的完整跳链（浏览器 DevTools，Network 面板，可选手工复核）

1. 清 cookie → 点 QQ 登录 → 一直保留 Network 记录（Preserve log）。
2. 关注三跳：SPA → `auth.wotbtools.com/.../auth`（Set-Cookie 是否出现）；
   → `graph.qq.com/...`；→ QQ 回 `auth.wotbtools.com/realms/wotbtools/broker/idp-qq/endpoint`
   ——**这一跳的请求是否带上了 `AUTH_SESSION_ID` cookie**（Cookie 列）。
3. 没带 = 浏览器拒收/丢了 cookie（回到 3.1 的属性核验）；带了仍 `cookie_not_found`
   = Keycloak 侧会话存储问题（重启清空 / 集群路由），与 3.3 对齐。

### 3.5 主题漂移（B 类独立检查）

realm 的 `login_theme=wotbtools` 覆盖了登录与 first-broker-login 页面。核对线上主题
版本与本仓部署是否一致：`Failed to verify login action` 若集中在主题表单 POST 上，
而 A 类证据不足，优先排查主题模板里的 action URL / cookie 相关改动历史。

## 3bis. 实测取证结论（2026-10-04，72h 窗口）

经 TX 主机 WireGuard 直连生产 Loki（`{container_name="keycloak"}`）取得，全部为只读查询：

| 观察 | 数值 | 结论 |
|---|---|---|
| `cookie_not_found` 总数 | 234（72h，96 个 IP） | 主要失败信号 |
| 与 Keycloak 启动相距 >10 分钟的占比 | **226 / 232** | **部署 / 重启丢会话假设排除**（且会话本就在 PostgreSQL 里，重启不丢） |
| `Failed to verify login action` | 25，全部在 ±10s 内伴随 `cookie_not_found` | **B 确认是 A 的下游症状**（分类法成立） |
| `cookie_not_found` 事件的 `identityProvider` 字段 | **全部缺失** | 回调时读不到会话，本就无从判定 IdP——与"cookie 没送到"一致 |
| 腾讯云机房段事件 | 83 条 / 42 IP，典型形态"同一秒 8–10 个不同 IP 齐打" | **扫描器噪音**（Grafana Keycloak 看板已按此分流） |
| 住宅 / 移动网段事件 | 151 条 / 54 IP（如 223.104.x 中国移动、182.240.x），同一 IP 反复失败（36 次 / 19 次） | **真实用户**，实际受影响面 |
| 成功事件 | `org.keycloak.events` 72h 内**只有 WARN** | 日志口径下**算不出成功率**；成功率只能靠 SPA 侧 `[auth-diag]` + 会话创建计数补齐 |

由此把根因收窄为：**QQ 回调请求没有携带（或无效）AUTH_SESSION_ID 会话 cookie**（Keycloak 只在
这种情况下打 `cookie_not_found`；"会话不存在"是另一类错误），且受影响面是移动端用户而非机房扫描器。
下一步判别（"cookie 从未产生" vs "产生了但没被带回"）依赖 §3.4 已上线的 broker 访问日志（UA +
状态码）与受影响用户的复现——两者都不需要再改动服务端配置。

## 4. 修复边界（取证证实后）

允许落点：Keycloak hostname/proxy 参数、Caddy 头链、cookie 属性（经由升级路径）、
IdP callback 配置、broker flow 配置、主题、部署/会话连续性。

**禁止**：disable 校验、忽略缺失 cookie、削弱 state 校验、disable PKCE、
接受无效 first-login action——一切「为了让日志闭嘴」的改动。

## 5. Android 网页跨浏览器回跳与恢复

QQ 一键登录可能由系统默认浏览器接收，网页无法控制 QQ/Android 选择的接收应用。
账户页在 Android 普通浏览器登录前提示：先在系统默认浏览器打开本站，再发起登录；APK 不显示此提示。

SPA 收到 OIDC 回跳参数时，原交易的校验与消费全部交给 keycloak-js（state、nonce、PKCE）。
匹配原交易的 `prompt=none` 探测返回 `error=login_required` 时，SDK 正常完成初始化，
账户页保留未登录说明与 Android 登录前提示。只有无法匹配原交易或 SDK 拒绝回跳时才显示恢复说明。
回跳初始化期间拦截 SDK 自动发起的新登录，不创建静默 iframe，也不允许接收浏览器的已有 SSO 掩盖原交易失败；
过期交互登录同样需用户显式重试。
显式重启登录会从新的 redirect URI 清除已识别的 OIDC query 参数，保留产品上下文与普通页锚点，
避免未消费的旧 query 随新交易带回、刷新后再次报错。普通无回跳访问仍使用原来的 `check-sso`；重新登录必须由用户点击，不自动循环授权。

此修复只提供可恢复流程，不宣称控制浏览器回跳或已定位 broker cookie 丢失。
若失败停留在 Keycloak 页面，SPA 尚未收到回跳，仍按 §3 取证；不放宽服务端 cookie/state 校验。

人工验收：Edge 发起/Chrome 默认，接收方分别有/无 SSO；Chrome/Edge/夸克同浏览器新标签页；
QQ 授权取消与再次登录；候选 APK 的 QQ 回 App。记录每一跳所在应用与脱敏状态，
以原交易完成或明确提示后在默认浏览器重新发起成功为准，不能以旧 SSO 账户页充当成功证据。
