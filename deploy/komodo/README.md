# Komodo controller 职责归属

Komodo 是 WotBTools 的控制平面。它刻意**不**管理自身的 Core 生命周期，从而确保即便 Komodo 自身异常，仍可通过独立的 GitHub Actions 平面恢复与重建。

| 关注点 | 负责方 |
| --- | --- |
| Docker 运行时（`mongo`、`core`） | Docker Compose（`deploy/komodo/compose.yml`） |
| 引导、reconcile 与应急恢复 | `.github/workflows/komodo-controller.yml` |
| 公网 DNS `komodo.wotbtools.com` | OpenTofu（`infra/tofu/komodo`） |
| 公网入口 | TX Caddy（独立 owner，见 `docs/operations/komodo-public-ingress.md`） |
| 三宿主 Periphery 代理 | `.github/workflows/komodo-periphery.yml`（`deploy/periphery/**`） |
| 声明式 Komodo 资源（ResourceSync / Servers / 受控 Stacks） | `infra/komodo/resources/**` + 人工 ResourceSync Apply |

## 运行时状态与边界

- Compose project 名为 `komodo`，仅包含 `mongo` 与 `core` 两个服务。controller owner 本身不安装 Periphery，也不直接部署或接管业务 workload；三宿主 Periphery 与声明式资源分别由 `komodo-periphery.yml` 与 `infra/komodo/resources/**` 独立管理。
- Core 仅绑定 Yecao WireGuard 私网地址 `10.20.0.2:9120`，MongoDB 不发布任何宿主端口；两个容器均无公网监听。
- 两个容器均带有上游 `komodo.skip` 标签，确保 Komodo 实例无法通过 `StopAllContainers` 意外停掉自身控制平面。
- `KOMODO_DISABLE_INIT_RESOURCES=true` 永久保持开启（并由 CI Compose 契约持续断言），用于禁止 Komodo v2.3.3 在空库初始化时自动注入系统内置 Procedures（"Backup Core Database"、"Global Auto Update"、"Rotate Server Keys"）。管理员引导初始化保持启用，以便正常创建与维护 bootstrap 管理员账号。
- 镜像全部严格固定版本：Core 按 digest pin，MongoDB 按精确 patch tag 加 digest pin；TencentCloud OpenTofu provider 在 `versions.tf` 与 `.terraform.lock.hcl` 中锁定。控制平面版本永不漂移。

## 宿主目录布局（Yecao）

```text
/opt/komodo/
├── compose.yml            # 生效运行时配置，仅在 config 与 pull 通过后原子替换
├── source-sha             # 最近一次成功 reconcile 的 controller 源码 SHA
├── .deploy.lock           # reconcile 与本地 state 备份共享的宿主锁
├── backups/               # controller 备份目录（挂载至 Core `/backups`）
├── incoming/<SOURCE_SHA>/ # 按 SHA 隔离的暂存目录，reconcile 结束后清理
└── tofu-state/
    ├── terraform.tfstate
    └── bootstrap-complete # 内容固定为 `local-tofu-state-bootstrap-v1`
```

## 暂存根守卫（Staging root）

workflow 触及的所有宿主暂存路径都只能经由 `deploy/komodo/staging-root.sh` 创建与清理；由于在暂存前目标宿主上尚无新版本脚本，该脚本直接通过 `script_path` 从 checkout 下发执行：

```text
prepare  →  /opt/komodo、/opt/komodo/incoming、/opt/komodo/incoming/<SHA>
        ↓      必须全部为 mode 700 真实目录；遇到 symlink 立即 fail-closed
SCP 将精确文件列表写入已校验的 SHA 目录
        ↓
verify   →  reconcile 若发现传入目录不是该已校验路径则拒绝运行
        ↓
cleanup  →  再次证明两级父目录为真实目录后，仅删除该 SHA 暂存目录
```

`prepare` 在 SCP **之前**运行，防止 SCP 穿透符号链接写入任意位置；`cleanup` 同样绝不跟随符号链接。

## 事务执行顺序

`reconcile.sh` 在 `/opt/komodo/.deploy.lock` 单次 `flock` 保护下串行完成 Compose 变更、OpenTofu plan/apply、第二次 plan 校验以及两次运行时验证：

1. 预检源码 SHA、四个 Komodo secrets、两个 TencentCloud 凭据、暂存输入文件与暂存根路径。
2. 获取宿主锁后，先验证**完整的 state 根目录不变量**——`/opt/komodo` 与 `/opt/komodo/tofu-state` 均已为真实目录——再校验 state 文件与 `bootstrap-complete` marker 配对状态。上述不变量未成立前不执行任何宿主变更。
3. 执行 `docker compose config` 与 `pull`，通过后才原子切换 `/opt/komodo/compose.yml` 并 `up -d`。
4. 验证私有控制平面运行时健康（`10.20.0.2:9120/version`）。
5. 执行 `tofu fmt` / `init -lockfile=readonly` / `validate` / 保存 `plan` / plan 安全守卫校验 / `apply` / 二次 `plan` / `--require-no-changes`。
6. 写入 `bootstrap-complete` marker，随后再次验证控制平面。
7. 最后原子写入 `source-sha`，表示*最近一次完整 reconcile 成功的源码*；任何失败运行都不会推进该记录。

