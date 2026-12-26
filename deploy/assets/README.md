# 阿里云上海资产源

本目录声明由 Komodo 托管的静态资产源，承载 Agent 版本数据、3D 资产及 Android 和桌面下载文件。

官网使用 [TX1 分流入口](cloud/README.md)。生产根路径与 `/web/g3` 提供上一版超测 `11.4.0.138-r5-previous-20261216-full1`，旧 `/web/g2` 固定使用 `11.4.0.138-r5-previous-20261215-complete1`。根目录优先读取已激活的 g3 投影，上一版超测路径按同一状态的附加标记接管。两代的正式默认和未绑定条目跟随同一发布状态。宿主 `/versions.json` 与 datasets 是发布基准，使用同版本的 `dataset.sh` 和 cloud 目录在发布锁内操作。

## 运行时归属

- Komodo Server：`ali-sh-asset-01`（由 ResourceSync 按名称收编）
- Komodo Stack：`wotbtools-asset-origin`
- 公网域名：`assets.wotbtools.com`
- Compose 源码流向：GitHub 为审查权威源，Gitee 为大陆节点传输源。
- Stack 跟踪分支：`branch = "asset-origin"`。该资产源专用分支**仅**由 `.github/workflows/asset-origin.yml` 推进，主线 `main` 的 Gitee 同步不会改变该 Stack 消费的源码。
- Gitee 源码同步分工：
  - 独立的 `.github/workflows/gitee-mirror.yml`（并发组 `production-gitee-main-sync`）仅将精确 GitHub `main` SHA 同步至 Gitee `main`，不触碰也不清理其他分支（原全分支镜像工具已退役）。
  - `.github/workflows/asset-origin.yml`（并发组 `production-gitee-mirror`）独立维护 `asset-origin` 分支对：检出触发的 GitHub `main` 精确 SHA，校验其仍是当前最新 GitHub `main` 后，先推至派生的 GitHub `asset-origin` 指针分支，再推至匹配的 Gitee `asset-origin` 传输分支，并验证 Gitee `refs/heads/asset-origin` 等于同一 SHA。它绝不写入共享 Gitee `main`，若冻结 SHA 已落后于最新 `main` 则 fail-closed 且不推送。
- Periphery 代理：`ali-sh-asset-01` 上的 Periphery 由宿主**手工**引导并手工维护生命周期（详见下文），不纳入 `komodo-periphery.yml` 自动化链。
- 资产数据位于宿主的 `/srv/wotb-assets`，以只读方式挂载到 Caddy。

上游 `WoT-Blitz-Agent` 维护游戏解析、编码、标准组包与发布清单。WotbTools 编排固定输入的车辆资产构建，校验候选并沿用资产源的 dataset 发布事务。

## 手工 Periphery 边界

`ali-sh-asset-01` 的出站 Periphery 代理已通过手工方式完成引导并保持健康在线，其生命周期由宿主运维手工维护，不纳入仓库的自动化 Periphery workflow：

- 仓库中不存在阿里云宿主的 Periphery target profile、自动化安装脚本、生命周期 SSH secret 或复用 workflow；
- ResourceSync 仅声明既有 Komodo Server（`address = ""`、`enabled = true`、纯出站、无 `:8120` 入站监听），代表「Komodo 识别该 Server」，而非「GitHub Actions 管理其 systemd 进程」；
- 宿主重建、Periphery 升级或手动重启均在仓库外按宿主运维流程执行。

仅当发生宿主重建、必须升级 Periphery、新增第二台大陆节点或手工维护成为运维瓶颈时，才需单独为其引入 target profile、自动化生命周期与共享宿主锁。

## 宿主目录布局

所有资产发布均以不可变 release 目录落盘，完整校验后再原子切换符号链接：

```text
/srv/wotb-assets/
  bin/asset_release.py                 # 复制自 WoT-Blitz-Agent tools/
  bin/asset_store.py                   # 内容寻址对象库工具
  objects/
    <sha[:2]>/<sha256>                 # 唯一内容块，每份 blob 对应单个 inode
  releases/
    <release-id>/                      # 不可变目录；文件硬链接到 objects/
      version.json
      manifest.json
      index.json
      glb/
      map/
      tank/
      tank_images/
      data/
  datasets/
    <dataset-id> -> ../releases/<release-id>
  current -> datasets/<default-id>
  versions.json                        # 自动生成的版本目录（前端版本选择器数据源）
  release-log.jsonl                    # 只追加审计日志
  .publish.lock
```

线上至少保留当前版本与一个可回滚的上一版本，禁止就地覆写在线 release 目录。资产包上传为独立宿主操作；Git 仅跟踪配置，不保存多 GB 级资产包。

<a id="android-candidate-download-origin"></a>

## Android 候选下载源

`wotbtools-asset-origin` 的 Caddy Stack 通过 `https://assets.wotbtools.com/android/` 伺服带版本号的 APK 与内容寻址 VCDIFF 差分补丁。在 Komodo 部署该 Stack 前，须先在源站准备以下宿主路径；Caddy 仅以只读方式挂载其中的 `android/` 目录：

