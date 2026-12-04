# Komodo Resource Sync

声明式 Komodo 控制平面层：Komodo 资源定义保存在本仓库 `infra/komodo/resources/` 下，由 Komodo 计算相对在线控制平面的差异，再由维护者人工审查并应用。

ResourceSync Apply 仅更新 Komodo 资源定义本身。除非资源声明显式开启部署调度，否则不会触发 workload 部署；本仓库内已评审的两个受控 Stack 均保持 `deploy = false`。

## 职责归属模型

```text
Git 仓库（infra/komodo/resources/**.toml，经 PR + CI 审查）
      │
      ▼
Komodo ResourceSync "wotbtools-main"  （managed = false, delete = false, webhook_enabled = false）
      │
      ▼
计算差异（pending changes，开启 pending_alert）
      │
      ▼
人工审查（逐条核对每项差异）
      │
      ▼
人工应用（维护者在 Komodo UI 点击 Apply）
      │
      ▼
Komodo 资源（1 个 ResourceSync + 4 个 Servers + 2 个受控 Stacks）
```

| 关注点 | 负责方 |
| --- | --- |
| 声明式 Komodo 资源 | `infra/komodo/resources/**`（非生产 `deployment` PR 门禁 + 人工 ResourceSync Apply） |
| Komodo Core + MongoDB 生命周期 | GitHub Actions（`.github/workflows/komodo-controller.yml`）+ `deploy/komodo/**` |
| Komodo DNS | `infra/tofu/komodo/**`（OpenTofu） |
| Periphery 代理（systemd） | Yecao / TX1 / TX2 由 `deploy/periphery/**` 自动化管理；`ali-sh-asset-01` 由宿主手工维护 |
| 公网入口 | 各业务独立 owner（`deploy/tx/**` 或 `deploy/assets/**`） |
| 应用计算出的差异 | **维护者人工**在 Komodo UI 执行 |

两条核心不变量由自动化契约测试而非口头约定强制执行：

1. **修改 `infra/komodo/resources/**` 不会重启或修改 Komodo Core/Mongo/DNS，且 ResourceSync Apply 始终保持人工执行。** controller 生产 workflow 仅监听 `deploy/komodo/**` 与 `infra/tofu/komodo/**`；资源目录仅触发非生产 `deployment` PR 门禁（唯一窄范围生产输入例外见下文）。
2. **Komodo 绝不通过 ResourceSync 管理自身 controller 运行时或 Periphery 服务。** 仅允许声明 `resource_sync`、`server` 与严格评审过的 `stack` 资源；严禁出现 Periphery 入站地址、密钥、onboarding 凭据或 `:8120` 端口。

### 生产输入例外：`infra/komodo/resources/asset-origin.toml`

`infra/komodo/resources/**` 仍归本层管理，由非生产 `deployment` PR 门禁校验并由人工执行 ResourceSync Apply，绝不触发 Komodo Core/Mongo/DNS reconcile。

其中仅有一个文件同时作为生产源码传输门禁的输入：`infra/komodo/resources/asset-origin.toml` 被列为 `.github/workflows/asset-origin.yml` 的路径触发输入。该 workflow 仅更新资产源专用的 `asset-origin` 传输分支对：

- 派生的 GitHub `asset-origin` 指针分支；
- 匹配的 Gitee `asset-origin` 传输分支。

当前 Gitee 同步链路已按职责拆分：

- 独立的 `.github/workflows/gitee-mirror.yml`（并发组 `production-gitee-main-sync`）仅将精确 GitHub `main` SHA 推送至 Gitee `main`，不触碰也不清理其他分支（原全分支 `--tags --prune` 镜像动作已退役）。
- `.github/workflows/asset-origin.yml`（并发组 `production-gitee-mirror`）独立维护 GitHub 与 Gitee 两侧的 `asset-origin` 分支对，绝不触碰共享 `main`，不执行 ResourceSync Apply，不修改 Komodo 资源，也不部署 Stack。

`wotbtools-asset-origin` Stack 仅跟踪 Gitee `asset-origin` 分支，因此应用主线 `main` 镜像前进不会改变该 Stack 消费的源码提交。`deploy = false`、`webhook_enabled = false` 与 `auto_update = false` 保持强制生效，ResourceSync Apply 保持人工执行。`infra/komodo/resources/**` 下无其他文件接入任何生产 workflow。

## 已声明资源清单

`infra/komodo/resources/` 当前声明 1 个 ResourceSync、4 个 Servers 与 2 个受控 Stacks：

### 1. ResourceSync（`infra/komodo/resources/resource-sync.toml`）

