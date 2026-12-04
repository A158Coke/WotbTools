# 阿里云上海资产源

本目录声明由 Komodo 托管的静态资产与即时版本比较源站，负责承载 Agent 3D 资产、版本比较服务以及 Android 候选下载副本。本目录本身不自动切换客户端生产流量。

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
- 资产数据：宿主状态位于 `/srv/wotb-assets`，以只读方式挂载进 Caddy 与 `compare` 容器。

游戏资产包由上游 `WoT-Blitz-Agent` 生成；本仓库不拥有也不构建游戏原始资产。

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

## Dataset 版本与版本比较

资产源按游戏版本维护 dataset。当前可选版本、默认版本及超测频道列表统一以[线上目录](https://assets.wotbtools.com/versions.json)为准，超测版本须显式选择。

### 即时版本比较

`/compare/v1/<from>/<fromRelease>/<to>/<toRelease>/summary.json` 由 Compose 中的 `compare` 服务处理，逐车与逐图详情使用同前缀的 `tanks/<id>.json` 与 `maps/<id>.json`。服务读取与静态资产相同的 `/srv/wotb-assets/versions.json` 及 `datasets/<id>/{version,manifest}.json`。新 dataset 发布后，目录内的版本即可直接即时对比；既有 `/diffs` 静态路由继续兼容旧版客户端。

从当前采用的 `WoT-Blitz-Agent` 源代码打包比较器，归档内保留以下相对路径：

```sh
tar -czf version-compare.tar.gz map_index.json tools/asset_release.py tools/version_diff.py tools/serve_version_compare.py
```

在资产主机将归档解压至新的 `/srv/wotb-compare/releases/<code-id>`，确认 UID `65534` 对归档内容与已发布资产具备读取权限，然后将 `/srv/wotb-compare/current` 原子切换至新代码目录。使用本目录 `docker compose up -d compare caddy` 创建或更新服务；后续切换代码目录后执行 `docker compose up -d --force-recreate compare` 挂载新代码版本。`compare` 仅在 Compose 内网监听 `8135`，公网请求统一由 Caddy 反代。保留上一个代码目录以便快速回滚。

部署后在 WotBTools 仓库根目录对公网运行 Android 就绪检查（`5.9.0` 起校验在线摘要与两端发布身份）：

```sh
python3 scripts/android-release/check_agent_diffs_ready.py https://assets.wotbtools.com 5.9.0
```

### 命名与别名重定向规则

超测目录仅列出最新的规范超测频道，其公开 ID 与 release 身份均以 `https://assets.wotbtools.com/versions.json` 实时目录为准；历史 release 目录保留在源站供回退。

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
| `/v/<dataset-id>/...` | 指定游戏版本的 dataset |
| `/versions.json` | dataset 目录（`schema`、`default`、`datasets[]`） |
| `/v/<dataset-id>/version.json` | 不可变的 release 身份 |
| `/compare/v1/...` | 即时版本比较 API（由 `compare` 服务提供，`Cache-Control: no-store`） |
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

`versions.json` 响应头使用 `max-age=60`；版本化静态内容保持 `max-age=300`。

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

## 镜像预载契约（Caddy 与 Compare）

大陆资产宿主无法稳定直连 Docker Hub，因此 `wotbtools-asset-origin` Stack 固定保持 `auto_pull = false`。`deploy/assets/compose.yaml` 共依赖两个固定镜像：

- `caddy:2.10.2-alpine`（`caddy` 静态与反代服务）
- `python:3.13-slim`（`compare` 即时版本比较服务）

在首次部署前、宿主重建后或上述任一镜像 tag 变更时，必须从一台可稳定访问 Docker Hub 的可信主机预拉取精确的 `linux/amd64` 镜像并带外导入。

在源主机拉取并导出：

```bash
docker pull --platform linux/amd64 caddy:2.10.2-alpine
docker pull --platform linux/amd64 python:3.13-slim

CADDY_IMAGE_ID="$(docker image inspect caddy:2.10.2-alpine --format '{{.Id}}')"
PYTHON_IMAGE_ID="$(docker image inspect python:3.13-slim --format '{{.Id}}')"
printf 'caddy=%s\npython=%s\n' "$CADDY_IMAGE_ID" "$PYTHON_IMAGE_ID"

docker save caddy:2.10.2-alpine -o /tmp/caddy-2.10.2-alpine-amd64.tar
docker save python:3.13-slim -o /tmp/python-3.13-slim-amd64.tar
sha256sum /tmp/caddy-2.10.2-alpine-amd64.tar /tmp/python-3.13-slim-amd64.tar
```

将两份 tar 归档带外传输至 `ali-sh-asset-01`，加载前先在两端核对 `sha256sum`，再在阿里云宿主导入并核对镜像 ID 与架构：

```bash
sha256sum /tmp/caddy-2.10.2-alpine-amd64.tar /tmp/python-3.13-slim-amd64.tar
docker load -i /tmp/caddy-2.10.2-alpine-amd64.tar
docker load -i /tmp/python-3.13-slim-amd64.tar

docker image inspect caddy:2.10.2-alpine \
  --format 'IMAGE=caddy:2.10.2-alpine ID={{.Id}} OS={{.Os}} ARCH={{.Architecture}}'
docker image inspect python:3.13-slim \
  --format 'IMAGE=python:3.13-slim ID={{.Id}} OS={{.Os}} ARCH={{.Architecture}}'
```

目标端两个镜像的 `ID` 必须分别与源端 `CADDY_IMAGE_ID`、`PYTHON_IMAGE_ID` 完全一致，且均报告 `OS=linux`、`ARCH=amd64`。全部核对通过后再在 Komodo 执行手动 Stack Deploy，并删除临时 tar 文件。除非明确恢复了宿主直连 Docker Hub 能力，否则不要在该节点使用 Komodo 的 **Pull Images**。

## 首次部署与重建流程

1. 合并已评审的 GitHub 变更（Server / Stack 声明与资产传输 workflow）。
2. 确认 **Asset Origin Source Mirror**（`.github/workflows/asset-origin.yml`）运行通过，证明 Gitee `refs/heads/asset-origin` 等于触发的评审 GitHub SHA（账号级自动同步、共享 Gitee `main` 或口头检查均不作为依据；若冻结 SHA 已不是最新 `main`，workflow 会 fail-closed 且不改分支，需在最新 `main` 上重新 dispatch）。
3. 在 ResourceSync `wotbtools-main` 中审查待处理差异：确认按名称收编既有 `ali-sh-asset-01` Server 与 `wotbtools-asset-origin` Stack，`address` 保持为空且不引入 `:8120` 入站配置。
4. 人工点击 Apply ResourceSync 差异；因 `deploy = false`，该步骤不会触发 Stack 部署。
5. 将资产包放至 `/srv/wotb-assets/releases/<pack-id>`，校验 `manifest.json`，再执行 `dataset.sh link --dataset <id> --release <pack-id> --default` 建立 dataset 链接与 `current` 默认入口（`current` 最终必须指向默认 dataset，而不是原始 release 目录），并按「即时版本比较」部署 `/srv/wotb-compare/current`。
6. 按上文「镜像预载契约」预载并核验 `caddy:2.10.2-alpine` 与 `python:3.13-slim` 两个 `linux/amd64` 镜像（确认镜像 ID 与 `OS=linux` / `ARCH=amd64`）。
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

浏览器 CORS 仅反射 `https://wotbtools.com` 与 `https://www.wotbtools.com`。所有可缓存响应均无条件附加 `Vary: Origin`，防止共享缓存把无 `Origin` 的响应复用给允许的浏览器请求。Range 与条件请求由 Caddy 静态文件服务器原生处理；CI 使用真实 Caddy 容器执行请求级验证，`verify.sh` 以有界网络超时检查公网可见行为。
