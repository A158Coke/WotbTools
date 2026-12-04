# TX Business PostgreSQL OpenTofu root

本 OpenTofu root 仅管理 Business PostgreSQL 的逻辑资源：权威业务数据库 `wotb`、应用角色 `control_api` 及其数据库级权限授予（grant）。Docker Compose 负责 `business-postgres` 运行时容器，必须在 TX 上发布本地管理端口 `127.0.0.1:25432:5432` 及 WireGuard 私网服务端点 `10.20.0.1:25432:5432`。生产 Business API（`business-api`）通过 TX1 WireGuard 端点 `10.20.0.1:25432` 连接该数据库（Docker-local `business-postgres:5432` 仅保留为回滚 placement）；本 root 的 OpenTofu provider 继续硬固定在 TX loopback `127.0.0.1:25432`。

Business PostgreSQL 与 Keycloak PostgreSQL 刻意隔离：

```text
Compose        business-postgres                   keycloak-postgres
OpenTofu root  infra/tofu/postgres-business        infra/tofu/postgres-keycloak
local state    postgres-business-tofu-state/       postgres-keycloak-tofu-state/
marker         business-postgres.tofu-provisioned  —（keycloak.tofu-provisioned 由 infra/tofu/keycloak 的 deploy/tx/keycloak-tofu.sh 写入）
```

本 root 不创建任何业务表、索引、序列或行数据。Flyway（`java/wotb-web/src/main/resources/db/migration`）始终是应用 schema 的唯一 owner；OpenTofu 仅声明 database、role 与 grant。

## 执行边界

OpenTofu 的 plan 与 apply 仅在 TX 宿主执行，从不在 GitHub-hosted runner 上运行。workflow 在 GitHub 侧无 backend 校验格式与配置，通过 SSH 将本 root 暂存到 TX 的不可变 SHA 目录，再经 SSH 在 TX 本地调用 `tofu`。provider 硬性限制在 `127.0.0.1:25432`，无法连接公网地址或 WireGuard 网络。本 root 不包含任何 `remote-exec`、SSH 隧道或 provisioner。

敏感的本地 state 仅保存在 TX 宿主（root-only）：

```text
/opt/wotb-tx/postgres-business-tofu-state/terraform.tfstate
```

`deploy/tx/deploy.sh` 不会创建 `/opt/wotb-tx/postgres-business-tofu-state` 目录；`.github/workflows/business-postgres.yml` 在执行前校验该目录（非符号链接）与非空 `terraform.tfstate`（非符号链接）已预先存在（父目录由预先 bootstrap 以 0700 创建），否则 fail-closed 且绝不初始化空 state 替代品。应用 role 密码通过 provider 的 `password_wo` 字段与 `business_role_password_version` 传入，不持久化为 state 属性；管理员密码仅用于 provider 配置。所有 owner-host state 路径、bootstrap 要求与备份范围见 `docs/operations/opentofu-local-state.md`。

## 凭据注入

凭据仅通过 GitHub Actions 经 SSH 会话注入到 TX 进程环境（来自 `secrets.*` / `vars.*`），不需要也不允许引入运维手工维护的 TX env 文件：

```text
TX_BUSINESS_POSTGRES_ADMIN_USER       GitHub Actions Variable
TX_BUSINESS_POSTGRES_ADMIN_PASSWORD   GitHub Actions Secret
TX_BUSINESS_DB_NAME                   GitHub Actions Variable
TX_BUSINESS_DB_USERNAME               GitHub Actions Variable
TX_BUSINESS_DB_PASSWORD               GitHub Actions Secret
TX_BUSINESS_DB_PASSWORD_VERSION       GitHub Actions Variable
```

`.github/workflows/business-postgres.yml` 在远程 SSH 会话中直接将上述 6 个值 export 为以下 6 个 `TF_VAR_*` 环境变量（不由 `deploy/tx/deploy.sh` 负责映射）：

- `TF_VAR_postgresql_admin_username`
- `TF_VAR_postgresql_admin_password`
- `TF_VAR_business_database_name`
- `TF_VAR_business_role_name`
- `TF_VAR_business_role_password`
- `TF_VAR_business_role_password_version`

严禁将管理员密码或应用角色密码写入 `terraform.tfvars`、workflow inputs、日志、state 或 plan 产物。

## 安全约束

受管的 role、database 与 grant 均启用 `prevent_destroy`。此外，`validate-plan.sh` 在 apply 前拒绝以下任意情况：

- 任何 `delete` 动作，包括删除 role 与 `delete`+`create` 替换；
- 对 database 或 grant 的任何 `update`；
- 三个声明地址之外的任何 resource address；
- apply 后第二次 plan 存在非空变更集（`--require-no-changes`）。

已知安全的应用密码轮换只会产生对 `postgresql_role.control_api` 的原地 `update`，且 apply 后的第二次 plan 必须完全 no-op。从本 root 移除 address 不是受支持的退役流程——数据库退役必须是单独审批并审计的迁移操作，备份或恢复过程中绝不会删除源数据库。

## Provider 镜像源

生产环境的 provider 安装基于本地文件系统 mirror 且 fail-closed。运维人员需将精确锁定的 `cyrilgdn/postgresql 1.27.0` 归档安装至 `/opt/wotb-tx/tofu-provider-mirror`；`deploy/tx/business-postgres.tofurc` 仅为该 provider 配置这份文件系统 mirror 并显式排除 direct 安装。mirror 或 CLI 配置缺失会在创建任何 plan 前阻断部署。

## 验证

```text
bash infra/tofu/postgres-business/test-validate-plan.sh     # plan 策略 fixtures（无需数据库）
bash scripts/ci/test-postgres-business-tofu-contract.sh     # workflow / root 契约测试
bash deploy/test-business-postgres-runtime.sh               # 一次性 PG 18 + 真实 provider 冒烟验证
```

运行时冒烟测试会将 provider 镜像到临时目录，对一次性 `postgres:18-alpine` 容器执行 apply，验证应用 role 非 superuser 且可在其自有数据库中建表，并要求第二次 plan 完全无变更。
