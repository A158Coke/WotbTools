# Komodo Periphery（Yecao、TX1、TX2）

Komodo **Periphery** 作为仓库声明、由 systemd 管理的代理运行在生产宿主上，使 Komodo Core 将各宿主呈现为在线 Servers。一套 target 无关的生命周期实现统一服务三台自动纳管宿主，宿主差异收敛为 `deploy/periphery/targets/<target>` 下的已评审配置数据。

```text
Yecao  periphery v2.3.3 ──┐
TX1    periphery v2.3.3 ──┼──>  Komodo Core  http://10.20.0.2:9120  （仅 WireGuard）
TX2    periphery v2.3.3 ──┘                 │
                                            v
                          Komodo UI → Servers → yecao OK / tx1 OK / tx2 OK
                                              （另含手工管理的 ali-sh-asset-01）
```

三台自动纳管宿主上的代理均固定使用 **Periphery v2.3.3**，**仅出站连接** `http://10.20.0.2:9120`，从不监听入站端口。三台宿主均已完成首次 onboarding，onboarding 凭据已删除，日常均基于本地持久化身份文件与提交 marker 无凭据幂等 reconcile。

三台自动纳管宿主与手工管理节点 `ali-sh-asset-01` 的声明式期望状态托管于 `infra/komodo/resources/servers.toml`，由人工审查并应用 Resource Sync 差异（见 [`komodo-resource-sync.md`](komodo-resource-sync.md)）。

## TX2 WireGuard MTU 前置条件

TX2 到 Core（`10.20.0.2`）的 WireGuard 链路（`10.20.0.3/24`）不属于 Periphery owner 管理，本链路任何脚本均不触碰 `/etc/wireguard`。但该隧道承载 Periphery → Core 的 RPC 流量，其 MTU 是 TX2 稳定接入的生产前置条件：

| WireGuard MTU | 观测行为 |
| --- | --- |
| `1420` | 到 Core 出现 **PMTU 黑洞**：TCP 持续重传、Periphery → Core socket 的 `Send-Q` 堆积，并反复触发约 10 秒周期的 Core/Periphery 重连循环 |
| `1380` | RPC 连通恢复稳定；TX2 正常 reconcile 并保持在线 |

TX2 WireGuard 接口的 `MTU = 1380` 是明确的网络层生产前置条件，而非 Periphery 配置项：`install.sh`、systemd unit 与配置文件均不读取或修改 MTU，Periphery reconcile 既不能修复也不会改坏它。排障时需在宿主通过 `ss -tin`（观察重传与 `Send-Q`）和 `wg show` 确认（另见下文验证局限说明）。

## 职责归属

| 关注点 | 负责方 |
| --- | --- |
| Periphery 二进制、配置、密钥目录、systemd unit、宿主 profile | `.github/workflows/komodo-periphery.yml` + `deploy/periphery/**` |
| Komodo Core / MongoDB 运行时与已部署 Core 版本 | `.github/workflows/komodo-controller.yml` + `deploy/komodo/**` |
| 公网 HTTP 入口（`https://komodo.wotbtools.com`） | `.github/workflows/caddy.yml`（`deploy/tx/Caddyfile`） |
| 控制平面 DNS | `infra/tofu/komodo`（Komodo controller owner） |
| Server 通信与声明式资源同步 | Komodo Core + `infra/komodo/resources/**` |
| `ali-sh-asset-01` Periphery 生命周期 | 手工维护（见 `deploy/assets/README.md`） |

上述归属边界由契约测试强制：`.github/workflows/komodo-periphery.yml` 仅以 `deploy/periphery/**`（及公共 freshness 检查脚本）作为生产输入，因此修改 Periphery 不会触发 Komodo Core/Mongo/DNS reconcile 或 Caddy 网关部署，而 Core 或网关变更也不会重跑 Periphery 安装。在 PR 门禁侧，`app_worker` PR CI（`.github/workflows/ci-app-worker.yml`，定义于 `.github/ci-owner-paths.yml`）只读复用 `deploy/periphery/` 下的 5 个文件（`lib.sh`、`periphery.release`、`periphery.service`、`install.sh`、`verify.sh`）。GitHub Actions 负责各自动纳管宿主代理的 systemd 生命周期；Komodo Core 从不安装、重启或管理与其通信的 Periphery 代理。

