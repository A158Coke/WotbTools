# Keycloak Protocol Mapper 与 Client Scope 完全指南

> 本文用 WotBTools 的 Wargaming 登录真实例子，讲透「用户属性 → JWT Claim → 前端/后端消费」的完整机制，以及 Client 级 mapper 与 Client Scope 级 mapper 的区别、生产 realm 手工补 mapper 的标准做法。适合在「JWT 里为什么没有某个字段 / 登录后业务没生效 / 要不要用 client scope」时查阅。

## 1. 三个核心概念

| 概念 | 在哪 | 谁能看到 | 例子 |
|---|---|---|---|
| **User Attribute**（用户属性） | 存在 Keycloak 用户档案上 | 只有 Keycloak 内部知道 | `region = EU`、`wotb.account_id = 572253806` |
| **Claim**（声明） | 写进 JWT 里 | 拿到 token 的人都能读（前端 `tokenParsed`、后端） | `"wotb_region": "EU"` |
| **Protocol Mapper** | 挂在 client 或 client scope 上的「翻译规则」 | 只影响 token 生成 | 把 `region` 属性翻译成 `wotb_region` claim |

**关键：用户属性不会自动出现在 JWT 里。** Keycloak 签发 token 时逐个执行该 client 关联的 protocol mappers，把属性翻译成 claims。没有 mapper = 属性存在但 JWT 里看不到 = 前端和后端都读不到。

## 2. 完整链路（WG 登录示例）

```text
WG 登录成功
  → Provider 写入用户属性（region / wotb.account_id / wotb.nickname / wotb.verified / displayName）
  → Keycloak 用户档案
  → 用户申请 token
  → Keycloak 遍历 client 的 protocol mappers
      region           → wotb_region
      wotb.account_id  → wotb_account_id
      wotb.nickname    → wotb_nickname
      wotb.verified    → wotb_verified
  → JWT claims
  → 前端 isWargamingLogin 判断 / 后端创建或同步 WARGAMING Profile
```

2026-08-06 生产故障就是链路中断：用户属性已正确写入（`region=EU`、`wotb.*` 齐全），但生产 `wotbtools-web` client 没有任何 mapper → JWT 无 claims → 后端把 WG 用户当 CN → 创建空 CN/MANUAL Profile → 个人中心显示「尚未绑定 + 设置游戏账号」。

## 3. 一个 Mapper 的字段含义

仓库 `infra/tofu/keycloak/protocol-mappers.tf` 中的真实 HCL 声明（`local.protocol_mappers` 同时驱动 `wotbtools_web` 与 `wotbtools_android`）：

```hcl
locals {
  protocol_mappers = {
    region = {
      name           = "wotb-region-mapper"
      user_attribute = "region"
      claim_name     = "wotb_region"
      claim_type     = "String"
    }
    # 其余 display_name / account_id / nickname / verified 见 protocol-mappers.tf
  }
}

resource "keycloak_openid_user_attribute_protocol_mapper" "wotbtools_web" {
  for_each = local.protocol_mappers

  realm_id            = keycloak_realm.wotbtools.id
  client_id           = keycloak_openid_client.web.id
  name                = each.value.name
  user_attribute      = each.value.user_attribute
  claim_name          = each.value.claim_name
  claim_value_type    = each.value.claim_type
  add_to_id_token     = true
  add_to_access_token = true
  add_to_userinfo     = true
}
```

| HCL 属性（Keycloak config 键） | 含义 |
|---|---|
| 资源类型 `keycloak_openid_user_attribute_protocol_mapper`（`oidc-usermodel-attribute-mapper`） | 映射器类型：将用户属性映射为 OIDC JWT claim |
| `user_attribute`（`user.attribute`） | **读**哪个用户属性（来源） |
| `claim_name`（`claim.name`） | **写**成哪个 claim 名（目标） |
| `claim_value_type`（`jsonType.label`） | JWT 中值的类型：`String` / `boolean` / `int` 等。`wotb_verified` 必须为 `boolean`，后端才能按布尔值判断 |
| `add_to_id_token` / `add_to_access_token` / `add_to_userinfo`（`id.token.claim` / `access.token.claim` / `userinfo.token.claim`） | 三个开关，决定 claim 写入 ID Token / Access Token / UserInfo。后端资源服务器校验 **Access Token**，`add_to_access_token` 必须为 `true` |

## 4. Client 级 mapper vs Client Scope 级 mapper

区别只有一句：**mapper 挂在哪，决定哪些 client 的 token 会带这些 claims**。

```text
Client 级：
  wotbtools-web     ──┬── mapper: region → wotb_region
                      └── mapper: wotb.account_id → wotb_account_id
  wotbtools-android ──┬── mapper: region → wotb_region
                      └── mapper: wotb.account_id → wotb_account_id
  → 只有这两个 client 的 token 有这些 claims（各挂一份，内容相同）

Client Scope 级：
  wotb-claims (Client Scope) ──┬── mapper: region → wotb_region
                               └── mapper: wotb.account_id → wotb_account_id

  wotbtools-web ──关联──> wotb-claims   （默认 scope：自动应用）
  admin-client  ──关联──> wotb-claims   （可选 scope：手动勾选）
  → 所有关联了 wotb-claims 的 client 都带这些 claims
```

