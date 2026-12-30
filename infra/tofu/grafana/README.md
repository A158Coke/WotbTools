# Grafana OpenTofu root

本 OpenTofu root 管理 Grafana organization 1 下的 7 个 dashboard API 资源，包括 5 个产品可观测性面板、WotbTools Engineering Overview 和 AI 调查报告。权威 JSON 位于 `deploy/observability/grafana/dashboards`；Prometheus 与 Loki datasource 保持只读文件 provisioning；默认首页由 `deploy/docker-compose.prod.yml` 的 `GF_DASHBOARDS_DEFAULT_HOME_DASHBOARD_PATH` 环境变量指定为 `wotbtools-active-users`。

受管 dashboard 的删除与替换属于允许的期望状态变更，不设白名单；任何 datasource 删除或替换仍然禁止。PR 校验不接触生产凭据与生产 state；生产 observability workflow 基于 Yecao 持久化本地 state `/opt/wotb/grafana-tofu-state/terraform.tfstate` 应用精确保存的 plan，并要求第二次 plan 完全无变更（no-op）。

归属边界与恢复流程见[Grafana OpenTofu 边界](../../../docs/architecture/grafana-opentofu.md)，指标与日志语义见[可观测性运维文档](../../../docs/operations/observability.md)。严禁为重建面板而删除本地 state 或 Grafana 数据卷。