state 根目录校验必须早于 bootstrap 配对检查，且两者都必须早于第 3 步：如果 `tofu-state` 是一个指向其他路径的 symlink，先查配对文件就会在发现不安全目录之前先改动 Compose 运行时。`require_bootstrap_state` 内部也会再次校验 state 目录本身，避免调用顺序失误破坏不变量。

## 自动化验证

`lib.sh` 中的两项安全规则（拒绝 symlink/不安全路径、对损坏的 state bootstrap fail-closed）以及暂存根守卫与 DNS plan 守卫均有可执行测试套件，而非仅靠文本契约检查：

```sh
bash deploy/komodo/test-guards.sh                  # 路径与 state bootstrap 守卫
bash deploy/komodo/test-staging-root.sh            # prepare / verify / cleanup 暂存根测试
bash deploy/komodo/test-reconcile-preflight.sh     # 真实 reconcile.sh 调用顺序验证
bash infra/tofu/komodo/test-validate-plan.sh       # DNS plan 安全守卫
```

- `test-guards.sh` 覆盖全新目录、完整 bootstrap、仅有 state 无 marker、仅有 marker 无 state、空文件、错误 marker 内容、symlink 与悬空链接及非目录路径。
- `test-staging-root.sh` 覆盖全新根目录、已有安全目录、symlink/悬空链接、同名普通文件、非法 SHA 与不安全根路径，并证明被拒绝的 cleanup 不会触碰 symlink 目标。
- `test-reconcile-preflight.sh` 使用 stubbed `deploy.sh` 驱动真实 `reconcile.sh`，证明不安全或损坏的 state 目录会在**任何运行时变更开始前**被拦截。
- `test-validate-plan.sh` 锁定全部 8 个 DNSPod 记录字段（`domain`、`sub_domain`、`record_type`、`record_line`、`value`、`ttl`、`status`、`remark`），拒绝任何未授权修改、删除、替换或多余资源。

`.github/workflows/ci-komodo-controller.yml` 在每次触及本 owner 的 PR 上运行全部四套验证。

## 故障语义

- **缺少 TencentCloud 凭据**：变更前直接 fail-closed，绝不创建占位凭据。
- **DNS provider 不可用**：私有控制平面保持健康，workflow 失败且不破坏 state，绝不自动销毁 DNS 记录。
- **Core 或 Mongo 不健康**：workflow 失败并打印容器日志，不触碰无关业务 workload，不触发 DNS 切换，也不触碰 TX。
- **GitHub 不可用**：运行中的 controller 继续正常工作；GitHub 恢复后可在 `main` 手动触发 `workflow_dispatch`，或按文档经 SSH 使用暂存文件运行 `reconcile.sh`。
- **state 存在但缺少 `bootstrap-complete` marker**：fail-closed（首次 bootstrap 中途失败时的预期保护态）。恢复时需人工检查并校准 `/opt/komodo/tofu-state/terraform.tfstate`，确认无误后再写入精确内容 `local-tofu-state-bootstrap-v1` 的 `bootstrap-complete`；严禁删除 state 强行重来。
- **marker 存在但缺少 state 文件**：fail-closed，并从定时 OpenTofu state 备份恢复。

## 备份

`/opt/komodo/tofu-state` 已纳入每日定时备份：`.github/workflows/database-backup.yml` 的 `yecao_tofu_state` job 会调用 `deploy/tofu-local-state-backup.sh komodo`，在持有 `/opt/komodo/.deploy.lock`（避免与 controller reconcile 重叠）的情况下，将 `tofu-state/terraform.tfstate` 与 `tofu-state/bootstrap-complete` 归档到 `/opt/komodo/backups/opentofu-state/komodo-opentofu-state-<utc>.tar.gz`，并执行 `sha256sum` 与 `tar -tzf` 校验。

MongoDB 控制平面数据库目前无独立自动备份任务（系统内置 "Backup Core Database" Procedure 保持禁用），挂载至 Core 的 `/opt/komodo/backups` 目录作为 controller 本地备份路径保留。

## 升级流程

Komodo 镜像与 provider 升级通过常规 PR 完成：更新固定 digest 或版本、通过 PR 门禁审查并合并后由生产 workflow 自动 reconcile，不使用任何自动浮动 tag：

- Core digest 解析自官方 `ghcr.io/moghtech/komodo-core:<x.y.z>` tag；更新 digest 时须在同一 PR 同步更新 `deploy/komodo/verify.sh` 中的 `pinned_core_version`，运行时检查会比对 `/version` 输出。
- MongoDB 同步更新精确 patch tag 与其 digest。
- TencentCloud provider 版本定义在 `infra/tofu/komodo/versions.tf` 与 `.terraform.lock.hcl` 中；升级时由 OpenTofu 重新生成 lockfile，不要手工改写哈希。