| | Client 级 mapper | Client Scope 级 mapper |
|---|---|---|
| 作用范围 | 只有这一个 client | 所有关联该 scope 的 client |
| 配置位置 | Client → Mappers | Client Scopes → 某 scope → Mappers |
| 复用性 | 差（每个 client 各配一份） | 好（一份配置多处引用） |
| 适合场景 | 只有 1 个 client，或某 client 独有 claims | 多个 client 需要同一组 claims |
| 冲突 | 不冲突 | 若 client 同时挂 scope 与同名 mapper，claim 会互相覆盖 |

**WotBTools 现状**：需要 WG claims 的前端 client 有两个 —— `wotbtools-web`（浏览器）与
`wotbtools-android`（Android 2.0 原生 OIDC）。二者都用 **client 级 mapper**，由 TX-local OpenTofu 管理：
`keycloak_openid_user_attribute_protocol_mapper.wotbtools_web` 与 `.wotbtools_android` 各自
`for_each = local.protocol_mappers`，即**同一份 mapper 定义**（`protocol-mappers.tf` 的
`local.protocol_mappers`）投影到两个 client。

**何时迁到 Client Scope**：现在已进入「多个 client 需要同一组 claims」的局面，迁到一个 `wotb-claims`
client scope 在结构上更优。但 Android 2.0 认证改造刻意**不**顺手做这次迁移：把既有 web mapper 资源
改成 scope 关联，会在一次 auth cutover 里引入对生产 web client mapper 的 destroy/recreate 风险，
收益只是配置更整齐。要做就单独开一个 PR，先 `tofu plan` 确认 web mapper 不出现 delete/replace，
并同步 `validate-plan.sh` 的保护规则。

> 注：Keycloak 自带默认 scopes（`profile` / `email` / `roles`…），你常见的 `preferred_username`、`realm_access.roles` 就来自它们——这也是为什么没配 mapper 也能看到这些 claim。

## 5. OpenTofu 管理 mapper（标准做法）

`infra/tofu/keycloak/protocol-mappers.tf` 是 mapper 的唯一声明来源。不要用 realm JSON
或手工 `kcadm` 创建配置；apply 后可用 Admin Console 只读核对：

```bash
# 只读验证（OpenTofu apply 后执行，勿手工 create/update；TX Compose project 为 deploy，容器名 deploy-keycloak-1）
docker exec deploy-keycloak-1 /opt/keycloak/bin/kcadm.sh config credentials \
  --server http://localhost:8080 --realm master \
  --user "$KC_BOOTSTRAP_ADMIN_USERNAME" --password "$KC_BOOTSTRAP_ADMIN_PASSWORD"
CID=$(docker exec deploy-keycloak-1 /opt/keycloak/bin/kcadm.sh get clients -r wotbtools \
  -q clientId=wotbtools-web --fields id | python3 -c 'import sys,json;print(json.load(sys.stdin)[0]["id"])')
docker exec deploy-keycloak-1 /opt/keycloak/bin/kcadm.sh get \
  "clients/$CID/protocol-mappers/models" -r wotbtools
```

WotBTools 需要的 5 个 mapper（名称 / 属性 → claim / 类型）：

| Mapper 名 | user.attribute | claim.name | jsonType |
|---|---|---|---|
| display-name-mapper | `displayName` | `displayName` | String |
| wotb-region-mapper | `region` | `wotb_region` | String |
| wotb-account-id-mapper | `wotb.account_id` | `wotb_account_id` | String |
| wotb-nickname-mapper | `wotb.nickname` | `wotb_nickname` | String |
| wotb-verified-mapper | `wotb.verified` | `wotb_verified` | **boolean** |

> mapper 是 client 配置，**无需重启**；但已签发的旧 token 不含新 claims，用户需**重新登录**。

## 6. 自查与验证

- **看某个 client 最终会发哪些 claims**：Admin Console → Clients → `wotbtools-web` → **Client scopes** 页签。该页会把「client 直接挂的 mapper」和「关联 scope 的 mapper」合并展示。
- **看 token 实际内容**：前端 `tokenParsed`，或 F12 → 任一 API 请求的 `Authorization: Bearer xxx`，把 payload 段 base64 解码。
- **后端**：`JwtUtil.currentWotbRegion()` 读不到 = mapper 未生效或用户属性未写入。先查用户属性（Admin Console → Users → 该用户 → Attributes，或 kcadm `get users`），再查 mapper。
- **典型症状 → 根因对照**：
  - JWT 无 `wotb_*`、后端当 CN、个人中心显示「设置游戏账号」→ 缺 mapper（或用户属性未写入）。
  - 用户属性有值但 JWT 无 claim → mapper 缺失/未启用（`access.token.claim` 为 false）。
  - 有 claim 但 `wotb_verified` 是字符串 `"true"` 而非布尔 → mapper `jsonType.label` 不是 boolean（后端已兼容字符串，但应修正为 boolean）。
