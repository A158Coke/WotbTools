# Keycloak Admin REST 用户检索能力（Admin Users 分页 / IdP 过滤）

> 本文是 Admin Users 服务端分页与按 IdP 过滤检索的**能力与实现事实源**。
> 结论只声明已被源码或字节码证据支持的部分；未验证边界在「测试边界」中显式列出。

## 1. 版本矩阵

| 组件 | 版本 | 来源 |
|---|---|---|
| Keycloak 服务器镜像 | `26.6.4` | `docker/Dockerfile.keycloak` |
| `keycloak-admin-client` | `26.0.9` | `java/wotb-web/pom.xml` |
| `keycloak-core` | `26.6.4` | `java/wotb-web/pom.xml` |

## 2. 当前实现边界

### 2.1 `KeycloakAdminUserService`

`java/wotb-web/src/main/java/com/wotb/web/config/KeycloakAdminUserService.java` 封装了用户管理与服务端检索调用：

- 单用户与角色管理：`getUser(String)`、`getFederatedIdentities(String)`、`hasRealmRole` / `addRealmRole` / `removeRealmRole`、`deleteUser(String)`。
- 无 IdP 过滤的分页检索：
  - `searchUsers(String query, int first, int max)`：有文本时调用 `users.search(query.trim(), first, max, true)`（`briefRepresentation=true`），无文本时调用 `users.list(first, max)`。
  - `countUsers(String query)`：有文本时调用 `users.count(query.trim())`，无文本时调用 `users.count()`。
- 按 IdP alias 过滤的分页检索：
  - `searchUsersByIdpAlias(String idpAlias, String usernameQuery, int first, int max)`：调用 11 参数 `users.search(...)`。
  - `countUsersByIdpAlias(String idpAlias, String usernameQuery)`：调用 10 参数 `users.count(...)`。

### 2.2 `GET /api/admin/users`

`AdminUserController` 与 `AdminUserService` 对外提供服务端分页入口 `GET /api/admin/users`（参数：`query`、`segment=keycloak|local`、`idpAlias`、`page`，默认 `0`、`size`，默认 `25`，上限 `100`）：

- `segment=keycloak`（默认）：以 Keycloak 作为唯一分页权威源，可发现无本地 `user_profile` 的 Keycloak-only 用户；当提供 `idpAlias` 时路由至 `searchUsersByIdpAlias` / `countUsersByIdpAlias`，否则路由至 `searchUsers` / `countUsers`。当前页本地资料增强使用一次 `findByKeycloakUserIdIn` 批量 IN 查询，避免 N+1。
- `segment=local`：以本地 `user_profile` 作为分页权威源，并对当前页记录逐条调用 `KeycloakAdminUserService.getUser` 标记 `keycloakUserMissing` 孤儿绑定（每页最多 `size` 次 Admin 调用）。该 segment 不支持 `idpAlias`，传入时返回 HTTP 400（`IDP_FILTER_REQUIRES_KEYCLOAK_SEGMENT`）。

## 3. Admin Client 能力矩阵

| 能力 | 结论 | 证据 |
|---|---|---|
| 用户分页检索 | **支持** | `UsersResource.list(Integer first, Integer max)`；`search(String search, Integer first, Integer max, Boolean briefRepresentation)` |
| 总数 count（分页必需） | **支持** | `UsersResource.count()` / `count(String search)` |
| 按 IdP alias 过滤 | **支持** | admin-client 26.0.9 字节码中 `search`/`count` 重载带 `@QueryParam("idpAlias")` 与 `@QueryParam("idpUserId")` |
| 按 ids 批量取用户 | **不支持** | 全部重载与 `count` 均无 `ids` 参数；只能逐个 `getUser(id)` |

## 4. 精确签名与客户端重载约束

`KeycloakAdminUserService` 实际调用的按 IdP 过滤重载：

- **11 参数 `search`**（列表查询，按 `username` + `idpAlias` 维度过滤，`briefRepresentation=true`）：