## 一套生命周期与多宿主 profile

`deploy/periphery/{lib,install,verify,reconcile,staging-root}.sh` 保持 target 无关，宿主特定参数统一放在 `deploy/periphery/targets/<target>/`：

| Target | `connect_as` | 宿主变更锁 | 暂存根（`PERIPHERY_STAGING_ROOT`） | 提权方式 |
| --- | --- | --- | --- | --- |
| `yecao` | `yecao` | `/opt/wotb/.deploy.lock` | `/opt/periphery` | `root`（SSH 账号本身为 root） |
| `tx1` | `tx1` | `/opt/wotb-tx/.deploy.lock` | `/opt/wotb-tx/periphery` | `sudo`（非交互 `sudo -n`） |
| `tx2` | `tx2` | `/opt/wotb-tx2/.deploy.lock` | `/opt/wotb-tx2/periphery` | `sudo`（非交互 `sudo -n`） |

宿主端与 workflow 端共用同一份 `load_target_profile` 校验 `target.env`：target 名称必须与目录名一致，`connect_as` 必须等于 target 名称，各根路径必须为绝对路径，且拒绝在 profile 中写入凭据。`install.sh` 在触碰宿主任何文件之前还会校验暂存配置中的 `connect_as` 等于当前 target，防止一台宿主误装另一台宿主的 Server 身份。

扩展新的自动纳管宿主只需新增一个已评审的 target 目录并在 workflow 中增加对应 job，不复制第二套生命周期脚本；契约测试会枚举全部已评审 target，防止宿主被静默加入。各宿主上的安装路径刻意保持一致（`/etc/komodo`、`/usr/local/bin/periphery`），因为它们位于相互独立的机器上。

## 宿主锁

Periphery 会修改宿主状态，因此必须复用**该宿主既有的变更锁**，绝不另建独立锁文件：

- **Yecao**：`/opt/wotb/.deploy.lock`，与 `deploy/deploy.sh`、`observability.yml`、`ai-service.yml` 共享。
- **TX1**：`/opt/wotb-tx/.deploy.lock`，与 Business API、Frontend、Caddy、Keycloak、PostgreSQL 及 Alloy 共享，确保同一时刻最多只有一个 TX 变更运行。
- **TX2**：`/opt/wotb-tx2/.deploy.lock`，由 TX2 自身部署 owner 持有，确保同一时刻最多只有一个 TX2 变更运行。

锁目录与锁文件归宿主部署 owner 所有，reconcile **要求它们预先存在**，缺失即 fail-closed（以 root 自动创建会导致非 root 部署用户无法再获取该锁）。各 target 的锁目录互不重叠，并由契约测试断言。若锁正被其他合法变更（并发 workflow、Komodo 或人工操作）占用，reconcile 在有界等待时间（`PERIPHERY_LOCK_WAIT_SEC`，默认 900 秒）后输出持锁进程诊断并失败退出，绝不重建或替换锁文件。

## 暂存根（Staging root）

三台自动纳管宿主共用通用暂存根守卫脚本 `deploy/periphery/staging-root.sh`（支持 `prepare`、`verify`、`cleanup` 三个动作），统一作用于各 target 自己的 `PERIPHERY_STAGING_ROOT/incoming/<SHA>`：

- **Yecao**：`/opt/periphery/incoming/<SHA>`
- **TX1**：`/opt/wotb-tx/periphery/incoming/<SHA>`
- **TX2**：`/opt/wotb-tx2/periphery/incoming/<SHA>`

执行约定如下：