| `/srv/wotb-downloads` 下宿主路径 | 属主与用途 |
|---|---|
| `android/` | 由安装脚本管理的公开正规文件，Caddy 只读访问；仅允许安装账号写入。 |
| `incoming/` | 私有临时暂存目录（mode `0700`），必须与 `android/` 位于同一文件系统以支持原子硬链接。 |
| `.install.lock` | 预先创建的常规锁文件，由所有写入与清理任务共享，保持其 inode 稳定。 |

上传前须与宿主运维确认上传身份、传输路径、磁盘余量与目录权限。整个安装过程中源上传文件保持在私有目录内，磁盘需额外预留一份校验副本的空间（最终发布路径与校验副本共享同一 inode）。文件名、字节大小与 SHA-256 必须取自原始签名发布包及对应 staging 证据；补传旧版产物同样需要原始字节与已校验记录。

在源站运行安装脚本，并在外部 Linux 主机运行验证脚本：

```bash
bash deploy/assets/install-android-download.sh "$upload" "$name" "$size" "$sha256"
bash deploy/assets/verify-android-download.sh \
  "https://assets.wotbtools.com/android/$name" "$size" "$sha256"
```

安装脚本在宿主锁保护下校验私有副本并原子安装：重复安装完全相同的字节会幂等成功，若目标已存在不同内容则保留原文件并报错。验证脚本会记录完整直连 GET 的实际大小与 SHA-256、检查 `immutable` 缓存头，并比对断点续传 Range 响应。重新部署后还应执行 `bash deploy/assets/verify.sh` 核验 Agent 静态资产路由。

为支持 GitHub Actions 的 Stage 与 Repair 流程，需将仓库中已评审的安装脚本作为 root 拥有的可执行文件安装到源站 `/usr/local/libexec/install-android-download`，并创建专用非特权 SSH 账号（仅对 `android/` 与 `incoming/` 有写权限、对 `.install.lock` 有读权限，且无法修改自身 SSH 配置或安装脚本），在服务端 `authorized_keys` 中固定发布公钥为：

```text
restrict,command="/usr/local/libexec/install-android-download --receive" ssh-ed25519 <runner-public-key>
```

在仓库 Actions 中配置以下凭据与变量：

- Secrets：`ANDROID_DOWNLOAD_SSH_HOST`、`ANDROID_DOWNLOAD_SSH_USER`、`ANDROID_DOWNLOAD_SSH_KEY`；
- Variables：`ANDROID_DOWNLOAD_SSH_HOST_PUBLIC_KEY`（独立核验过的服务端主机公钥 `ssh-ed25519 <base64>`）以及可选的 `ANDROID_DOWNLOAD_SSH_PORT`（默认 `22`）。

接收端从 stdin 读取单个产物、校验声明的大小与摘要，并复用与本地补传相同的持锁原子安装路径。若安装成功后发生 SSH 断连，使用完全相同字节重试并校验公网 URL 即可恢复。

Stage 与 Repair 要求候选下载源读取成功；Publish 在公布新版本前会复核全部已暂存对象在双源的公网路径。当前稳定下载入口继续 302 重定向至清华云。可使用以下模式分别独立校验回滚源与切源路径：

- `--replica tsinghua "$name" "$size" "$sha256"`：脱离 TX 路由独立校验清华云回滚源；
- `--replica stable-aliyun "$name" "$size" "$sha256"`：用于灰度或隔离演练，要求返回单跳 `no-store` 302 至精确阿里云对象，随后满足 `immutable` 缓存且全量与 Range 字节一致；
- `--replica stable`：双写发布任务默认使用的稳定入口校验（当前指向清华云）。

## WG 车辆资产候选

每日检查、策略建锁、私有缓存、受限接收和恢复见[WG 资产自动化运维说明](../../docs/operations/wg-assets-automation.md)。自动化默认关闭。自动生成的候选只从受限入口申请公开安装，私有演练仍需隔离标记和回环源站。下文的一期固定样本和手工命令用于复核。

使用 Linux x86_64、Python 3.12、Git 和锁定的 Rust 工具链。操作入口是 `tools/wg-assets.py`。build 读取完整、已解包的 Windows `Data/`，支持取证 probe 和严格校验后的 candidate。一期验收使用 WGC 国际正式服 `wg-wgc-win-11220-6639`，安装组件 build 为 `11.22.0.6639`。Steam app `444200`、depot `444202`、manifest `7030987145872185581`、build `26588673` 在仓内 [sample.lock.json](../../tools/wg-assets/sample.lock.json) 保留为未取得的历史参考，状态为 `SAMPLE_UNAVAILABLE`。

### 准备固定工具与样本

准备机可以联网。实际 build 使用本地 Git 对象、已固定的二进制、依赖、资源基线和来源记录。基线须是只读的具体 release，所有 manifest 项均须能读回。将原始记录和补充资料放在与 source.json 同级的私有输入目录，并按[输入契约](../../tools/wg-assets/contracts.schema.json)记录相对路径与 SHA-256。

