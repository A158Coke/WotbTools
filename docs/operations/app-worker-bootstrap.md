# 从空 Ubuntu 主机纳管无状态 worker

`ops/add-node` 接受一台 Ubuntu Server 24.04 LTS、amd64、systemd、APT 主机。操作者使用 SSH 公钥登录 root 或可免交互 sudo 的账号。成功时依次输出 `Host ready` 和 `Control-plane managed`。前者证明节点服务就绪，后者需要独立的 WireGuard 对端、Komodo Core 和 Loki。

## 准备一台节点

1. **主机 owner** 从云控制台或带外通道取得主机的 Ed25519 SSH 公钥，核对指纹，确认这是空机。为控制端提供单独的 SSH 登录方式和可恢复访问的控制台。保留公钥文件中的类型和公钥两列。
2. **网络 owner** 分配独占的节点 WireGuard 公钥和 IPv4 `/32`，在对端登记这对值。记录 UDP 端点、公钥、经过 NAT 后对端看到的 SSH 管理来源网段，以及双向允许的 MTU。首版复用的 Periphery 校验要求 Core 在隧道上监听 `10.20.0.2:9120`。控制端还要能以固定主机密钥登录独立对端，执行 `wg show all allowed-ips`、`wg show <接口> public-key` 和以对端隧道地址为源的 ping。非 root 的观察账号只需能用免交互 sudo 执行这两条只读 WG 命令。
3. **控制面 owner** 在 Core 核实新节点名称尚未占用，提供一个有期限的非特权 onboarding key，使节点首次握手时登记同名出站 Server。通过可信通道取得 `GetCoreInfo.public_key`（X25519 SPKI DER 的 base64）以及可读取登记结果的 API 凭据。已有 Server 时须先核对持久公钥与节点身份。节点能访问 Loki push 地址，控制端能访问 Loki 的 `/ready` 和 `/loki/api/v1/query_range`。当前 profile 使用管理网络内的 Loki 或受网络访问控制且允许该读写的 HTTPS 端点。
4. **配置 owner** 将 `infra/ansible/inventory/worker-demo.json.example` 复制为 `<节点名>.json`，逐项替换其中的示例值。公钥和节点地址必须唯一。一个目录可以登记多台 worker，入口始终按精确名称、角色、管理地址及登录账号选择一台。每次执行只给出已审查并提交的配置。CLI 的 `--inventory-dir` 也可指向独立受管配置仓库。
5. **密钥 owner** 在带 age recipient 的节点信封内放入 `wg_private_key`、`core_api_key`、`core_api_secret` 和首次使用的 `onboarding_key`。信封文件名为 `<节点名>.sops.json`。可用 `--secrets-dir` 指定存放密文的独立目录，默认与公开节点资料同目录。已完成节点只需前三项。SSH 私钥留在控制端，支持 `ssh-agent`，显式指定的登录密钥也用于独立对端。

控制端需要 Linux、Python 3.12、Git、OpenSSH、WireGuard 工具、SOPS（支持 age）和可用的 `/dev/shm`。控制端还需能下载 GitHub 上固定的 Periphery 制品，或使用已校验的同摘要缓存。受管节点需能访问签名 APT 源、固定的 Alloy 容器镜像、WG 对端 UDP 端口及 Loki push 端点。首版的管理和隧道地址均使用 IPv4。使用虚拟环境安装 Ansible。角色只使用 ansible-core 自带模块。受管端使用 Ubuntu 24.04 的签名 APT 源。Docker Engine 和 Compose v2 的精确 Debian 包版本见 `infra/ansible/roles/worker_base/defaults/main.yml`。若源不再提供该版本，选用保留该包的签名 Ubuntu 快照，或按 #742 更新版本并重跑隔离演练。基础网络工具跟随 Noble 的安全更新。

```bash
python3 -m venv ~/.venvs/wotb-worker
. ~/.venvs/wotb-worker/bin/activate
python -m pip install -r infra/ansible/requirements.txt
```

下例使用 SOPS 3.12.2。先设置 `NODE`、`AGE_RECIPIENT` 和 `SOPS_AGE_KEY_FILE`。由密钥 owner 在仅自己可访问的 tmpfs 目录交付权限为 `0600` 的 JSON，`NODE_MATERIAL` 指向该文件。加密成功后原子替换密文，再由 owner 清理临时明文。

```bash
(
  set -eu
  umask 077
  test "$(stat -f -c %T "$NODE_MATERIAL")" = tmpfs
  test "$(stat -c %a "$NODE_MATERIAL")" = 600
  target="infra/ansible/inventory/$NODE.sops.json"
  encrypted=$(mktemp "$target.XXXXXX")
  trap 'rm -f -- "$encrypted"' EXIT
  sops encrypt --age "$AGE_RECIPIENT" --input-type json --output-type json \
    "$NODE_MATERIAL" > "$encrypted"
  mv -- "$encrypted" "$target"
)
```

## 预览、执行与验收

从仓库根目录执行。下例的节点资料需已由各 owner 准备好，并且控制端已加载 age 身份。首次运行前应确认第二条 SSH 会话或带外控制台可用。

```bash
node=(./ops/add-node --host 192.0.2.10 --name worker-demo --user ubuntu \
      --key ~/.ssh/worker-operator --role app-worker)
"${node[@]}" --check
"${node[@]}"
"${node[@]}" --verify-only
```