1. **SCP 前置 `prepare`**：workflow 直接经 `script_path: deploy/periphery/staging-root.sh` 在目标宿主运行 `prepare`，要求 `PERIPHERY_STAGING_ROOT`、`incoming` 与 `<SHA>` 三级路径均为 mode 700 的真实目录（非 symlink、不含 `..`、SHA 为 40 位小写十六进制），验证通过后才允许 SCP 写入。
2. **变更前 `verify`**：`reconcile.sh` 在读取暂存目录前调用 `verify` 再次确认该 `<SHA>` 目录真实且安全。
3. **退出后 `cleanup`**：workflow 在 `if: always()` 阶段调用 `cleanup`，再次校验两级父目录为真实目录后仅删除该 `<SHA>` 暂存目录，绝不跟随 symlink。workflow 内禁止内联 `mkdir -p` 或无保护的 `rm -rf`。

## 提权模型

- **Yecao**：直接使用其 root SSH 账号执行 reconcile，脚本会断言当前 UID 为 root。
- **TX1 与 TX2**：不假定 SSH 登录账号为 root，两者共用同一条 `PERIPHERY_PRIVILEGE=sudo` 逻辑：`reconcile.sh` 通过非交互 `sudo -n` 重新执行自身，不可用时 fail-closed。仅向提权后的子进程透传通用 onboarding 变量与锁等待预算（`sudo --preserve-env=KOMODO_PERIPHERY_ONBOARDING_KEY,PERIPHERY_LOCK_WAIT_SEC`），确保凭据仅存于环境变量，不进入命令行参数、磁盘文件或日志，同时为提权环境设置确定性 `PATH`。

## 二进制版本锁定

`deploy/periphery/periphery.release` 是唯一版本权威源：

```text
PERIPHERY_VERSION=2.3.3
PERIPHERY_RELEASE_TAG=v2.3.3
PERIPHERY_ASSET=periphery-x86_64
PERIPHERY_SHA256=40b78f377626799afad8331246a501f077d4ebcfb6d9096894cf55b64f6dcf13
PERIPHERY_URL=https://github.com/moghtech/komodo/releases/download/v2.3.3/periphery-x86_64
```

workflow 中的每个 job 都在 GitHub-hosted runner 上下载该精确资产、校验 SHA-256，并仅将已校验字节暂存到目标宿主。**任何目标宿主都不直接下载二进制**：`install.sh` 会在宿主侧依据同一份清单二次校验 SHA-256，若 `uname -m` 不是 x86_64 等价架构则 fail-closed。全链路不使用 `latest`、浮动 tag 或容器镜像。

## 宿主安装布局（各宿主一致）

| 路径 | 内容 |
| --- | --- |
| `/usr/local/bin/periphery` | 固定版本的二进制文件（root 拥有，mode 0755，原子替换） |
| `/etc/komodo/periphery.config.toml` | 持久化配置，原样复制自对应 target 目录（mode 0600） |
| `/etc/komodo/keys/periphery.key` | 持久化 Periphery Noise 身份私钥（Periphery 启动时生成） |
| `/etc/komodo/keys/core.pub` | 固定的 Core 公钥（首次握手成功后由 Periphery 写入） |
| `/etc/komodo/keys/onboarding-complete` | 持久化 onboarding 提交 marker：内容固定为 `komodo-periphery-onboarding-v1`（root 拥有，mode 0600） |
| `/etc/systemd/system/periphery.service` | 仓库管理的 systemd unit（mode 0644） |
| `<PERIPHERY_STAGING_ROOT>/incoming/<SHA>` | 按 SHA 隔离的暂存目录，workflow 结束时自动清理 |

**身份文件本身不构成 onboarding 完成证据。** Periphery v2.3.3 在启动阶段即执行 `periphery_keys().load()`，因此即便首次 onboarding 失败，`keys/periphery.key` 也已经落盘。只有 `onboarding-complete` marker、有效 `periphery.key` 与有效 `core.pub` 三者同时成立，才表示不再需要 bootstrap 凭据。

共享 systemd unit 在 `network-online.target` 与 `docker.service` 之后启动，配置失败重启与开机自启，以 root 上下文运行，并通过 `EnvironmentFile=-/run/komodo/periphery-bootstrap.env` 读取临时引导凭据：