```java
List<UserRepresentation> search(String username, String firstName, String lastName,
                                String email, Boolean emailVerified,
                                String idpAlias, String idpUserId,
                                Integer first, Integer max,
                                Boolean enabled, Boolean briefRepresentation)
// 实际调用：
// users.search(usernameQuery, null, null, null, null, idpAlias, null, first, max, null, true)
```

- **10 参数 `count`**（总数查询，同样使用 `username` + `idpAlias` 维度，确保与列表过滤语义一致）：

```java
Integer count(String search, String lastName, String firstName, String email,
              Boolean emailVerified, String username, Boolean enabled,
              String idpAlias, String idpUserId, Boolean exact)
// 实际调用：
// users.count(null, null, null, null, null, usernameQuery, null, idpAlias, null, null)
```

无 IdP 过滤的自由文本列表重载：

```java
List<UserRepresentation> search(String search, Integer first, Integer max)
List<UserRepresentation> search(String search, Integer first, Integer max, Boolean briefRepresentation)
List<UserRepresentation> search(String search, Boolean enabled, Integer first, Integer max)
```

### 4.1 关键客户端约束

`keycloak-admin-client` 26.0.9 的列表查询重载中，不存在同时接受自由文本 `search` 与 `idpAlias` 的方法签名：

- 带 `idpAlias` 的 11 参数 `search` 重载仅支持 `username` / `firstName` / `lastName` / `email` / `emailVerified` 维度；
- 带自由文本 `search` 的列表重载没有 `idpAlias` 参数。

因此 `idpAlias` 生效时，`searchUsersByIdpAlias` 与 `countUsersByIdpAlias` 统一将文本过滤条件映射到 `username` 维度（Keycloak 对 `username` 执行子串/前缀匹配，覆盖按用户名定位外部 IdP 用户的场景），使分页列表与 `total` 计数口径严格一致。禁止先拉取一页再在内存中过滤 `idpAlias`（避免破坏分页总数与页大小语义）。

## 5. 设计约束

- **分页权威**：`segment=keycloak` 以 Keycloak `first` / `max` 为唯一分页权威，本地 profile 增强按当页 ID 集合做一次 IN 查询，禁止列表路径逐用户调用 `getUser` 或 `getFederatedIdentities`。
- **详情增强**：`getFederatedIdentities` 仅在单用户详情页 `GET /api/admin/users/{keycloakUserId}` 按需拉取。
- **孤儿绑定检测**：因 Keycloak 无批量按 ID 查询能力，`segment=local` 以本地 DB 分页为权威并对当页候选逐条调用 `getUser`，调用量由每页 `size` 上限（100）界定。
- **事务边界**：`AdminUserService.searchUsers` 刻意不加外层 `@Transactional`，避免在等待外部 Keycloak Admin HTTP 调用期间长期占用数据库连接池连接。

## 6. 测试边界

- **已覆盖**：`AdminUserPaginationTest` 与 `KeycloakAdminUserServiceTest` 使用 Mockito 验证了 `segment=keycloak|local` 路由、`idpAlias` 参数传递、`size` 夹紧与错误处理边界。
- **未覆盖**：仓库目前尚无针对真实 Keycloak `26.6.4` 容器的 `idpAlias` 查询参数集成测试；上述按 `idpAlias` 过滤的服务端行为依据 `keycloak-admin-client` `26.0.9` 字节码参数注解与 Keycloak 服务端 `UsersResource` 文档，尚未经真实容器端到端回归锁定。

## 7. 引用

- Keycloak 服务端 Admin REST `UsersResource` javadoc：<https://www.keycloak.org/docs-api/latest/javadocs/org/keycloak/services/resources/admin/UsersResource.html>
- Keycloak admin-client `UsersResource` javadoc（26.3.2 线）：<https://www.keycloak.org/docs-api/26.3.2/javadocs/org/keycloak/admin/client/resource/UsersResource.html>
- 相关上游 issue（admin UI 增加按 IdP alias 搜索）：<https://github.com/keycloak/keycloak/issues/25997>
