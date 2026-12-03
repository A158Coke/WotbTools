# Alibaba Shanghai asset origin

This directory declares the Komodo-managed static origin for Agent 3D assets and the candidate Android download replica.
It does **not** cut production traffic over by itself.

## Runtime ownership

- Komodo Server: `ali-sh-asset-01` (already exists; ResourceSync adopts it by name)
- Stack: `wotbtools-asset-origin`
- Public name: `assets.wotbtools.com`
- Compose source: GitHub is review authority; Gitee is transport for the mainland worker.
- Stack source ref: `branch = "asset-origin"`. This asset-owned Gitee branch is moved
  **only** by `.github/workflows/asset-origin.yml`; the Frontend/Business API mirrors
  can never change what this Stack deploys.
- Source mirror gate: `.github/workflows/asset-origin.yml` checks out the triggering
  GitHub `main` event SHA, publishes that frozen commit to the derived GitHub
  `asset-origin` pointer branch and then to the matching Gitee `asset-origin`
  transport branch, and requires `refs/heads/asset-origin` on Gitee to equal the same
  SHA. It never writes shared Gitee `main`, and it fails closed without pushing when
  the frozen SHA is no longer the exact current GitHub `main`.
- Why the GitHub pointer branch exists: the Frontend/Business API production mirrors
  run a pinned `Yikun/hub-mirror-action` that force-pushes **every** GitHub branch to
  Gitee as `refs/remotes/origin/*:refs/heads/*` with `--tags --prune`. A Gitee-only
  `asset-origin` branch would be deleted by the next application mirror. Publishing
  the same frozen SHA to the GitHub `asset-origin` branch makes it part of the mirrored
  source set, so those mirrors carry the verified SHA instead of pruning it. The
  shared `production-gitee-mirror` concurrency group serializes this job with both
  mirror jobs, so the pair is never updated concurrently.
- Periphery: the Alibaba agent is **manually** bootstrapped and manually
  lifecycle-managed today (see below); it is not part of `komodo-periphery.yml`.
- Payload: host state under `/srv/wotb-assets`, mounted read-only into Caddy.

WoT-Blitz-Agent owns the game parsers, protobuf encoders and asset-release format. WotbTools
orchestrates the international WGC vehicle build, validates the resulting pack and serves it by dataset.

## WG 车辆资产候选

使用 Linux x86_64、Python 3.12、Git 和锁定的 Rust 工具链。操作入口是 `tools/wg-assets.py`。build 读取完整、已解包的 Windows `Data/`，支持取证 probe 和严格校验后的 candidate。Steam 首样固定为 app `444200`、depot `444202`、manifest `7030987145872185581`、build `26588673`。仓内 [sample.lock.json](../../tools/wg-assets/sample.lock.json) 标记该首样尚未取得。WGC 国际正式服使用独立的 source 和样本锁。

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

WGC 11.22.0.6639 的[独立样本锁](../../tools/wg-assets/samples/wgc-11.22.0.6639.lock.json)固定了 46,721 个 Data 文件的清单摘要、源版本与两份名册身份。复制[同构建来源示例](../../tools/wg-assets/samples/wgc-11.22.0.6639.source.example.json)到私有输入目录，填入可读回的位置，并提供示例指定的安装记录、补充文本、资源与历史对照。指定 Steam manifest 的匿名请求没有取得 app 444200 的许可。维护者可提供有权访问的历史快照和清单，继续该首样的取证。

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

