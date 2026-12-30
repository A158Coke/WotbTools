# Grafana OpenTofu 边界

`infra/tofu/grafana` 管理 Grafana organization 1 下的全部受管 dashboard API 资源。权威 dashboard JSON 位于 `deploy/observability/grafana/dashboards`；Docker Compose 负责 Grafana 运行时与数据卷，Prometheus 与 Loki datasource 仅由只读文件 provisioning 管理。禁止恢复 dashboard 文件 provisioning，也禁止手工编辑生成的 API state。

## 当前受管清单

本 root 声明 7 个受管 dashboard 资源：

- `wotbtools_ai_investigations`（UID：`wotbtools-ai-investigations`）
- `wotbtools_engineering_overview`（UID：`wotbtools-engineering-overview`）
- `wotbtools_active_users`（UID：`wotbtools-active-users`）
- `wotbtools_feature_usage`（UID：`wotbtools-feature-usage`）
- `wotbtools_android_downloads`（UID：`wotbtools-android-downloads`）
- `wotbtools_ai_token_usage`（UID：`wotbtools-ai-token-usage`）
- `wotbtools_backend_error_logs`（UID：`wotbtools-backend-error-logs`）

各资源的 UID 与对应 JSON 文件名词干一致（连字符形式）。默认首页由 `deploy/docker-compose.prod.yml` 中的环境变量 `GF_DASHBOARDS_DEFAULT_HOME_DASHBOARD_PATH` 指定为 `/var/lib/grafana/dashboards/wotbtools-active-users.json`（对应 `wotbtools-active-users`），且 `.github/workflows/observability.yml` 在 apply 后同步就地刷新宿主挂载的 `/opt/wotb/deploy/observability/grafana/dashboards` 目录。原有的 6 个旧 dashboard（`wotbtools-production-overview`、`wotbtools-backend-overview`、`wotbtools-error-explorer`、`wotbtools-ai-review`、`wotbtools-usage`、`wotbtools-keycloak`）保持退役状态。

## 生命周期策略

本 root 允许对受管 dashboard 执行任意 create、update、delete 与 replacement，不设 dashboard 删除白名单或逐面板审批门禁。`infra/tofu/grafana/validate-plan.sh` 会统计并报告 dashboard 变更数量，同时继续严格禁止任何涉及 delete 的 datasource 删除或替换动作。该宽松删除策略仅适用于 Grafana dashboard，不延伸至其他基础设施 OpenTofu root。

持久化本地 state 位于 Yecao 的 `/opt/wotb/grafana-tofu-state/terraform.tfstate`，独立于按 SHA 隔离的暂存目录。state 或 `bootstrap-complete` marker 缺失/不安全均会 fail-closed；既有 Grafana 数据卷与本地 state 持续复用。新增 dashboard 直接通过 `tofu apply` 创建，不把尚不存在的资源当作 import 处理。

## 验证与应用流程

- **PR 验证**：不访问生产凭据或生产 state，在 GitHub-hosted runner 上运行 `tofu fmt`、`tofu init -backend=false`、`tofu validate`、本地 plan 策略 fixture、Grafana 运行时冒烟测试与可观测性数据链测试。
- **生产应用（`.github/workflows/observability.yml`）**：在 Yecao 宿主锁（`/opt/wotb/.deploy.lock`）保护下本地生成 saved plan、执行 `validate-plan.sh` 校验、先调用 `deploy/tofu-local-state-backup.sh yecao` 备份 root-only 本地 state、apply 精确保存的 plan、要求第二次 plan 完全无变更（no-op）；随后校验 Grafana `/api/health`（`.database == "ok"`）、核对原有 6 个受管 UID（另在验收时确认新增的 AI 调查报告 UID 及其实时查询），并断言 6 个退役 UID 均返回 HTTP `404`。严禁提交本地 state 或在日志中打印凭据。

Grafana API 访问仅通过运行时注入的 `GRAFANA_PAT` 凭据（`TF_VAR_grafana_auth`）完成。本 root 不管理告警规则、contact points、teams、Keycloak、Alloy 或 Loki，datasource 保持只读文件 provisioning。公网 UI 地址为 `https://monitor.wotbtools.com`，但生产 OpenTofu provider 直接连接 Yecao 本地 WireGuard 绑定 `http://10.20.0.2:3000`，不依赖公网 DNS 或 Caddy 证书链。

## 故障恢复

若 apply 中途部分失败，应基于真实本地 state 诊断并重新生成 plan，不执行自动 state 回滚。若误删某个 dashboard，从 Git 恢复其声明与 JSON 文件后重新 apply 生成的 plan 即可。事件语义、日志留存策略与可观测性部署验收见 [`operations/observability.md`](../operations/observability.md)。
