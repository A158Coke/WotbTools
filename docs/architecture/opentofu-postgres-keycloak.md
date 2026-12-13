# TX Keycloak PostgreSQL OpenTofu 边界

`infra/tofu/postgres-keycloak` 是 TX Keycloak PostgreSQL 应用 role、database 与 database-level grant 的独立 OpenTofu root。它独立于 Grafana 与 Business PostgreSQL 的 OpenTofu root，并在 TX 宿主本地保存持久化 state：

```text
/opt/wotb-tx/postgres-keycloak-tofu-state/terraform.tfstate
```

Docker Compose 负责创建并运行 `keycloak-postgres`，在 TX loopback 暴露本地管理端口 `127.0.0.1:15432:5432`，同时在 WireGuard 私网暴露服务端点 `10.20.0.1:15432:5432`。生产 Keycloak 已切至 TX1 WireGuard 端点 `10.20.0.1:15432`（Docker-local `keycloak-postgres:5432` 仅保留为允许的回滚 placement）。OpenTofu PostgreSQL provider 硬性固定在 `127.0.0.1:15432`，不能访问公网数据库地址，也不能经 WireGuard 访问 Yecao 服务。

GitHub workflow 刻意按执行边界拆分为两条路径：

1. Pull request 在 GitHub-hosted runner 上运行 `tofu fmt`、`tofu init -backend=false` 与 `tofu validate`。PR 绝不触达 TX：不包含 SSH 步骤，也不接触生产本地 state、数据库 plan 或数据库连接。
2. 合并到 `main` 的变更通过 SSH 暂存到 TX 的不可变 SHA 目录。
3. `.github/workflows/keycloak-postgres.yml` 在单个持有宿主锁的 SSH 会话中校验本地 state 与 `bootstrap-complete` marker、核对卷身份并更新 `keycloak-postgres` 运行时，随后将所需 `TF_VAR_*` 环境变量注入 TX，基于持久化本地 state 对 `127.0.0.1:15432` 生成 saved plan、拒绝破坏性变更、apply 该精确 plan，并要求第二次 plan 完全 no-op。

该独立 workflow 使用共享的 GitHub Actions `production-maintenance` concurrency group 与 TX 宿主 `flock`（`/opt/wotb-tx/.deploy.lock`）串行化对 owner-host state 的更新；运维人员手工执行相关命令时必须遵守同一把宿主锁。

GitHub Actions Secrets/Variables 是 provider 管理员密码、Keycloak role 密码以及非敏感的 role 密码轮换版本号的唯一 TX 配置入口。这些值绝不写入 TX env 文件、`tfvars` 文件或仓库产物。provider 使用 `password_wo` 字段，确保 Keycloak role 密码不落盘到本地 state；管理员密码仅用于 provider 配置，同样不作为受管资源属性存储。

受管的 role、database 与 grant 均配置了 `prevent_destroy`，且 TX 侧 apply 前置守卫（`validate-plan.sh`）会拒绝任何 delete 或 replacement 动作。退役或重置必须是单独审批、显式执行的审计操作，绝不会作为常规基础设施部署的自动结果发生。