声明非破坏性同步配置 `wotbtools-main`：

```toml
[[resource_sync]]
name = "wotbtools-main"
description = "Declarative Komodo resources for WotBTools, reviewed in Git and applied by hand"
tags = []
template = false

[resource_sync.config]
git_provider = "github.com"
git_https = true
repo = "A158Coke/WotBTools"
branch = "main"
resource_path = ["infra/komodo/resources"]
managed = false
delete = false
webhook_enabled = false
include_resources = true
include_variables = false
include_user_groups = false
pending_alert = true
```

| 配置项 | 值 | 设计原因 |
| --- | --- | --- |
| `managed` | `false` | Core 绝不反向写回本仓库；Git 始终是唯一声明源 |
| `delete` | `false` | 同步绝不会仅因 Git 中缺项而删除在线资源 |
| `webhook_enabled` | `false` | 禁用 push 触发的自动执行/apply；差异仍可通过周期轮询或手动 Refresh 发现 |
| `include_resources` | `true` | 覆盖 Servers 与受控 Stacks |
| `include_variables` / `include_user_groups` | `false` | 不接管变量或用户组 |
| `pending_alert` | `true` | 存在待处理差异时显式告警，避免静默漂移 |
| `git_account` / `webhook_secret` | **禁止** | 仓库公开，配置中严禁出现凭据字段 |

### 2. Servers（`infra/komodo/resources/servers.toml`）

按精确名称收编 4 台现有生产宿主：

- `yecao`
- `tx1`
- `tx2`
- `ali-sh-asset-01`

每台 Server 均显式声明 Komodo v2.3.3 `ServerConfig` 的全部字段，并在所有宿主上保持一致的出站不变量：

- `address = ""`：Periphery 主动出站连向 Core，Core 从不反向拨号 Periphery。
- `enabled = true`：Server 处于启用状态。
- `passkey = ""`：不使用旧版入站 passkey 认证。
- 任何字段都不出现 `:8120` 入站端点。
- 阈值、告警、`auto_prune`、`auto_rotate_keys`、`stats_monitoring`、`ignore_mounts`、`links` 与 `maintenance_windows` 均显式锁定为已评审默认值。

之所以逐字段显式声明，是因为 Komodo 在计算 diff 前会用 schema 默认值补全局部 `[server.config]`，省略字段并不等于「保持线上现值不变」。

`ali-sh-asset-01` 的 Periphery 代理目前采用**手工** bootstrap 与手工生命周期管理，已在线且健康。在 `servers.toml` 中声明该节点仅用于让 ResourceSync 按名称收编既有 Komodo 资源，并不会把阿里云节点纳入 GitHub Actions 自动化 Periphery 链；其宿主运维边界见 `deploy/assets/README.md`。

### 3. 受控 Stacks（`frontend-shadow.toml` 与 `asset-origin.toml`）

受控 Stack 集合同样 fail-closed：

- `wotbtools-frontend-shadow`（`infra/komodo/resources/frontend-shadow.toml`）：目标 Server `tx2`，Compose 文件 `deploy/tx/frontend-shadow.compose.yml`，源码来自 Gitee `main`；仅用于声明式元数据与运行时可见性，实际镜像 rollout 由 `.github/workflows/frontend-replica.yml` 执行。
- `wotbtools-asset-origin`（`infra/komodo/resources/asset-origin.toml`）：目标 Server `ali-sh-asset-01`，Compose 文件 `deploy/assets/compose.yaml`，追踪配置 `Caddyfile` 与 `extra_args = ["--force-recreate"]`，仅追踪资产源专用的 Gitee `branch = "asset-origin"`（绝不追踪共享 `main`）。

两个 Stack 均强制保持 `deploy = false`、`webhook_enabled = false`、`auto_update = false` 与 `poll_for_updates = false`。因此 ResourceSync 收编/更新与显式 workload Deploy 彻底解耦。

### Git 托管的元数据字段：`tags`、`template`、`description`

对每一类资源，Komodo v2.3.3 在比较 config 的同时也会比较 `description`、`template` 与 `tags`。`ResourceToml::tags` 默认值为 `[]`，省略 `tags` 等同于断言空集合而非保留线上已有标签。

因此：

- 每个资源都显式声明 `tags = []` 与 `template = false`。
- Git 拥有全部四台 Server 的标签集合（当前已评审均为空集）。
- 首次收编时若出现非预期 tag diff，属于 **STOP 条件**，不得视作噪声直接 Apply。
- Periphery 公私钥、Core 信任公钥与 onboarding 凭据不属于 Server 期望状态字段，不得进入资源树。

