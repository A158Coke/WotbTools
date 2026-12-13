# OpenTofu owner-host 本地 state

每个活跃 OpenTofu root 的持久化 state 均保存在其对应 owner 宿主本地。按 SHA 隔离的暂存目录仅存放可丢弃的源码副本，绝不保存权威 state。原 COS state backend 已退役；本仓库不再读取、复制、迁移或将其用作恢复来源。

| Owner 宿主 | OpenTofu root | 持久化本地 state | `bootstrap-complete` marker |
|---|---|---|---|
| TX | `infra/tofu/postgres-business` | `/opt/wotb-tx/postgres-business-tofu-state/terraform.tfstate` | 不使用 |
| TX | `infra/tofu/postgres-keycloak` | `/opt/wotb-tx/postgres-keycloak-tofu-state/terraform.tfstate` | 需要 |
| TX | `infra/tofu/keycloak` | `/opt/wotb-tx/keycloak-tofu-state/terraform.tfstate` | 需要 |
| Yecao | `infra/tofu/grafana` | `/opt/wotb/grafana-tofu-state/terraform.tfstate` | 需要 |
| Yecao | `infra/tofu/komodo` | `/opt/komodo/tofu-state/terraform.tfstate` | 需要 |

## Owner 宿主工具前提

各 owner workflow 与每日定时 state 备份依赖以下宿主工具：`tofu`、`flock`、`curl`、`jq`（`postgres-business` plan 安全校验另需 `python3`）。其中 `jq` 是 Grafana plan 守卫（`.github/workflows/observability.yml`、`infra/tofu/grafana/validate-plan.sh`）、Keycloak PostgreSQL workflow（`.github/workflows/keycloak-postgres.yml`）与 TX Keycloak 运行器（`deploy/tx/keycloak-tofu.sh`）的硬依赖，缺失时会在生成 plan 前 fail-closed。

`deploy/tofu-local-state-backup.sh`（由 `.github/workflows/database-backup.yml` 调用）要求上述全部 5 个本地 state 文件以及 4 个带 marker 的 root 的 `bootstrap-complete` 均存在且安全：

- `tx` 目标（持有 `/opt/wotb-tx/.deploy.lock`）：备份 `postgres-business`、`postgres-keycloak`、`keycloak` 三个 state 文件及后两者的 `bootstrap-complete` marker；
- `yecao` 目标（持有 `/opt/wotb/.deploy.lock`）：备份 `grafana` state 文件及 `bootstrap-complete` marker；
- `komodo` 目标（持有 `/opt/komodo/.deploy.lock`）：备份 `komodo` state 文件及 `bootstrap-complete` marker，避免与 controller reconcile 并发重叠。

任一目标缺少必需 state 或 marker 都会令对应备份任务与 owner workflow 一起失败。

## Bootstrap 与采纳契约

各 owner workflow 在执行 `tofu init`、生成 plan 或修改生产前，均会先校验目标 state 为非空、非符号链接的正规文件，且其父目录为非符号链接的真实目录。若 state 缺失，workflow 会直接报错中止，绝不初始化空生产 state 或向生产 apply 空 state plan。

4 个带 marker 的 root（`postgres-keycloak`、`keycloak`、`grafana`、`komodo`）同时要求在同一持久化目录中存在非符号链接的 `bootstrap-complete` 文件，且内容精确为 `local-tofu-state-bootstrap-v1`：

- **`postgres-keycloak`、`keycloak`、`grafana`**：在重建或首次采纳已有线上资源时，仅在全部现有资源均已导入且认证后的 plan 报告零 add / change / destroy 之后，才手工写入该 marker；未完成全量导入时即使已生成非空 state 文件仍会被门禁拦截。
- **`komodo`**：首次 bootstrap 时由 `deploy/komodo/reconcile.sh` 在创建 DNSPod 记录并通过第二次干净 plan 后自动写入 `bootstrap-complete`；若出现仅有 state 无 marker 或仅有 marker 无 state 的损坏态，则直接 fail-closed，绝不重新初始化。
- **`postgres-business`**：不使用也不要求 `bootstrap-complete` marker，仅要求目录与非空 `terraform.tfstate`（均非符号链接）预先存在。

手工重建或采纳完成最终零变更 plan 后，在 owner 宿主按以下方式写入 marker：

```sh
printf '%s\n' local-tofu-state-bootstrap-v1 > "$state_dir/bootstrap-complete"
chmod 600 "$state_dir/bootstrap-complete"
```

未完成全部资源导入与零变更 plan 验证前，严禁提前创建 `bootstrap-complete`。

重建或采纳各 root 时的对象边界：

- `postgres-keycloak`：采纳 `postgresql_role.keycloak`（`keycloak`）、`postgresql_database.keycloak`（`keycloak`）与 `postgresql_grant.keycloak_database_access`（database `keycloak`、role `keycloak`）；导入前须对照已安装 provider 核实导入语法。
- `keycloak`：采纳 `wotbtools` realm 及其声明的 clients、IdPs、realm roles、默认角色分配、protocol mappers 与 service-account 角色分配；各类 provider ID 必须从在线 Keycloak API 核对，不能仅凭仓库名称推断。
- `grafana`：按 `docs/architecture/grafana-opentofu.md` 中的资源地址与 UID 采纳受管 dashboards。
- `postgres-business`：保持使用既有持久化本地 state；若需重建，须另行按批准流程从宿主备份归档恢复，不得以空 state 替代。

手工重建/采纳必须在对应 owner 的 `.deploy.lock` 下逐个 root 执行：确认目标目录干净后，使用固定本地 backend 导入已有对象，要求最终 plan 零 add / change / destroy，再写入 marker 恢复自动化 workflow。本仓库不提供通用自动 bootstrap 脚本或 COS state 兼容路径；若任意资源 ID 无法从 owner 宿主实际 API 核实，应立即停止并先补齐清单。

## 备份与恢复边界

`.github/workflows/database-backup.yml` 每日在各 owner 宿主上运行 `deploy/tofu-local-state-backup.sh`：

- TX：`deploy/tofu-local-state-backup.sh tx` → `/opt/wotb-tx/backups/opentofu-state/tx-opentofu-state-<utc>.tar.gz`；
- Yecao（Grafana）：`deploy/tofu-local-state-backup.sh yecao` → `/opt/wotb/backups/opentofu-state/yecao-opentofu-state-<utc>.tar.gz`；
- Yecao（Komodo）：`deploy/tofu-local-state-backup.sh komodo` → `/opt/komodo/backups/opentofu-state/komodo-opentofu-state-<utc>.tar.gz`。

备份脚本共享对应 owner 的 `.deploy.lock`（并叠加备份目录 `.backup.lock`），拒绝缺失、空文件、非正规文件或符号链接的 state/目录，校验必需的 `bootstrap-complete` marker 并与 state 一并归档，以受限权限（目录 `0700`、文件 `0600`）落盘，校验 `tar -tzf` 与 `.sha256` sidecar，绝不打印 state 内容或将原始 state 上传为 GitHub artifact。

state 目录与文件必须在暂存目录清理过程中保持完整且仅限 owner 访问。若发生本地 state 丢失，必须经单独审查后从 owner 宿主本地备份归档恢复，绝不能用空 backend 顶替。

原 COS state backend 退役不影响腾讯云 COS 在业务对象或静态资产方面的独立使用。
