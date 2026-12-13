# Komodo 服务器生命周期运行手册

本手册规定 WotBTools 接入新的 Komodo 受管服务器、在服务器之间迁移 workload 以及下线旧服务器的标准运维流程。

它与 [`komodo-periphery.md`](komodo-periphery.md) 及 [`komodo-resource-sync.md`](komodo-resource-sync.md) 互为补充：前两份文档定义宿主如何接入控制平面以及声明式 Komodo 资源的归属边界，本文定义**如何在迁移与扩缩容中安全使用这套控制平面**。

## 核心原则

Komodo 是部署与控制平面，**不是**持久化数据迁移引擎。

将某个 Stack 或 Deployment 从一台 Server 改指到另一台 Server，只意味着该 workload 的**运行宿主机**发生了变化，并不代表数据库、Docker 命名卷、bind mount、上传目录、回放归档、Redis 持久化文件或其他宿主本地状态随之迁移。

因此，每一次迁移都必须显式拆分为四个阶段：

1. workload 部署；
2. 持久化数据迁移；
3. 流量切换（cutover）；
4. 源宿主下线。

## 当前 WotBTools 控制平面前提

- Komodo 资源声明在 `infra/komodo/resources/` 下维护，经 Git 审查后在 Komodo UI 人工 Apply。
- 现有 4 台 Server 为 `yecao`、`tx1`、`tx2` 与 `ali-sh-asset-01`，资源声明按精确名称收编而非重建。`ali-sh-asset-01` 位于 WireGuard 私网之外，仅通过 `https://komodo.wotbtools.com:443` 出站连接 Core；其余三台通过私网 `10.20.0.2:9120` 出站连接。
- Periphery 代理生命周期在 Komodo 外部由 `deploy/periphery/**` 结合 GitHub Actions/systemd 管理（`ali-sh-asset-01` 为手工维护）。Komodo 绝不管理自身的 Core 或 Periphery 生命周期。
- Resource Sync 保持非破坏性：所有变更均先人工审查差异再手工 Apply。服务器迁移不得把 Resource Sync 改为自动删除或自动部署机制。

上述前提变更时，须同步更新本文与对应权威运维文档。

新增 Ubuntu 24.04 amd64 无状态 app worker 时，先按[空机纳管手册](app-worker-bootstrap.md)运行 `ops/add-node`，验证主机、WG 对端、Core RPC 与 Loki。正式 Server 元数据的收编仍走 Resource Sync 的精确名称差异审查和手工 Apply。

## 1. 迁移前盘点（Inventory）

在迁移或删除任何宿主之前，完整记录所有依赖该宿主的资源：

- Komodo Stacks / Deployments；
- 未在 Komodo 中纳管的 Docker 容器；
- 暴露端口与反向代理路由；
- Docker 命名卷（named volumes）；
- bind mount 与宿主文件系统路径；
- 数据库与持久化 Redis；
- 应用上传目录、回放文件或具有权威性的本地缓存；
- 环境变量与凭据依赖；
- 镜像仓库访问能力；
- WireGuard 与跨宿主依赖；
- DNS、Caddy、负载均衡器或公网 ingress 归属。

任何归属不明的项都**不得**假定为无状态；必须标记为 `uncertain`，在切流前查清归属。

## 2. 对每个 workload 分类

所有 workload 必须归类为 `stateless`、`stateful` 或 `uncertain`。

### 无状态（Stateless）示例

典型示例如下：

- 前端容器；
- 数据库与存储位于外部的后端 API；
- 无宿主本地权威状态的 worker；
- 配置可完全从 Git 重建的网关或反向代理。

无状态 workload 通常可在目标 Server 上依据镜像与配置重新拉起，通过健康检查后再接入流量。

### 有状态（Stateful）示例

除非能明确证明无状态，否则一律按有状态处理：

- PostgreSQL / MySQL / MongoDB；
- 启用 RDB/AOF 持久化的 Redis；
- Keycloak 数据库状态；
- Docker 命名卷；
- bind mount 挂载的应用数据目录；
- 上传文件与回放文件；
- 仅在该宿主保存唯一副本的业务数据路径。

有状态 workload 必须按服务特性选用备份/恢复、快照、`rsync`、主从复制或专门迁移流程；Komodo 仅负责迁移后容器自身的生命周期。

## 3. 接入新服务器