```ini
ExecStart=/usr/local/bin/periphery --config-path /etc/komodo/periphery.config.toml
```

## 仅出站连接约束

三台自动纳管宿主的配置采用完全相同的出站模式，仅 `connect_as` 不同：

```toml
root_directory = "/etc/komodo"
core_addresses = ["http://10.20.0.2:9120"]
connect_as = "yecao"        # 按 target 分别为 "yecao" / "tx1" / "tx2"
server_enabled = false
private_key = "file:/etc/komodo/keys/periphery.key"
core_public_keys = ["file:/etc/komodo/keys/core.pub"]
disable_terminals = false
disable_container_terminals = false
```

- 仅通过 **WireGuard 私网地址** 连接 Core。严禁使用公网域名（`https://komodo.wotbtools.com`）、宿主公网 IP 或通配符绑定，并由契约测试断言不存在。
- `server_enabled = false` 保证 Periphery 不监听入站端口，宿主上**不存在 `:8120` 监听**。生产验证在运行时检查其不存在，测试 fixture 也验证探针能捕获故意绑定的端口。
- 配置中不声明 Git provider、镜像仓库、Komodo `[secrets]`、stack 路径覆写、构建设施或任何仓库/镜像凭据。

配置遵循 Komodo v2.3.3 schema：使用列表字段 `core_addresses`（`core_address` 仅为旧版兼容别名）。

## Onboarding 凭据生命周期

运行时环境变量统一命名为通用的 **`KOMODO_PERIPHERY_ONBOARDING_KEY`**。workflow 将宿主各自的 GitHub secret 映射到该变量（TX1 为 `KOMODO_TX1_ONBOARDING_KEY`，TX2 为 `KOMODO_TX2_ONBOARDING_KEY`），宿主脚本不感知宿主专属 secret 名称。

**三台自动纳管宿主的 onboarding 凭据均已删除**（包括 GitHub secrets 与 Komodo UI 中的一次性 onboarding key），常规运行不再传递任何密钥，而是完全依赖 `onboarding-complete` + `periphery.key` + `core.pub` 幂等 reconcile。workflow 也不要求这些 secret 持续存在。

1. `install.sh` 依据宿主当前状态而非身份文件存在性决策：
   - **marker 有效 + 身份私钥有效 + `core.pub` 有效**：已完成 onboarding，既不读取也不要求凭据；
   - **marker 缺失 + 提供凭据**：执行首次 bootstrap，或*复用上次失败已生成的身份私钥重试 bootstrap*（绝不因上次失败删除或重生成私钥）；
   - **marker 缺失 + 无凭据**：在修改宿主前直接 fail-closed；
   - **marker 存在但身份私钥或 `core.pub` 缺失/不安全**：视作已提交状态损坏，直接 fail-closed，绝不静默重生成；
   - **marker 为 symlink、悬空链接、属主/权限错误或内容不匹配**：直接 fail-closed。
2. 首次 bootstrap 时，脚本将凭据写入 `/run/komodo/periphery-bootstrap.env`（tmpfs、mode 0600、root 拥有），并在有界时间内等待 Periphery 生成身份、固定 Core 公钥并建立活跃出站连接。
3. 随后删除该临时文件并在**无凭据**状态下重启 Periphery，验证出站连接恢复、进程环境**可证明无凭据**且服务仍处于 active 状态。
4. 上述全部通过后，最后一步才原子写入 `keys/onboarding-complete` 并 enable unit，确保未完成提交前不会启用开机自启。
5. 进程环境探针有三种返回码：`0` 表示可读且无凭据、`1` 表示凭据仍在进程环境中、`2` 表示无法读取进程环境。**`1` 与 `2` 都会阻断提交**；生产验证遇 `2` 直接带诊断失败。
6. 若服务启动后 bootstrap 任一步失败，脚本先删除临时凭据文件再终止服务：`stop` → 有界等待 → `kill --kill-who=all --signal=KILL` → 有界等待；若仍无法停止，输出高优先级 `CRITICAL` 诊断并指出可能仍持有凭据的进程。