```bash
args=(--game-data /inputs/client/Data --source /inputs/source.json
      --sample-lock /inputs/sample.lock.json --tool-lock tools/wg_assets.lock.json
      --tool-root /inputs/agent --baseline /inputs/baseline-pack --out /work/wg-assets)
# source 声明独立 comparison 时，解开下一行注释并指定相同的历史包。
# args+=(--comparison /inputs/comparison-pack)
python tools/wg-assets.py build --mode probe "${args[@]}"
# 核验取得记录、逐文件摘要、版本、完整名册和排除理由后，维护者冻结私有样本锁。
python tools/wg-assets.py build --mode candidate "${args[@]}"
python tools/wg-assets.py verify --candidate "/work/wg-assets/candidates/$candidate" \
  --tool-lock tools/wg_assets.lock.json --tool-root /inputs/agent --out /work/verify
python tools/wg-assets.py diff --base /inputs/baseline-pack --target "/work/wg-assets/candidates/$candidate" \
  --tool-lock tools/wg_assets.lock.json --tool-root /inputs/agent --out /work/diff
```

每次运行从 stdout 最后一行读取 `wg-assets-result-v1`；详细记录见 `runs/<run_id>/result.json`、`stdout.log` 和 `stderr.log`。probe 产生实测值及 `sample.lock.proposed.json`，提议锁保持 unverified。确认原始输入的受控定位、完整身份、名册和取得记录后，冻结锁时保留 identity、identity_sha256、source_proof，清空已解决 blockers，并设 lock_state 为 locked。独立维护者跑完候选后再关联 validation 的工具与报告摘要。缺 Steam 样本返回 10 / SAMPLE_UNAVAILABLE，未锁定样本的 candidate 返回 10 / SAMPLE_NOT_LOCKED。

成功 build 在 `candidates/wg-<recipe 前 32 位>/` 原子落位。release 使用 `wg-<完整 recipe 摘要>`。依次生成完整 research/科技树及 XI 旁路、车辆与 PB、Rust cache/game_data/详情/弹种、闭包检查和资产 manifest。复核 `candidate.json`、`inputs.manifest.json`、`outputs.manifest.json`、`evidence/field-coverage.json`、`diff.md`、`m47-proof.json`、`reuse.json` 和 `protection.json`。原始 exporter meta 留在 runs，稳定副本和随包投影分别校验。两次复跑比较候选 ID、完整 recipe、规范化 manifest 和 reproducible_files；`version.json` 仅忽略首次打戳的 `stamped_at`。