```bash
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install --only-binary=:all: --require-hashes -r tools/wg-assets/linux-requirements.txt
pin=$(python -c 'import json; print(json.load(open("tools/wg_assets.lock.json"))["upstream"]["commit"])')
git clone --no-checkout https://github.com/fanypcd/WoT-Blitz-Agent.git /inputs/agent
git -C /inputs/agent fetch origin "$pin"
python tools/wg-assets.py prepare --agent-repo /inputs/agent --out /inputs/agent/target/debug
git -C /inputs/agent show "$pin:tools/asset_release.py" > /inputs/asset_release.py
```

工具锁固定脚本、Cargo.lock、Rust/Python 版本、依赖、二进制 SHA-256、语言、规范化 epoch 和应用图标。准备机可用 `--vendor <目录>` 离线编译，或复用经 SHA-256 核对的同一二进制及 `build.json`。正式候选要求已提交的编排器。仓内 Steam 参考锁 `tools/wg-assets/sample.lock.json` 也参与生成器文件哈希与 Git 修改检查。未提交的开发版本可显式传 `--development`，生成物仅可在私有演练源站安装。

WGC 11.22.0.6639 的[独立样本锁](../../tools/wg-assets/samples/wgc-11.22.0.6639.lock.json)固定了 46,721 个 Data 文件的清单摘要、版本文件原文 `11.22.0.30_7407179 release/11.22.0 WOTB_Win7_WGC`、源名册与发布名册的身份。复制[同构建来源示例](../../tools/wg-assets/samples/wgc-11.22.0.6639.source.example.json)到私有输入目录，将 `retrieval.locator` 填为获授权维护者实际可读的不可变快照位置。私下提供冻结 Data 及完整文件清单、WGC 安装记录、锁定的三语补充文本、资源基线和历史对照。

`wg-source-v1` 的 `selection` 须与样本锁相符。Steam 使用保留的 `steam-appmanifest` 和 DepotDownloader 导出的 `steam-depot-files` 记录，核对 app、depot、manifest、build 及逐文件 Steam 摘要。WGC 的 `wgc-game-info` 记录指向安装时的 `game_info.xml`，selection 的 `wgc_build` 为实际安装 build。两个通道都另行记录版本文件原文和解码摘要、全部 Data 文件 SHA-256、名册和覆盖身份。`package.state` 可以是 `not_provided`，`overlays` 为有序空数组。

`retrieval.locator`、`retrieval.acquisition` 和原始凭据留在私有侧。`baseline` 填入 `dataset`、`release`、`manifestSha256`、`contentDigest`。机制三语官方文本作为 `supplements[]`，每条声明 `purpose=mechanic-localization`、`language`（en、ru 或 zh-Hans）、`path`、`sha256` 和 `allowed_fields=["title","description"]`，来源为 WG 的 `https://stufficons.wgcdn.co/localizations/<lang>.yaml`。分发权限有明确记录时才可填 `distribution=approved`，私有演练填 `private`。

WGC 11.22.0.6639 的覆盖策略在锁中逐一列出 16 个教程机器人和 4 个隐藏 TU 变体，所有源条目进入 `source-roster.json`。独立历史对照可通过 `--comparison <目录>` 提供，source 的 `comparison` 固定相应 dataset、release 和 manifest SHA。保留旧版 version、manifest、tank 详情及全部 research 数据。确认过的真实移除逐 ID 填写 `approvedRemovals` 和理由。需要重导个别可视模型时，`visualRefresh` 逐 ID 列举源 Data 内实际使用的纹理相对路径，所有网格与纹理都纳入输入清单。图标、名称、模型及拼装资源的来源可从候选证据回查。

### Agent 入口与候选适配

下表路径相对于锁定的 WoT-Blitz-Agent 提交。每个脚本和依赖文件均从该提交的 Git 对象取出并核对摘要。每次运行使用私有工作目录，原始命令和退出码保存在 `runs/<run_id>/stages/`。

| 步骤 | Agent 入口 | WotbTools 核对或补入的内容 |
|---|---|---|
| 输入与名册 | `tools/extract_vehicles.py --emit-bridge --from-client` | 冻结 Data、来源记录、版本和补充文本，将完整名册与逐 ID 排除表对账 |
| 研究与机制 | `tools/export_research_loadout.py --with-research-graph`、`tools/export_tank_mechanics.py` | 核对模块、科技树、XI 旁路、语言和应用内图标，保存原始 research 清单 |
| 车辆与 PB | `tools/extract_vehicles.py --all`、`tools/emit_vehicle_pb.py` | 核对两份 PB 的 ID 集合、配置和槽位 |
| 封面与 UI | `tools/export_tank_icons.py --all` 和 `--emit-crops`、`tools/export_ui_elements.py --all` | 按上游资源组取输入，核对实际路径、字节与裁剪框，逐图来源见 `evidence/icon-sources.json` |
| 模型和运行时数据 | `tools/export_tank_glb.py` 的 `export_tank`、`wotb-agent update-data --offline`、`dump-tank-data`、`dump-shell-kinds` | 对照源网格、写入指定重导模型，核对详情、缓存和引用 |
| 标准组包 | `scripts/export_asset_pack.py --data … --out … --map-index … --dataset-id …` | 提供正式服版本与全新输出目录，由 Agent 决定文件布局、名称表、图标及模型路径 |
| 清单与打戳 | 同一脚本的 `--refresh-manifest`、`tools/asset_release.py stamp` 和 `verify_dataset(full=True)` | 补齐基线资源和来源后重算，核对文件闭包与候选身份，另存输入、输出和差异证据 |