入口打印代码提交和公开节点配置的 SHA256，便于核对独立 inventory 的版本。随后比对两台主机各自的 SSH 公钥、节点的 WG 身份、现有路由、系统与 sudo、独立 peer 的授权、Core 信任与 Server 身份。空机预览会列出将配置的能力。已纳管主机的预览还会比较现有管理网络配置。执行时先安装基础运行时，再启用主机侧回滚定时器并更新受管网络配置。新连接能用公钥登录并提权、两个方向的指定 MTU 传输成功后才解除定时器。

同一份 Git 配置在同一台机器上复跑，预期 recap 为 `changed=0 unreachable=0 failed=0`。首次成功后，在 Core 撤销此次 onboarding key，并从节点信封中移除对应字段。保留原 WG 私钥、Periphery 身份与 Core 信任。验证同一提交幂等时，用 `--secrets-dir` 指向撤掉凭据后的密文目录，继续使用原提交和同一份公开 inventory。

`--verify-only` 检查 Docker、Compose、systemd、入站监听面和 WireGuard 双向连通，从 Core 多次读取该节点的实际 Docker bridge 并与 SSH 读取的 ID 比对。读取心跳前，入口会核对 canary 的 service 和 timer 都是 root 所有的普通文件，权限为 `0644`，内容的 SHA256 与 Git 源文件一致。Alloy 仅采集专用 canary，标签为 `node` 和 `job="wotb-worker"`。控制端从 Loki 查回本次验证开始后生成的 UUID。任一关键检查失败时命令退出非零。正式收编时按[Resource Sync 手册](komodo-resource-sync.md)审查精确名称和 pending diff，手工 Apply 后 Refresh 到零差异。

## 故障与恢复

| 现象 | 恢复操作 |
| --- | --- |
| 首次运行在预检阶段失败 | 按报错核对带外 SSH 公钥、实际来源 CIDR、对端允许的 /32、Core Server 名称和信封。未知 workload、持久身份冲突或已被占用的接口交给对应 owner 处理。 |
| 已有另一个执行者 | 等其结束后重跑。主机锁随专用 SSH 会话退出而释放。 |
| SSH 或 WG 发生中断 | 保留原会话。如果原连接仍可用，Ansible 的 rescue 步骤会立即还原配置。完全失联时等待主机的五分钟定时回滚，再用新的 SSH 会话核实。看到 `Network recovery is pending` 时让原恢复任务运行完毕。可从带外控制台检查 `systemctl list-timers 'wotb-worker-network-rollback*'`。 |
| 节点在网络变更提交前断电或重启 | 首次写入前，主机把旧配置和服务启用状态同步到 root 专用的 `/var/lib/wotb-worker/network-rollback`。开机时 `wotb-worker-network-recovery.service` 先恢复上次的持久配置，再放行 SSH、WG 和受管防火墙。用新 SSH 会话检查 `journalctl -b -u wotb-worker-network-recovery.service`，核实管理网络后重跑。若恢复报错，从带外控制台保留快照，排除错误后重试恢复服务。 |
| Core 或 Loki 验证失败 | 查看 Periphery、`wotb-worker-alloy`、`wotb-worker-canary.timer` 的状态和最近 journal，检查控制面 URL、Core 读权限与 Loki 节点标签。首次注册中断时核对已有身份，再带有效的一次性凭据重跑。已完成纳管的节点使用原有持久身份。 |

完整撤销时先按[服务器生命周期手册](komodo-server-lifecycle.md)盘点 workload，再停该 worker 的采集与 Periphery，交由 owner 撤销对端 peer 和 Core 注册。Resource Sync 使用 `delete=false`，删除 TOML 条目后仍要显式退役。磁盘、卷及持久身份的处置由各自 owner 决定。

## 可销毁演练

在 Linux amd64 实验宿主准备可读写的 `/dev/kvm`、至少 6 GiB 客户机内存及磁盘余量。在 Ubuntu 24.04 上安装所列工具，将 SOPS 加入 PATH 并激活上面的 Python 虚拟环境。随后从仓库根目录运行演练。

```bash
sudo apt-get install qemu-system-x86 qemu-utils cloud-image-utils wireguard-tools age openssh-client
test -r /dev/kvm && test -w /dev/kvm
python3 infra/ansible/lab/exercise.py --rebuild
```

已有镜像可用 `--image <qcow2>` 指定，程序仍逐字节校验 SHA256。重复演练可用 `--peer-image-cache <目录>` 共用经过摘要校验的 Core、MongoDB 和 Loki 发布镜像。每次都会生成新的虚拟磁盘与节点身份。受限网络可通过 `--ubuntu-mirror` 指定签名 Ubuntu 软件源，通过 `--guest-proxy` 指定仅用于实验出网的 HTTP 代理。实验自动生成 SSH、age 和控制面凭据。

实验使用校验和固定的 Ubuntu 镜像、独立的 worker 与对端内核、临时 SSH 与 age 身份、真实的 Core、MongoDB 和 Loki。实验资源与正式 Server 登记分开。向验收者提供代码提交、镜像 SHA、两轮 recap、对端握手、三次 Core RPC、Loki canary、故障恢复和重建结果，凭据留在实验环境中。