1. 准备宿主并打通预期网络与 WireGuard 连通性（新增无状态 app worker 参见 `app-worker-bootstrap.md`）。
2. 按仓库支持的宿主引导流程安装 Docker。
3. 按 [`komodo-periphery.md`](komodo-periphery.md) 规范安装并配置 Periphery。
4. 按 [`komodo-resource-sync.md`](komodo-resource-sync.md) 在 `infra/komodo/resources/servers.toml` 中新增/收编该 Server。
5. 运行仓库的 Komodo 资源静态校验（`python3 scripts/ci/test-komodo-resources.py`）。
6. 在 Komodo UI 审查 Resource Sync 差异。任何非预期的元数据、地址、标签、凭据或破坏性变更均为 STOP 条件。
7. 确认无误后人工点击 Apply。
8. 验证该 Server 在线且能正常访问所需镜像仓库与内部依赖。
9. **先不要**迁移生产流量。

## 4. 迁移无状态 workload

推荐执行顺序：

1. 保持源实例继续运行；
2. 通过已评审的 Komodo 配置或对应服务部署 workflow 在目标 Server 上配置或拉起 Stack/Deployment；
3. 部署目标实例；
4. 验证容器健康状态与启动日志；
5. 验证环境变量/凭据与上游/下游依赖可达性；
6. 直接针对目标实例执行应用冒烟测试；
7. 将入口流量加权接入或切换至目标实例；
8. 持续观察错误率、延迟与日志；
9. 确认稳定后再停止源实例。

条件允许时，优先采用影子部署或双活重叠期验证新实例，再完成切流与停旧，避免先停后建。

## 5. 迁移有状态 workload

触碰生产流量前必须书面明确以下要素：

- 权威数据所在路径；
- 备份/恢复或数据复制方案；
- 预期停机窗口（如有）；
- 数据一致性与完整性校验方法；
- 应用侧连接端点变更；
- 回滚基线与回滚窗口。

通用执行顺序：

1. 创建并校验一份最新备份或验证复制链路正常；
2. 在目标宿主准备好对应存储卷或目录；
3. 使用面向该数据服务的专用方式迁移数据；
4. 拉起目标服务（如由 Komodo 管理则通过受控方式启动）；
5. 校验数据完整性（例如行数、序列值、应用读写探针或该存储对应的健康检查）；
6. 切换依赖方应用的连接配置；
7. 对用户可见核心行为做端到端冒烟验证；
8. 在整个回滚窗口内保持源端数据原封不动。

容器成功启动**绝不**构成有状态迁移验收通过的充分条件。

## 6. 切流门禁（Cutover gate）

在以下所有适用项全部通过前，禁止切换生产流量：

- 目标容器状态健康；
- 启动与运行日志中无未解释错误；
- 必需环境变量与凭据完整到位；
- 网络与跨宿主依赖可达；
- 持久化数据已通过完整性校验；
- 目标直连冒烟测试通过；
- DNS / Caddy / 负载均衡器变更完全明确且可逆；
- 回滚路径仍然可用。

切流后需保留一段观察期，再着手源宿主下线。

## 7. 下线旧服务器

删除 Komodo Server 资源是基础设施管理的**最后一步**，而非第一步。

规定顺序：

1. 重新对源宿主做一次完整盘点；
2. 确认每个 workload 均已完成迁移、有意退役或已有明确文档登记；
3. 确认没有任何必需的数据卷、bind mount、文件或数据库仅存于源宿主；
4. 停止残留服务，但暂不立即销毁其持久化数据；
5. 观察替代路径运行情况，确认无回归；
6. 从 Git 管理的 Komodo 资源声明中移除该 Server；
7. 在 Komodo UI 审查 Resource Sync 差异，确认仅包含预期的 Server 下线变更；
8. 人工点击 Apply；
9. 最后才销毁或退订对应的 VPS 或物理主机。

绝不要为了简化宿主下线而把 Resource Sync 的 `delete` 改为 `true`。

## 回滚原则

每份迁移方案必须在切流前写明回滚触发条件与动作。常见回滚步骤包括：

- 将公网入口切回源实例；
- 恢复应用此前的连接目标；
- 若目标 workload 继续运行可能破坏共享状态，先停止目标实例；
- 完整保留源端与目标端日志及数据以供复盘定位。

有状态迁移的回滚语义因服务而异，必须妥善评估切流后的新增写入；除非数据归属明确允许，否则切勿宣称仅靠回切 DNS 即可安全回滚。

## 何时超出本手册适用范围

若业务演进出现以下需求，应升级为独立架构决策：

- 节点故障后的自动 workload 重调度；
- 由调度器长期维护的多节点副本编排；
- 跨宿主服务发现或集群一致性协议；
- 无需人工介入的自动故障转移。

这些属于集群编排与高可用（如 Swarm 或其他调度平台）范畴，超出常规 Komodo Server 迁移手册的边界。