上游全量命令会重建输出目录。包装器拒绝已存在的目标，并用空地图任务列表跳过重烘焙。固定 release 提供已核验的模型、悬挂和履带，按 Agent 所需的缓存目录暂存。已烘焙地图、变体索引、二维底图、地图封面和声音只有发布态字节，组包后用上游 `tools/pack_incremental.py` 的 `overlay_file` 补入。仅允许替换临时空地图索引，逐文件复核复用摘要，遇到未审核的基线目录即停止。复用记录见 `evidence/reuse.json`。

研究图标随应用分发，包内 `research/meta.json` 按实际随包文件重算。对易变时间使用锁定的 epoch，按稳定顺序序列化 JSON。隔离脚本目录缺少 Git 元数据，最终 manifest 写入已核验的 Agent 提交和编排器修改状态，保留上游生成的文件条目及其他字段。外层 `outputs.manifest.json` 还覆盖候选证据。部署契约测试 `deploy/test-wg-candidate.py` 直接运行锁定的组包与清单命令，覆盖资源路径、旧文件隔离、重复生成、图标错配和发布恢复。

### 取证、生成、校验与差异

以下命令使用已冻结的 WGC 样本和来源示例声明的历史对照。source 未声明 `comparison` 时省略 `--comparison`。构建会在候选证据中记录历史对照的差异。独立 `diff` 会验证对照包的完整性，请使用完整资产包。

```bash
set -euo pipefail
mkdir -p /work
python tools/wg-assets.py build --mode candidate \
  --game-data /inputs/client/Data --source /inputs/source.json \
  --sample-lock tools/wg-assets/samples/wgc-11.22.0.6639.lock.json \
  --tool-lock tools/wg_assets.lock.json --tool-root /inputs/agent \
  --baseline /inputs/baseline-pack --comparison /inputs/comparison-pack \
  --out /work/wg-assets | tee /work/wg-build.jsonl
candidate_dir=$(tail -n 1 /work/wg-build.jsonl | python -c 'import json,sys; print(json.load(sys.stdin)["candidate"])')
candidate=${candidate_dir##*/}
python tools/wg-assets.py verify --candidate "$candidate_dir" \
  --tool-lock tools/wg_assets.lock.json --tool-root /inputs/agent --out /work/verify
python tools/wg-assets.py diff --base /inputs/baseline-pack --target "$candidate_dir" \
  --tool-lock tools/wg_assets.lock.json --tool-root /inputs/agent --out /work/diff
```

每次运行从 stdout 最后一行读取 `wg-assets-result-v1`；详细记录见 `runs/<run_id>/result.json`、`stdout.log` 和 `stderr.log`。新样本取证使用同一 `build` 命令的 `--mode probe`，产生实测值及 `sample.lock.proposed.json`，提议锁保持 unverified。确认原始输入的受控定位、完整身份、名册和取得记录后，冻结锁时保留 identity、identity_sha256、source_proof，清空已解决 blockers，并设 lock_state 为 locked。独立维护者跑完候选后再关联 validation 的工具与报告摘要。缺 Steam 样本返回 10 / SAMPLE_UNAVAILABLE，未锁定样本的 candidate 返回 10 / SAMPLE_NOT_LOCKED。

成功 build 在 `candidates/wg-<recipe 前 32 位>/` 原子落位。release 使用 `wg-<完整 recipe 摘要>`。依次生成完整 research/科技树及 XI 旁路、车辆与 PB、Rust cache/game_data/详情/弹种、闭包检查和资产 manifest。复核 `candidate.json`、`inputs.manifest.json`、`outputs.manifest.json`、`evidence/field-coverage.json`、`diff.md`、`m47-proof.json`、`reuse.json` 和 `protection.json`。原始 exporter meta 留在 runs，稳定副本和随包投影分别校验。两次复跑比较候选 ID、完整 recipe、规范化 manifest 和 reproducible_files；`version.json` 仅忽略首次打戳的 `stamped_at`。