当前锁使用 [Agent #90](https://github.com/fanypcd/WoT-Blitz-Agent/pull/90) 的联调提交。待上游批准最终版本后，更新提交、脚本和二进制摘要，重新验证消费契约。另一位维护者须在干净检出中使用同一 WotbTools 提交、同一授权样本锁、补充资料及两份基线，重新 prepare、build、verify 并记录身份与结果。签收时逐项比对 `candidate_id`、`pack.manifest_sha256`、`pack.content_digest` 和 `outputs_manifest_sha256`，有差异时按输出清单逐路径定位。Steam 首样保持 `SAMPLE_UNAVAILABLE`，取得指定样本或维护者明确批准替代样本后再单独验收。

退出码 2 为参数/schema，10 为来源身份或可用性，11 为格式/必需输入，12 为工具，13 为字段、引用或哈希校验，14 为同 ID 冲突，15 为 I/O，16 为不可比较，70 为内部错误，130 为中断。probe、diff 和失败都返回 `publishable=false`。

### 隔离演练与维护者发布

准备固定的旧正式包与独立超测包，安装 Caddy 2.10.2、curl、GNU coreutils、util-linux/flock。下列命令新建私有临时源站，真实执行安装、HTTP 验证、切默认、步骤间中断与恢复。终端输出演练目录，其中保存 Caddy 日志、发布操作和回读凭据。

```bash
bash deploy/assets/rehearse-wg-candidate.sh "/work/candidates/$candidate" \
  /inputs/agent /inputs/previous-pack /inputs/supertest-pack
```

发布环境从受控的本仓 checkout 调用工具。先将已获分发授权的候选放在静态伺服树以外的私有目录，配置固定的 `ASSET_RELEASE_TOOL`，然后执行独立安装。安装在已有发布锁下核对全部文件，同盘暂存并原子落位。相同身份重试保留原 release 和其首次打戳时间，冲突会返回非零。当前默认与既有超测/别名逐项核验。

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

回退使用同一命令，将旧正式版作为目标，把当前候选作为预期旧默认。未完成操作保存在 `.wg-operation.json`。使用其中的 operation ID 执行 `dataset.sh recover-candidate --operation <id>`。恢复会核对原始 `current` 链接和发布内容。如果原链接经过别名，恢复后保留该别名，`versions.json.default` 仍公布对应的规范 dataset ID。操作及 HTTP 验证共用同一把锁，进程退出后遗留的记录会阻止后续修改。遇到 `rollback_conflict` 时保留现场及操作记录，由维护者核对实际指针。旧记录若缺少原链接且无法确定别名，也会报告这一冲突。

### 产品验收

启动本地 Vite，把 `WOTB_ASSET_PROXY` 指向隔离 Caddy。在 `frontend/` 运行下列命令。脚本访问坦克百科、详情、配装、科技树和 GLB，使用页面实际的配置解析及特性计算，并切回旧 XI dataset 验证 stock/top 与副武器绑定。可选的最后一个参数为公开基线 dataset ID，须已挂载其 M47 详情、研究数据及模型。

```bash
node scripts/verify-wg-candidate.mjs http://127.0.0.1:5173 \
  "/work/wg-assets/candidates/$candidate/candidate.json" "$supertest_dataset" "$comparison_dataset"
```

## Manual Periphery boundary (intentional, deferred)

`ali-sh-asset-01` was onboarded by hand before this Stack was declared, and its
outbound Periphery agent is already connected and healthy. This PR deliberately does
**not** manage that agent's lifecycle:

- no Alibaba Periphery target profile, adoption script, lifecycle SSH secret, or reusable Periphery
  workflow exists in this repository;
- ResourceSync only declares the existing Komodo Server (`address = ""`,
  `enabled = true`, outbound only, no inbound `:8120`), which means "Komodo knows
  this Server", not "GitHub Actions manages its process";
- a host rebuild, a Periphery upgrade, or a manual restart remains a manual
  operation outside this repository for now.

Automating the Alibaba/mainland Periphery lifecycle becomes worthwhile only when one
of these happens: the host is rebuilt, a Periphery upgrade becomes necessary, a
second mainland worker is added, or manual lifecycle management becomes an actual
operational pain point. That future work would add its own reviewed target profile,
lifecycle automation, and (if a second host-local mutation owner exists) a shared
host lock — none of which is part of this PR.

## Host layout

Publish immutable releases and switch the `current` symlink only after the new
release is complete:

```text
/srv/wotb-assets/
  bin/asset_release.py                 # copied from WoT-Blitz-Agent tools/
  bin/asset_store.py                   # content-addressed store tool
  objects/
    <sha[:2]>/<sha256>                 # unique content, one inode per blob
  releases/
    <release-id>/                      # immutable; files are hardlinks to objects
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
  versions.json                        # generated catalog (frontend selector source)
  release-log.jsonl                    # append-only audit
  .publish.lock
```

Keep the current release plus at least one previous release while the migration is
being proven. Do not overwrite the live tree in place. Initial payload upload remains
manual; Git tracks configuration, not the multi-GB asset pack.

## Android candidate download origin

After redeployment the Caddy Stack can serve versioned APKs and content-addressed VCDIFF files under
`https://assets.wotbtools.com/android/`. Provision the following host state
before redeploying the reviewed Stack revision through Komodo. Only the
`android/` directory is bind-mounted into Caddy, read-only.

| Host path under `/srv/wotb-downloads` | Owner and use |
|---|---|
| `android/` | Installer-owned public regular files, readable by Caddy. Restrict writes to the installer. |
| `incoming/` | Private installer scratch (0700), on the same filesystem as `android/` for atomic hard-link creation. |
| `.install.lock` | Pre-created regular file shared by all writers and retention jobs. Keep its inode stable. |

Confirm the upload identity, transport, free space and permissions with the
host operator. Keep the source upload in a private directory for the duration
of the command. Allow space for a verified scratch copy in addition to the
upload. The installed name links to the same inode as the scratch copy. Use the name, size and SHA-256 from the original signed
release and matching staging evidence. A historical backfill needs the
original bytes and a verified record for that version.

Run the installer on the origin. Run the verifier from an external Linux host.

```bash
bash deploy/assets/install-android-download.sh "$upload" "$name" "$size" "$sha256"
bash deploy/assets/verify-android-download.sh \
  "https://assets.wotbtools.com/android/$name" "$size" "$sha256"
```

The first command checks its private copy under the host lock and installs
it atomically. An exact retry succeeds. A conflicting destination requires
investigation and retains the original bytes. The second command records
the actual size and SHA of a full direct GET, checks immutable caching and
compares a resumed range against that download. Run the existing
`bash deploy/assets/verify.sh` to check the Agent routes after redeployment.

For Stage and Repair, install the reviewed script as a root-owned executable
at `/usr/local/libexec/install-android-download` on the origin. Configure a
dedicated unprivileged SSH account with write access to the two directories
and read access to the lock. Keep its SSH configuration and the installer
outside the account's write permissions. Pin its release key to this entry
in the server-managed authorized keys file:

```text
restrict,command="/usr/local/libexec/install-android-download --receive" ssh-ed25519 <runner-public-key>
```

Set repository Actions secrets `ANDROID_DOWNLOAD_SSH_HOST`,
`ANDROID_DOWNLOAD_SSH_USER`, and `ANDROID_DOWNLOAD_SSH_KEY` for this
account. Set the Actions variable `ANDROID_DOWNLOAD_SSH_HOST_PUBLIC_KEY` to
the independently verified server key (`ssh-ed25519 <base64>`) and optionally
`ANDROID_DOWNLOAD_SSH_PORT` (default 22). The receiver reads one artifact
from stdin, checks its declared size and digest, and uses the same locked
installation path as local backfill. An SSH disconnect can follow a successful
installation. Retry with identical bytes and verify the public URL.

Record object identity, run, timestamp, host, and results in the migration
inventory. Stage and Repair require the candidate reads to succeed. Publish
rechecks both public paths for every staged object before announcing a new
version. The stable URL still redirects to Tsinghua. Verify the rollback
replica and record the production capacity and cost decision before cutover.

To check the rollback source independently of the TX route, run the verifier
with `--replica tsinghua "$name" "$size" "$sha256"`. For an approved canary
or an isolated cutover rehearsal, `--replica stable-aliyun "$name" "$size" "$sha256"`
requires one no-store 302 to the exact Aliyun object, followed by immutable
responses and matching full and resumed bytes. The dual-write release jobs
continue to check the current stable-to-Tsinghua route with `--replica stable`.
On 2026-11-27 the 5.7.2 APK (210,171,637 bytes) passed direct Aliyun and
Tsinghua full GET and Range checks against its staged SHA-256. The live
stable URL still redirected to Tsinghua. The single-object cutover and
rollback were exercised on a loopback Caddy gateway with the real public
replicas. Production GO and Android device acceptance remain open on #801.

## Dataset versions

资产 origin 按游戏版本维护 dataset。可选版本与默认版本以 [线上目录](https://assets.wotbtools.com/versions.json) 为准。超测版本须显式选择。

### 即时版本比较

`/compare/v1/<from>/<fromRelease>/<to>/<toRelease>/summary.json` 由 Compose 的 `compare`
服务处理，逐车与逐图使用同前缀的 `tanks/<id>.json`、`maps/<id>.json`。服务读取同一个
`/srv/wotb-assets/versions.json` 和 `datasets/<id>/{version,manifest}.json`。已发布版本同时提供首页版本变更入口的默认对比。发布一个新 dataset
后，目录内的版本可直接比较。已有 `/diffs` 路由继续服务旧版客户端。

从本次采用的 WoT-Blitz-Agent 源代码打包比较器，归档内保留以下相对路径。

```sh
tar -czf version-compare.tar.gz map_index.json tools/asset_release.py tools/version_diff.py tools/serve_version_compare.py
```

在资产主机将归档解到新的 `/srv/wotb-compare/releases/<code-id>`，确认 UID 65534 对归档内容和
已发布资产有读取权限，然后将 `/srv/wotb-compare/current` 原子切换到新代码目录。用本目录
`docker compose up -d compare caddy` 创建或更新服务，后续更换代码目录后用
`docker compose up -d --force-recreate compare` 挂载新代码版本。`compare` 只在 Compose 网络内监听，
公开请求由 Caddy 处理。保留上一个代码目录给回滚。

部署后在 WotbTools 应用仓根目录对公网运行 Android 就绪检查，`5.9.0` 起检查在线摘要和两端发布身份。

```sh
python3 scripts/android-release/check_agent_diffs_ready.py https://assets.wotbtools.com 5.9.0
```

超测目录只列最新一项「超测服 11.4.0.138」。其公开 ID 为 `11.4.0.138-r5`，release 为 `t11r3-20261113-r6`，保留了 8 张 XI 车辆新图。原先的 `11.4.0.130` 和 `11.4.0.138` 现在都是该公开 ID 的同级相对符号链接，旧书签也能访问最新数据。目录按规范 ID 生成，历史 release 留在源站供回退。

预览换代时先用 `dataset.sh link` 发布并校验新路径，再用 `dataset.sh unlink --dataset <旧 ID> --redirect-to <新 ID>` 让旧路径指向新数据。已有别名也应直接指向最新规范 ID，避免别名链。新版 `asset_release.py` 会在生成目录时核查这些路径及对应 release 的身份。

`datasets/<id>` 是指向不可变 release 的符号链接；`current` 指向默认 dataset
（`11.21.0`），旧客户端兼容入口不受影响。

**部署前提**：`Caddyfile` 是 Stack 的 tracked 配置，dataset 路由随 `asset-origin`
指针分支发布；合并后必须 redeploy Stack 才生效。验证：

```bash
bash deploy/assets/verify.sh https://assets.wotbtools.com
```

该脚本检查 `/versions.json`、默认 dataset 的 `/v/<id>/version.json` 与 manifest，
以及根路径与默认 dataset 的一致性。

公开路径：

| 路径 | 含义 |
|---|---|
| `/v/<dataset-id>/...` | 指定游戏版本的 dataset |
| `/versions.json` | dataset 目录（`schema`、`default`、`datasets[]`） |
| `/v/<dataset-id>/version.json` | 不可变的 release 身份 |
| `/...` | 旧客户端兼容入口 = `current`（默认 dataset） |

发布新游戏版本（release 目录已按 `version.json`/`manifest.json` 备好在
`releases/<id>` 下）：

```bash
# 在 Alibaba 主机执行
bash deploy/assets/dataset.sh link --dataset 11.22.0 --release 20261118-3f9a2c1b
bash deploy/assets/dataset.sh default --dataset 11.22.0        # optional: move legacy root
bash deploy/assets/dataset.sh verify
bash deploy/assets/verify.sh https://assets.wotbtools.com
```

同一游戏版本重建（新 release、dataset id 不变）：

```bash
bash deploy/assets/dataset.sh link --dataset 11.21.0 --release 20261105-aaaaaaaa
```

回滚 = 同样的原子符号链接切换；catalog 记录旧 release：

```bash
bash deploy/assets/dataset.sh rollback --dataset 11.21.0 --release 20261015-bbbbbbbb
```

下线一个 dataset 通道（只删符号链接；release 目录保留回滚；若该 dataset 是当前
默认则 fail-closed，先 `default` 切走）：

```bash
bash deploy/assets/dataset.sh unlink --dataset 11.21.0-t11-preview
```

`dataset.sh` 的每次变更都持 `flock`，追加 `release-log.jsonl` 审计，经
`asset_release.py` 重算 `versions.json` 并在返回前跑 `verify`。
`asset_release.py` 是唯一事实源；从 Agent 仓复制：

```bash
scp tools/asset_release.py admin@47.101.141.111:/srv/wotb-assets/bin/
```

`versions.json` 用 `max-age=60`；版本化内容保持 `max-age=300`。

## 内容寻址对象库（空间去重）

`objects/<sha[:2]>/<sha256>` 保存每份唯一内容；每个 release 树都是这些对象的
**硬链接**集合。Caddy 仍按普通静态文件伺服 `/srv/wotb-assets/current` 与
`/v/<id>/...`，URL/ETag 语义不变。

从 Agent 仓复制工具：

```bash
scp tools/asset_store.py admin@47.101.141.111:/srv/wotb-assets/bin/
```

存量迁移（一次性，内容不变）：

```bash
python3 bin/asset_store.py import --pack releases/<current> --objects objects
python3 bin/asset_store.py adopt --releases releases --objects objects --dry-run
python3 bin/asset_store.py adopt --releases releases --objects objects
python3 bin/asset_store.py stats --objects objects --releases releases
python3 bin/asset_store.py verify --objects objects --releases releases --links
```

新 release 两种入库存放方式：

- 沿用 `cp -al` + 断链覆盖 + `--refresh-manifest` 流程，再在 `dataset.sh link`
  之前跑 `asset_store.py adopt --releases releases/<new> --objects objects`；或
- 对象原生：把新 `manifest.json` + 变更文件传到 `incoming-<batch>/`，然后
  ```bash
  python3 bin/asset_store.py import --manifest incoming/manifest.json \
      --files incoming --objects objects
  python3 bin/asset_store.py materialize --manifest incoming/manifest.json \
      --objects objects --out releases/<new> --metadata incoming
  ```
  最后 `dataset.sh link --dataset <id> --release <new>`。

清理旧 release 与 `incoming-*` 之后跑
`asset_store.py gc --objects objects --releases releases`（先 `--dry-run`）。GC 只删
「无保留 release manifest 引用 **且** `st_nlink == 1`」的对象。`objects` 与
`releases` 必须同文件系统；备份必须保留硬链接（`rsync -aH`），否则对象库会膨胀回
逻辑总量。完整契约见 Agent 仓 `docs/asset-store.md`。

## Caddy image preload contract

The mainland asset host does not reliably reach Docker Hub, so the Stack keeps
`auto_pull = false`. Before the first deploy, after a host rebuild, or whenever the
pinned Caddy tag changes, preload the exact Linux/amd64 image from a trusted host that
can reach the registry.

On the source host:

```bash
docker pull --platform linux/amd64 caddy:2.10.2-alpine
SOURCE_IMAGE_ID="$(docker image inspect caddy:2.10.2-alpine --format '{{.Id}}')"
docker save caddy:2.10.2-alpine -o /tmp/caddy-2.10.2-alpine-amd64.tar
sha256sum /tmp/caddy-2.10.2-alpine-amd64.tar
```

Transfer the archive to `ali-sh-asset-01` out of band. Compare the archive SHA256 on
both ends before loading it. Then on Alibaba:

```bash
sha256sum /tmp/caddy-2.10.2-alpine-amd64.tar
docker load -i /tmp/caddy-2.10.2-alpine-amd64.tar
docker image inspect caddy:2.10.2-alpine \
  --format 'ID={{.Id}} OS={{.Os}} ARCH={{.Architecture}}'
```

The destination image ID must equal `SOURCE_IMAGE_ID`, and the inspection must report
`OS=linux` and `ARCH=amd64`. Only then run the manual Komodo Stack Deploy. Delete the
temporary tar after the destination verification succeeds. Do not use Komodo **Pull
Images** on this host unless Docker Hub reachability has been deliberately restored.

## First rollout

1. Merge the reviewed GitHub change (Server + Stack declarations and the asset
   transport workflow).
2. Require **Asset Origin Source Mirror** to pass. Its exact-SHA push and bounded
   verification prove Gitee `refs/heads/asset-origin` contains the triggering
   reviewed GitHub commit; an account-level mirror, shared Gitee `main`, or
   informal/manual freshness check is not sufficient. A run whose frozen SHA is no
   longer exact current GitHub `main` fails closed without touching its transport
   ref — re-dispatch it on the new exact `main`.
3. In ResourceSync `wotbtools-main`, review the pending diff. The existing
   `ali-sh-asset-01` Server and `wotbtools-asset-origin` Stack must be adopted by
   name; `address` stays empty and no inbound Periphery `:8120` is introduced.
4. Apply the ResourceSync diff by hand. This must not deploy the Stack
   (`deploy = false`).
5. 将资产包放到 `/srv/wotb-assets/releases/<pack-id>`，校验 `manifest.json`，然后
   `dataset.sh link --dataset <id> --release <pack-id> --default`（首次发布还没有
   `current`，必须用 `--default` 同时建立 dataset 链接与默认入口；从旧
   `current -> releases/<pack-id>` 布局迁移时同理，见「Dataset versions」）。
   `current` 最终必须指向默认 dataset，而不是原始 release 目录。
6. Preload and verify `caddy:2.10.2-alpine` using the image preload contract above.
7. Ensure the Alibaba firewall allows public TCP 80/443. Do not expose Periphery
   `:8120`.
8. Point `assets.wotbtools.com` at the server when ready for certificate issuance,
   then explicitly deploy the Stack in Komodo (the only Stack mutation owner).
9. Run `bash deploy/assets/verify.sh https://assets.wotbtools.com`.
10. 修改主 Frontend 与 TX2 replica workflow 中的 tracked `ASSET_BASE_URL` 前，先用
    `?assets=https://assets.wotbtools.com` 对 Web 客户端做 canary。
11. Web 与新 Android 版本统一使用 `https://assets.wotbtools.com`。Android 保留本机
    `/agent-assets` 路由，由 `AgentAssetProxy` 直连该 origin；旧 APK 仍使用编译时 COS
    origin，COS 桶、对象与旧 gateway `/agent-assets` 反代继续保留，供 legacy 客户端和临时回滚使用。

## Caddy config/redeploy contract

`Caddyfile` is a tracked Komodo Stack config dependency with `requires = "redeploy"`
for the `caddy` service. Full/manual Stack deploys also pass `--force-recreate`, so a
Caddyfile-only CORS/cache change cannot report a successful deploy while the old
Caddy process remains in memory. The Caddy admin API stays disabled.

## Cache/CORS contract

当前文件名未内容寻址，Caddy 因此用短复验 TTL 而非 `immutable`。版本化 dataset
（`/v/<id>/...`）按 release 不可变，但文件名仍未内容寻址，故保持同一 300s TTL；
`versions.json` 和 `/diffs/index.json` 用 60s，让发布和回滚尽快可见。
`/diffs/` 由主机的 `/srv/wotb-assets/diffs/` 提供，版本对目录独立于默认数据集，
沿用 300s 的重新验证策略。发布时先写入带两端 release ID 的版本对目录，校验后再原子更新索引。
浏览器 CORS 只反映
`https://wotbtools.com` 与 `https://www.wotbtools.com`。可缓存响应无条件带
`Vary: Origin`，防止共享缓存把无 Origin 的表示复用给允许的浏览器请求。Range 与
条件请求由 Caddy 静态文件服务器处理；CI 以请求级真实 Caddy 镜像演练，
`verify.sh` 以有界网络超时检查对外可见行为。
