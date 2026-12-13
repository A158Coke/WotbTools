# TX Keycloak PostgreSQL OpenTofu root

本 OpenTofu root 仅管理 Keycloak PostgreSQL 的应用 role、专用 database 以及 database-level grant。Docker Compose 负责 `keycloak-postgres` 运行时容器，必须在 TX 上发布本地管理端口 `127.0.0.1:15432:5432` 及 WireGuard 私网服务端点 `10.20.0.1:15432:5432`。生产 Keycloak 已切至 TX1 WireGuard 端点 `10.20.0.1:15432`（Docker-local `keycloak-postgres:5432` 仅保留为回滚 placement）；本 root 的 OpenTofu provider 继续硬固定在 TX loopback `127.0.0.1:15432`。

## 执行边界

OpenTofu 的 plan 与 apply 仅在 TX 宿主执行，从不在 GitHub-hosted runner 上运行。workflow 在 GitHub 侧无 backend 校验格式与配置，通过 SSH 将本 root 暂存到 TX 的不可变 SHA 目录，再经 SSH 在 TX 本地调用 `tofu`。provider 硬性限制在 `127.0.0.1:15432`，不能使用公网地址或 WireGuard 网络。本 root 不包含任何 `remote-exec`、SSH 隧道或 provisioner。

TX 宿主在独立于每次 SHA 暂存目录的持久路径保存本地 state：

```text
/opt/wotb-tx/postgres-keycloak-tofu-state/terraform.tfstate
```

## GitHub Actions 凭据注入

`main` 分支触发与手动触发的 `.github/workflows/keycloak-postgres.yml` 会通过 SSH 会话在 TX 上注入以下环境变量，不需要运维手工维护 TX env 文件：

```text
TF_VAR_postgresql_admin_username=kc_admin
TF_VAR_postgresql_admin_password=...
TF_VAR_keycloak_role_password=...
TF_VAR_keycloak_role_password_version=1
```

PostgreSQL 管理员密码仅用于 provider 配置。应用 role 密码使用 provider 的 `password_wo` 字段，不持久化到 OpenTofu state。密码轮换时更新密码并递增作为非敏感 GitHub Actions variable 管理的 `TF_VAR_keycloak_role_password_version`（`TX_KC_DB_PASSWORD_VERSION`）。

严禁将管理员密码或应用角色密码写入 `terraform.tfvars`、GitHub workflow inputs、GitHub Actions environment、OpenTofu state 或 plan 产物。远程 workflow 退出时会自动清理本地二进制 plan 文件。

## 安全约束

受管的 role、database 与 grant 在声明期间均受 `prevent_destroy` 保护；`validate-plan.sh` 会在 apply 前拒绝针对这三个地址的任何 delete 或 replacement 动作。因此从本 root 移除 address 不是受支持的退役方式，数据库退役必须执行单独审批并审计的迁移流程。

本 root 假定 Compose 运行时已处于健康状态并绑定了 loopback 端口。缺少注入变量、本地端口不可用、持久化 state（及 `bootstrap-complete` marker）缺失或 plan 不安全均会 fail-closed；workflow 不会回退为 runner 侧直连数据库。本地 state 的 bootstrap 与备份说明见 `docs/operations/opentofu-local-state.md`。

`/opt/wotb-tx/keycloak.tofu-provisioned`（root-only）marker 并非由本 root 写入，而是在 `.github/workflows/keycloak.yml` 调用 `deploy/tx/keycloak-tofu.sh` 成功 apply `infra/tofu/keycloak` 后写入。Keycloak 运行时部署若缺少该精确 marker 会拒绝启动；Frontend 与 Caddy owner 不依赖 Keycloak realm provisioning。若运维人员有意重置 Keycloak PostgreSQL 数据卷，必须在该单独审批的 bootstrap 流程中同步移除此 marker。