当前锁继续固定 `2fc26b2166115d58d232bdb14da35979d27f40b6`。它已通过 [Agent #90](https://github.com/fanypcd/WoT-Blitz-Agent/pull/90) 合入，与合并提交的 Git tree 一致。实际运行仍按工具锁校验脚本、依赖和二进制。

独立维护者使用 PR 最终提交的干净检出，自行读取交接材料，核对完整输入清单、取得记录、两份基线及工具身份，再执行 `prepare`、`build` 和 `verify`。在 PR 签收时记录所用提交、工具身份、输入清单 SHA-256、`candidate_id`、`pack.manifest_sha256`、`pack.content_digest` 和 `outputs_manifest_sha256`。同时关联 M47 同配置来源与消费者读回、覆盖与字段回归、旧 XI dataset 及隔离恢复的验证记录。逐路径比对输出清单可以定位差异。锁文件中的 `validation` 记录以实际签收为准，私人快照和原始输入留在受控位置。

退出码 2 为参数/schema，10 为来源身份或可用性，11 为格式/必需输入，12 为工具，13 为字段、引用或哈希校验，14 为同 ID 冲突，15 为 I/O，16 为不可比较，70 为内部错误，130 为中断。probe、diff 和失败都返回 `publishable=false`。

### 隔离演练与维护者发布

准备固定的旧正式包与独立超测包，安装 Caddy 2.10.2、curl、GNU coreutils、util-linux/flock。下列命令新建私有临时源站，真实执行安装、HTTP 验证、切默认、步骤间中断与恢复。终端输出演练目录，其中保存 Caddy 日志、发布操作和回读凭据。

```bash
bash deploy/assets/rehearse-wg-candidate.sh "$candidate_dir" \
  /inputs/agent /inputs/previous-pack /inputs/supertest-pack
```

自动任务会在每次申请推广前执行同一脚本的 `--http-only` 分支。它只在隔离源站安装和读取本次候选，不切换默认或注入故障。调用格式为 `bash deploy/assets/rehearse-wg-candidate.sh --http-only "$candidate_dir" /inputs/agent /inputs/previous-pack /work/private-install.json`，最后一个参数是本次私有回执的输出路径。脚本使用受限临时目录并只监听 127.0.0.1。

以下为手工候选命令，自动候选的生产安装须走[受限接收入口](../../docs/operations/wg-assets-automation.md)。发布环境从受控的本仓 checkout 调用工具。先将已获分发授权的候选放在静态伺服树以外的私有目录，配置固定的 `ASSET_RELEASE_TOOL`，然后执行独立安装。安装在已有发布锁下核对全部文件，同盘暂存并在最终资格检查和事务日志落盘后原子落位。相同身份重试保留原 release 和其首次打戳时间，冲突会返回非零。当前默认与既有超测/别名逐项核验。

```bash
export WOTB_ASSET_ROOT=/srv/wotb-assets ASSET_RELEASE_TOOL=/srv/wotb-assets/bin/asset_release.py
bash deploy/assets/dataset.sh install-candidate --candidate "/private/incoming/$candidate" --origin "$ASSET_BASE"
bash deploy/assets/verify.sh "$ASSET_BASE" --dataset "$candidate" --expected-release "$release_id" \
  --expected-manifest-sha256 "$manifest_sha"
```

指定版本的 GET 会校验实际 manifest、车辆/模块/弹种等关键文件和代表性复用资源的 SHA-256，并在首尾复核身份。验收通过后，安装记录位于 `.wg-receipts/`。维护者决定切默认时，提供已回读目标和预期旧默认的完整版本身份。

```bash
bash deploy/assets/dataset.sh default --origin "$ASSET_BASE" --dataset "$candidate" \
  --expected-release "$release_id" --expected-manifest-sha256 "$manifest_sha" \
  --expected-old-dataset "$previous" --expected-old-release "$previous_release" \
  --expected-old-manifest-sha256 "$previous_manifest_sha"
```

回退使用同一命令，将旧正式版作为目标，把当前候选作为预期旧默认。未完成操作保存在 `.wg-operation.json`。使用其中的 operation ID 执行 `dataset.sh recover-candidate --operation <id>`。恢复会核对原始 `current` 链接和发布内容。若安装在 dataset 链接原子替换前中断，恢复会核对临时链接的名称、目标和已有 dataset 记录，然后清理本次安装留下的 `datasets/<候选>.new`。已有临时路径会阻止新的安装，供维护者核对。如果原链接经过别名，恢复后保留该别名，`versions.json.default` 仍公布对应的规范 dataset ID。操作及 HTTP 验证共用同一把锁，进程退出后遗留的记录会阻止后续修改。遇到 `rollback_conflict` 时保留现场及操作记录，由维护者核对实际指针。旧记录若缺少原链接且无法确定别名，也会报告这一冲突。

### 产品验收

启动本地 Vite，把 `WOTB_ASSET_PROXY` 指向隔离 Caddy。在 `frontend/` 运行下列命令。脚本访问坦克百科、详情、配装、科技树和 GLB，使用页面实际的配置解析及特性计算，并切回旧 XI dataset 验证 stock/top 与副武器绑定。可选的最后一个参数为公开基线 dataset ID，须已挂载其 M47 详情、研究数据及模型。

```bash
node scripts/verify-wg-candidate.mjs http://127.0.0.1:5173 \
  "/work/wg-assets/candidates/$candidate/candidate.json" "$supertest_dataset" "$comparison_dataset"
```

## Dataset 版本与版本比较

资产源按游戏版本维护 dataset。当前可选版本、默认版本及超测频道列表统一以[线上目录](https://assets.wotbtools.com/versions.json)为准，超测版本须显式选择。

### 客户端版本比较

Web、桌面和 Android 6.0.1 的版本比较由客户端 Worker 计算。Caddy 提供 `/versions.json`、
`/v/<id>/{version,manifest}.json` 及两侧清单中的静态文件。客户端校验发布身份和所读取文件的 SHA-256。
静态 `/diffs` 保留已生成的相邻版本差异。

退役接口前先发布 Web 前端和包含该 Worker 的桌面版本。桌面端要分两步确认：

1. **新 Preview 可下载**：官网 `https://wotbtools.com/download/windows` 与
   `https://assets.wotbtools.com/windows/preview/x64/download.json` 指向同一包含客户端比较器的
   版本，公开下载、签名和摘要均通过回读。
2. **旧客户端可升级**：0.x Preview 的更新检查只提示版本并打开官网，不会自动下载安装。用一台仍装
   0.9.0 的机器实测「检查更新 → 打开官网 → 手动覆盖安装新版 → 用新版跑一次版本比较」的完整链路。
   官网与指针就绪但用户未手动升级时，旧客户端仍会在接口退役后失去实时版本比较；若按计划退役，
   必须在发布说明中明确告知未手动升级的用户会受影响。

同时回读 `https://wotbtools.com/download/android/version.json` 确认 `minSupportedVersionCode` 已为
`6000000` 或更高。然后按资产源正式部署流程 redeploy Caddy，并清理同一 Compose 项目中退役的
`wotbtools-asset-origin-compare-1`，例如在验证项目名称后用 `docker compose up -d --remove-orphans`。
退役后验证旧比较路由返回 410、原比较容器已退出且静态就绪检查通过。

```sh
python3 scripts/android-release/check_agent_diffs_ready.py https://assets.wotbtools.com 6.0.1
```

### 命名与别名重定向规则

超测目录可同时保留当前规范超测频道和上一版快照（当前为 `11.4.0.138-r5` 与 `11.4.0.138-r5-previous`），各行的公开 ID 与 release 身份均以 `https://assets.wotbtools.com/versions.json` 实时目录为准；更早的 release 目录保留在源站供回退。

为旧超测 release 提供独立可选项时，用硬链接克隆旧 release；克隆中的 `version.json` 必须先解除硬链接再以独立临时文件原子替换（临时文件 + rename/`os.replace`），严禁原地覆盖或截断，以免破坏源 release 的身份文件。新的 `version.json` 的 `dataset_id`/`release` 须与目录一致，注册新 ID 前核对原 release 的 `version.json` 摘要未变，再用 `dataset.sh link` 注册为新的稳定 dataset ID；不得把当前规范 ID 改绑到旧 release。

预览或超测换代时，先使用 `dataset.sh link` 发布并校验新规范 ID，再用 `dataset.sh unlink --dataset <旧 ID> --redirect-to <新 ID>` 将旧路径转为指向最新规范 ID 的同级相对符号链接，使旧书签无缝访问最新数据。既有旧别名也应直接指向最新规范 ID，避免形成多跳别名链；`asset_release.py` 在重建 `versions.json` 时会核查这些路径及对应 release 身份。

`datasets/<id>` 是指向不可变 release 目录的符号链接；`current` 指向默认 dataset（具体默认 ID 见 `versions.json` 的 `default` 字段），旧客户端兼容根路径不受影响。

**部署前提**：`Caddyfile` 是 Stack 的 tracked 配置，dataset 路由随 `asset-origin` 分支发布，合并后须在 Komodo 手动 redeploy Stack 才会生效。验证命令：

```bash
bash deploy/assets/verify.sh https://assets.wotbtools.com
```

该脚本检查 `/versions.json`、默认 dataset 的 `/v/<id>/version.json` 与 `manifest.json`，以及根路径与默认 dataset 的一致性。

公开路径契约：

| 路径 | 含义 |
|---|---|
| `/v/<dataset-id>/...` | 指定游戏版本的 dataset；`web-views/g2/versions.json` 存在时 g2 主绑定由 g2 网关提供冻结快照；`g2.d/*.env` 附加绑定还须对应 `web-views/g2/bindings/<name>` 激活标记存在才交给 g2 网关，否则回退本机数据集；`web-views/g3/versions.json` 与 `web-views/g3/bindings/<name>` 存在时 g3 附加绑定优先接管对应 ID |
| `/versions.json` | dataset 目录（`schema`、`default`、`datasets[]`）；优先返回已发布的最新一代合并目录（g3 优先于 g2），否则回退本机目录（主绑定与根 `/v/<g2 ID>/*` 共用投影启用条件；附加绑定另用各自激活标记） |
| `/v/<dataset-id>/version.json` | 不可变的 release 身份 |
| `/compare/v1/...` | 退役后返回 410 和客户端更新提示，`Cache-Control: no-store` |
| `/diffs/...` | 旧版客户端兼容的静态差异目录 |
| `/android/...` | Android 候选下载产物（APK / VCDIFF） |
| `/...` | 旧客户端兼容入口 = `current`（默认 dataset） |

发布新游戏版本（release 目录已含完整 `version.json` / `manifest.json` 并位于 `releases/<id>` 下）：

```bash
# 在阿里云资产主机执行
bash deploy/assets/dataset.sh link --dataset 11.22.0 --release 20261118-3f9a2c1b
bash deploy/assets/dataset.sh default --dataset 11.22.0        # 可选：切换默认根入口
bash deploy/assets/dataset.sh verify
bash deploy/assets/verify.sh https://assets.wotbtools.com
```

同一游戏版本重建（新 release、dataset ID 不变）：

```bash
bash deploy/assets/dataset.sh link --dataset 11.21.0 --release 20261105-aaaaaaaa
```

回滚使用同样的原子符号链接切换，目录同步记录回滚后的 release：

```bash
bash deploy/assets/dataset.sh rollback --dataset 11.21.0 --release 20261015-bbbbbbbb
```

下线一个 dataset 通道（仅删除符号链接，保留 release 目录供回退；若为当前默认 dataset 则 fail-closed，须先用 `default` 切走）：

```bash
bash deploy/assets/dataset.sh unlink --dataset 11.21.0-t11-preview
```

`dataset.sh` 每次变更均持有 `flock`，追加写入 `release-log.jsonl` 审计日志，通过 `asset_release.py` 重算 `versions.json` 并在返回前运行 `verify`。`asset_release.py` 以 `WoT-Blitz-Agent` 仓库为单一事实源，可按如下方式同步到宿主：

```bash
scp tools/asset_release.py admin@47.101.141.111:/srv/wotb-assets/bin/
```

`versions.json` 响应头使用 `max-age=60`；版本化静态内容保持 `max-age=300`。`g2.env` 主绑定与已激活的 `g2.d/*.env` 附加绑定的数据集在根 `/v/<id>/*` 与 `/web/g2/v/<id>/*` 使用同一网关；g3 以独立索引、pin 和状态目录重复同一机制，`web-views/g3/bindings/<name>` 激活后优先承接根与 `/web/g3` 的对应 ID；投影与 `bindings/<name>` 标记同处不可变状态目录，公开路径 `versions.json` 与 `bindings/<name>` 均为经 `current` 指向状态目录的符号链接并由单次原子切换同时生效；附加绑定只在标记存在时接管，切换前继续读取旧本机数据集；激活后该代缺失时返回 502 或 503，不能由同名本地数据集接管。

## 内容寻址对象库（空间去重）

`objects/<sha[:2]>/<sha256>` 保存每份唯一内容；每个 release 目录树都是这些对象的**硬链接**集合。Caddy 仍按普通静态文件伺服 `/srv/wotb-assets/current` 与 `/v/<id>/...`，URL 与 ETag 语义不变。

从 Agent 仓库同步对象库工具：

```bash
scp tools/asset_store.py admin@47.101.141.111:/srv/wotb-assets/bin/
```

存量 release 一次性导入对象库（对外内容不变）：

```bash
python3 bin/asset_store.py import --pack releases/<current> --objects objects
python3 bin/asset_store.py adopt --releases releases --objects objects --dry-run
python3 bin/asset_store.py adopt --releases releases --objects objects
python3 bin/asset_store.py stats --objects objects --releases releases
python3 bin/asset_store.py verify --objects objects --releases releases --links
```

新 release 支持两种入库方式：

- 沿用 `cp -al` + 断链覆盖 + `--refresh-manifest` 流程，并在 `dataset.sh link` 之前执行 `asset_store.py adopt --releases releases/<new> --objects objects`；或
- 对象原生方式：将新 `manifest.json` 与变更文件上传到 `incoming-<batch>/`，再执行：
  ```bash
  python3 bin/asset_store.py import --manifest incoming/manifest.json \
      --files incoming --objects objects
  python3 bin/asset_store.py materialize --manifest incoming/manifest.json \
      --objects objects --out releases/<new> --metadata incoming
  ```
  最后运行 `dataset.sh link --dataset <id> --release <new>`。

清理旧 release 与 `incoming-*` 后可执行 `asset_store.py gc --objects objects --releases releases`（先加 `--dry-run` 预演）。GC 仅回收「无任何保留 release manifest 引用**且** `st_nlink == 1`」的对象。`objects` 与 `releases` 必须位于同一文件系统；宿主备份必须保留硬链接（`rsync -aH`），否则对象库会膨胀回逻辑总大小。完整契约见 Agent 仓库 `docs/asset-store.md`。

## Caddy 镜像预载

大陆资产宿主无法稳定直连 Docker Hub，因此 `wotbtools-asset-origin` Stack 保持 `auto_pull = false`。`deploy/assets/compose.yaml` 固定使用以下镜像。

- `caddy:2.10.2-alpine`（`caddy` 静态与反代服务）

在首次部署前、宿主重建后或镜像 tag 变更时，从一台可稳定访问 Docker Hub 的可信主机预拉取精确的 `linux/amd64` 镜像并带外导入。

在源主机拉取并导出：

```bash
docker pull --platform linux/amd64 caddy:2.10.2-alpine

CADDY_IMAGE_ID="$(docker image inspect caddy:2.10.2-alpine --format '{{.Id}}')"
printf 'caddy=%s\n' "$CADDY_IMAGE_ID"

docker save caddy:2.10.2-alpine -o /tmp/caddy-2.10.2-alpine-amd64.tar
sha256sum /tmp/caddy-2.10.2-alpine-amd64.tar
```

将 tar 归档带外传输至 `ali-sh-asset-01`，加载前先在两端核对 `sha256sum`，再在阿里云宿主导入并核对镜像 ID 与架构。

```bash
sha256sum /tmp/caddy-2.10.2-alpine-amd64.tar
docker load -i /tmp/caddy-2.10.2-alpine-amd64.tar

docker image inspect caddy:2.10.2-alpine \
  --format 'IMAGE=caddy:2.10.2-alpine ID={{.Id}} OS={{.Os}} ARCH={{.Architecture}}'
```

目标端的镜像 ID 必须与源端 `CADDY_IMAGE_ID` 一致，且报告 `OS=linux`、`ARCH=amd64`。核对后在 Komodo 手动部署 Stack，并删除临时 tar 文件。宿主无法直连 Docker Hub 时使用预载镜像。

## 首次部署与重建流程

1. 合并已评审的 GitHub 变更（Server / Stack 声明与资产传输 workflow）。
2. 确认 **Asset Origin Source Mirror**（`.github/workflows/asset-origin.yml`）运行通过，证明 Gitee `refs/heads/asset-origin` 等于触发的评审 GitHub SHA（账号级自动同步、共享 Gitee `main` 或口头检查均不作为依据；若冻结 SHA 已不是最新 `main`，workflow 会 fail-closed 且不改分支，需在最新 `main` 上重新 dispatch）。
3. 在 ResourceSync `wotbtools-main` 中审查待处理差异：确认按名称收编既有 `ali-sh-asset-01` Server 与 `wotbtools-asset-origin` Stack，`address` 保持为空且不引入 `:8120` 入站配置。
4. 人工点击 Apply ResourceSync 差异；因 `deploy = false`，该步骤不会触发 Stack 部署。
5. 将资产包放至 `/srv/wotb-assets/releases/<pack-id>`，校验 `manifest.json`，再执行 `dataset.sh link --dataset <id> --release <pack-id> --default` 建立 dataset 链接与 `current` 默认入口。
6. 按上文「Caddy 镜像预载」预载并核验 `caddy:2.10.2-alpine` 的镜像 ID 和 `linux/amd64` 架构。
7. 确认阿里云防火墙放行公网 TCP 80/443，严禁开放 Periphery `:8120`。
8. 将 `assets.wotbtools.com` DNS 指向该服务器以签发 TLS 证书，随后在 Komodo UI 显式部署 `wotbtools-asset-origin` Stack。
9. 运行 `bash deploy/assets/verify.sh https://assets.wotbtools.com` 核验公网资产路由。
10. 修改主 Frontend 与 TX2 replica workflow 中的 `ASSET_BASE_URL` 前，先使用 `?assets=https://assets.wotbtools.com` 对 Web 客户端做灰度验证。
11. Web 与新版 Android 统一使用 `https://assets.wotbtools.com`。Android 保留本机 `/agent-assets` 路由，由 `AgentAssetProxy` 直连该 origin；旧 APK 仍使用编译期 COS origin，COS 桶、对象与 TX 网关 `/agent-assets/*` 反代继续保留供旧版客户端与临时回滚使用。

## Caddy 配置与重新部署契约

`Caddyfile` 在 Komodo Stack 中被声明为 `caddy` 服务的 tracked config 依赖（`requires = "redeploy"`），且 Stack 部署额外传入 `--force-recreate`，确保仅改 `Caddyfile`（如 CORS 或缓存策略调整）时不会出现「部署报绿但旧 Caddy 进程仍在内存运行」的假成功。Caddy admin API 保持关闭（`admin off`）。

## 缓存与 CORS 契约

当前资产文件名尚未内容寻址，Caddy 因此采用短复验 TTL 而非 `immutable`。版本化 dataset（`/v/<id>/...`）按 release 不可变，但文件名同样未内容寻址，故沿用 300s TTL（`public, max-age=300, must-revalidate`）；`versions.json` 与 `/diffs/index.json` 使用 60s（`public, max-age=60, must-revalidate`），使发布与回滚尽快可见；`/compare/v1/*` 固定 `Cache-Control: no-store`；`/android/*` 合法 APK/VCDIFF 的 200/206/304 响应返回 `public, max-age=31536000, immutable`，4xx/5xx 返回 `no-store`。

`/diffs/` 由宿主的 `/srv/wotb-assets/diffs/` 提供，版本对目录独立于默认 dataset 并沿用 300s 复验策略；发布时先写入含两端 release ID 的版本对目录，校验后再原子更新索引。

浏览器 CORS 仅反射 `https://wotbtools.com` 与 `https://www.wotbtools.com`。所有可缓存响应均无条件附加 `Vary: Origin`，防止共享缓存把无 `Origin` 的响应复用给允许的浏览器请求。`*.json` 响应按 `Accept-Encoding` 协商 zstd/gzip，并显式附加 `Vary: Accept-Encoding`（未压缩的 identity 表示同样携带），避免共享缓存把无压缩响应复用给支持压缩的客户端；固定镜像的 identity/gzip/zstd 头与解压后字节一致性由 `test-json-compression.sh` 验证。Range 与条件请求由 Caddy 静态文件服务器原生处理；CI 使用真实 Caddy 容器执行请求级验证，`verify.sh` 以有界网络超时检查公网可见行为。

根路径及各代 Web 资产路由都在读取目录或转发对象前处理允许来源的 CORS 预检，用于带 Range 或条件请求头的跨域读。生产回读同时运行根路径和现行 Web 路径的 `verify.sh`。