onboarding 凭据绝不写入配置文件、systemd unit、持久化 `EnvironmentFile`、代码仓库或日志。Periphery 启动日志自身会脱敏凭据（v2.3.3 `PeripheryConfig::sanitized`），workflow 也绝不打印该值。

## 故障恢复行为

| 场景 | 行为 |
| --- | --- |
| onboarding marker 有效 | 依据暂存源 reconcile 二进制/配置/unit；身份私钥、Core 信任锚与 marker **绝不**被重生成或覆盖，也不需要凭据 |
| marker 缺失、残留上次失败的身份私钥、提供凭据 | 复用已有身份重试 bootstrap |
| marker 缺失且无凭据 | 在任何宿主变更前 **fail-closed** |
| marker 有效但身份或 `core.pub` 缺失/不安全，或 marker 本身不安全 | **fail-closed**，绝不静默修复损坏状态 |
| onboarding 超时或无凭据重启后无法重连 | 有界等待后 fail-closed：删除临时凭据、**停止**服务、保持 marker 缺失 |
| 无法检查进程环境变量 | **fail-closed**（绝不视作无凭据证据） |
| 失败 bootstrap 后 `stop` 未生效 | 升级为强制 kill；若仍无法终止则输出 `CRITICAL` 诊断 |
| `/etc/komodo`、keys、二进制、unit 或暂存路径为 symlink/非正规文件 | 拒绝执行，安装过程绝不跟随符号链接 |
| 暂存二进制 SHA 不匹配或暂存配置属于其他 target | 安装前拒绝 |
| 目标宿主锁已被其他变更持有 | 等待超时后带持锁诊断中止，不发生竞态 |
| 宿主锁目录或锁文件不存在 | **fail-closed**（必须由该宿主部署 owner 拥有） |

重复触发 workflow 始终安全且幂等。失败的首次 bootstrap 在凭据仍有效时可直接重跑恢复；一旦提交 marker 落盘，该宿主后续 reconcile 永远不再需要凭据。

### 幂等性与可用性

当已完成 onboarding 的宿主上二进制、配置与 unit 均与暂存期望完全一致且服务处于 active 时，reconcile **保持运行中服务完全不动**（不停止、不重启）。仅当实际配置/二进制/unit 发生变化，或服务未处于运行状态时才会重启。运行中原子替换二进制文件是安全的（进程继续持有原 inode），无需预先停服。测试 fixture 双向覆盖以下情形：

| 观测状态 | Reconcile 行为 |
| --- | --- |
| marker 有效、服务 active、二进制/配置/unit 完全一致 | 不停服、不重启，服务保持运行 |
| marker 有效、二进制/配置/unit 任意一项变化 | 重启服务以加载新二进制/配置/unit |
| marker 有效、文件一致但服务**未**运行 | 启动/重启以拉起已停止代理 |

## 生产验证

每次 reconcile 后都会在各宿主上无凭据执行 `deploy/periphery/verify.sh <target>`：

1. `/usr/local/bin/periphery` 的 SHA-256 等于锁定摘要。
2. 二进制输出的 `--version` 等于锁定版本。
3. `systemctl is-enabled periphery` 与 `systemctl is-active periphery` 均成功。
4. `keys/periphery.key` 与 `keys/core.pub` 存在、非空且为非 symlink 的正规文件。
5. `keys/onboarding-complete` 为 root 拥有、mode 0600 的有效 marker（绝不从身份文件反推）。
6. Periphery 主 PID 存在连向 `10.20.0.2:9120` 的 `ESTABLISHED` 出站连接（有界重试）。
7. 宿主上无 `:8120` 监听。
8. 生效配置文件与该 target 的已评审配置**逐字节一致**，且仍声明 `connect_as = "<target>"`、私网 Core 地址、`server_enabled = false` 与 `root_directory = "/etc/komodo"`。
9. 配置与 unit 中无持久化凭据，`/run` 临时文件已删除，进程环境可证明无凭据。
10. Docker 可访问以支持容器发现（`/var/run/docker.sock` 可读写、daemon 响应正常、root 上下文）。