## 待处理差异的产生机制

- webhook 触发执行/apply 处于关闭状态（`webhook_enabled = false`）。
- Core 会周期性重新计算 pending sync 状态，因此合入 Git 后无需人工点击也可能出现待处理差异。
- 手动点击 Refresh 可立即触发重新计算。
- 无论何种情况，Apply 始终由维护者人工执行。

## 静态契约校验

`scripts/ci/test-komodo-resources.py`（使用 Python 标准库 `tomllib`，由 `deployment` PR 门禁运行）在以下任一情况 fail-closed：

- TOML 语法无法解析或资源缺少 `name`；
- 存在重复资源名；
- 出现 `server`、`resource_sync`、`stack` 之外的资源类型；
- 声明中出现未评审字段；
- 缺少 `description`、`tags` 或 `template`；
- ResourceSync 偏离已评审的非破坏性配置；
- 任意位置出现凭据形态的字段键；
- Server 集合偏离精确的四宿主列表（`yecao`、`tx1`、`tx2`、`ali-sh-asset-01`），或包含入站 `address`/`passkey`/`:8120`，或缺少任一 v2.3.3 config 字段；
- Stack 集合偏离 `wotbtools-frontend-shadow` 与 `wotbtools-asset-origin`，或任一 Stack 出现未评审配置、自动更新、webhook 部署或错误目标 Server；
- `wotbtools-asset-origin` 丢失对 `Caddyfile` 的 `config_files` 跟踪、`--force-recreate` 参数或切离 `branch = "asset-origin"` 分支。

校验脚本直接解析 TOML 结构，不依赖文本说明。

## Bootstrap 与收编审查流程

`wotbtools-main` 首次在 UI 中手工 bootstrap。后续新资源可先手工创建（例如 Periphery onboarding 自动注册的 Server 或 UI 中建立的空 Stack），再通过本 ResourceSync **按精确名称收编**。

执行 Apply 前必须按顺序核对：

1. Refresh 并计算 pending changes。
2. 逐条审阅每一项差异。
3. 确认当前受控资源范围严格等于以下 7 项：

   ```text
   ResourceSync  wotbtools-main
   Server        yecao
   Server        tx1
   Server        tx2
   Server        ali-sh-asset-01
   Stack         wotbtools-frontend-shadow
   Stack         wotbtools-asset-origin
   ```

4. 拒绝任何未预期的 Deployment / Build / Repo / Procedure / Action / Builder / Swarm / Alerter / Variable / UserGroup 创建或删除。
5. 确认无 Server 被加入入站 `address` 或 `passkey`，且 Periphery 身份/密钥字段无变更。
6. 任何非预期 tag 差异均为 STOP 条件。
7. 对新收编的 Stack，在 Apply 前核实 `deploy = false` 及目标 Server 与源码分支完全一致。
8. 完全确认差异后再人工点击 Apply。
9. Apply 后再次 Refresh，确认待处理差异归零。

针对阿里云资产源，Apply 仅收编/更新 `ali-sh-asset-01` 与 `wotbtools-asset-origin` 元数据。该宿主的 Periphery 代理仍为手工维护，资产上传、DNS、防火墙、显式 Stack Deploy、灰度验证与客户端切源均为独立操作，见 `deploy/assets/README.md`。

## 可逆漂移验证

可通过无害元数据改动端到端验证同步闭环：

1. 在 Git 中修改某台 Server 或 Stack 的 `description`；
2. 合并至 `main`；
3. 在 Komodo UI 确认仅产生一条精确 Update、无其他无关变更；
4. 人工点击 Apply；
5. Refresh 确认待处理差异归零；
6. 在 Git 中回退该修改并反向重复一次人工 Apply。

## 日常运维

- `infra/komodo/resources/**` 合并至 `main` 后，经周期轮询或手动 Refresh 展示待处理差异，不会自动生效。
- 人工审查 → 手工 Apply → Refresh 确认零待处理差异。
- 回滚方式为 Git revert 后再手工 Apply。
- 合并前由 `python3 scripts/ci/test-komodo-resources.py` 拦截语法与契约错误。

## 职责边界

通用业务 workload 迁移（Business API、Keycloak、AI Service）、自动或 webhook 触发的 Apply、`managed = true`、`delete = true`、镜像/Git 凭据托管、密钥迁移、Periphery 密钥生命周期、Komodo Core/Mongo 生命周期，以及无关的 DNS/Caddy 归属均不属于本层范围。当前声明的两个受控 Stack（TX2 Frontend 副本与阿里云上海静态资产源）均不会随 ResourceSync Apply 自动部署。