各 Server 在 Core 侧的 `Online` 状态由维护者在 Komodo UI 人工确认，脚本刻意不使用管理员 API 探测 Core。

### 已知验证局限

第 6 项仅证明 Periphery 主 PID 到 `10.20.0.2:9120` 存在一条 **ESTABLISHED TCP 连接**，这是必要条件但**不是** Komodo RPC 会话健康的充分条件：当链路出现 PMTU 黑洞（如 TX2 WireGuard MTU 为 `1420` 时）socket 仍可表现为 ESTABLISHED，但实际持续重传、`Send-Q` 堆积并按约 10 秒周期断线重连。

因此 `verify.sh` 通过代表「代理按已评审配置运行并持有到 Core 的 TCP socket」，并不直接证明 RPC 帧健康。遇到 MTU 类故障需在宿主结合 `ss -tin`（重传与 `Send-Q`）、`wg show` 与 Komodo UI 实际状态诊断。

## 人工验收

在每台自动纳管宿主上执行：

```sh
systemctl is-enabled periphery && systemctl is-active periphery
/usr/local/bin/periphery --version           # 2.3.3
sha256sum /usr/local/bin/periphery           # 40b78f377626799afad8331246a501f077d4ebcfb6d9096894cf55b64f6dcf13
cat /etc/komodo/keys/onboarding-complete     # komodo-periphery-onboarding-v1
grep '^connect_as' /etc/komodo/periphery.config.toml   # Yecao 为 "yecao"，TX1 为 "tx1"，TX2 为 "tx2"
ss -ltn | grep ':8120' || true               # 必须无任何输出
```

随后打开 `https://komodo.wotbtools.com` 确认 Servers 清单（除以下三台由本 owner 自动维护的宿主外，UI 中另含手工管理 Periphery 生命周期的 `ali-sh-asset-01`）：

```text
Servers
├── yecao            OK   v2.3.3   # 自动维护（WireGuard 出站）
├── tx1              OK   v2.3.3   # 自动维护（WireGuard 出站）
├── tx2              OK   v2.3.3   # 自动维护（WireGuard 出站）
└── ali-sh-asset-01  OK   v2.3.3   # 手工维护（公网 HTTPS 出站，见 deploy/assets/README.md）
```

## 回滚

按需在单台宿主停用并移除代理服务：

```sh
systemctl disable --now periphery
rm -f /etc/systemd/system/periphery.service
systemctl daemon-reload
```

删除 `/usr/local/bin/periphery` 与 `/etc/komodo` 属于可选操作：删除 `/etc/komodo` 会同时移除 Server 身份与 onboarding marker，之后再次纳管需要新的 bootstrap 凭据；保留 `/etc/komodo` 则后续 reconcile 可直接无凭据重连同一 Server。上述操作不影响 Komodo Core/Mongo、公网入口或 DNS，UI 中的 Server 条目也可独立处理。

## 职责边界

本 owner（`.github/workflows/komodo-periphery.yml` + `deploy/periphery/**`）仅负责 Yecao、TX1、TX2 三台宿主的 Periphery 二进制、配置与 systemd 代理生命周期，不涵盖以下由独立 owner 管理的范畴：

- Komodo Core / MongoDB 运行时与 DNS（`deploy/komodo/**`、`infra/tofu/komodo/**`）；
- Komodo 公网入口与 Caddy 网关（`deploy/tx/Caddyfile`、`.github/workflows/caddy.yml`）；
- 声明式 Komodo 资源同步与受控 Stacks（`infra/komodo/resources/**`、`komodo-resource-sync.md`）；
- 各业务服务部署（Frontend、Frontend Replica、Business API、Keycloak、AI Service、PostgreSQL 等各自 workflow）；
- `ali-sh-asset-01` 的手工 Periphery 生命周期（`deploy/assets/README.md`）；
- 空机纳管 Ansible/WireGuard 流程（`ops/add-node`、`docs/operations/app-worker-bootstrap.md`）与各宿主既有 WireGuard 配置。
