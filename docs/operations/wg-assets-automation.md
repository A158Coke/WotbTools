# WGC 正式服车辆资产自动更新

关联 [#1213 与 v2.1](https://github.com/A158Coke/WotbTools/issues/1213#issuecomment-7505277235)。范围限 Windows 国际正式服 WGC 的车辆、模块和一期已支持的依赖。沿用[候选构建和发布事务](../../deploy/assets/README.md#WG-车辆资产候选)。地图、车库、挂件、涂装、特效、并驾齐驱和现有模型附属文件沿用已验证基线的原始字节。新资源目录、未知名册和删除都须复审。

**状态为私有验证中。请保持生产关闭。** 尚缺项目自管机完整下载及重建、可信全量基线、新候选隔离验收、独立公开分发批准与受限 SSH 部署验证。不能用存储桶权限、官网可下载、开发机实测或测试用例替代这些证据。

## 2026-12-12 的实测边界

- 从本机 WGC 更新记录确认 [官方接口](https://wgus-eu.wargaming.net/api/v1/patches_chain/)。请求参数见 [wg_official.py](../../tools/wg_official.py)。指定 WOTB.WW.PRODUCTION、full 和 client 起点 0。返回单条完整安装链，组件 11.22.0.6639，5 卷共 20,146,970,878 字节，展开 22,174,402,865 字节。XML SHA-256 为 `00c0cb18c3372d774576f10026f3abe4ff8f5e2ad1c431ba6af3f63a85cd1b42`，规范化清单摘要为 `59cd532c7f8be95b459434a7d2a0843e6f341350bdab1aa1368a618c523cd8ab`。
- 官方种子 SHA-256 `92f4244da626030e4372bf32dbf3ea2ec647d6750f8b6cf9d3566132e8ed8333` 匹配。只读种子里的分卷与 piece 信息。实测同源 HTTPS Range 可用，拒绝明文下载、跳转、非公网目的地、非预期路径及非完整安装链。单连接逐块下载，断点重新校验，串联后再验每卷 SHA-1。实际取回的 818/2402 个完整块通过校验，后续连接重置、部分网络环境解析到非公网地址，未完成全部重建。
- 读取 7z 文件表后，与本机安装的 46,721 个 Data 路径和长度逐项对齐，共 21,932,749,589 字节。安装目录的完整内容清单 SHA-256 为 `c6d24f70bf60b5a5bb8ccbc04306de826dcc78c851c73fb72c76c7dba308d3b7`，与一期锁相符。组件安装记录与版本原文 `11.22.0.30_7407179 release/11.22.0 WOTB_Win7_WGC` 通过检查。Linux x86_64、Python 3.12、固定 Agent 及三语补充，私有 lock-source 约 85 秒，20 条排除，状态 locked、not_run、private。耗时只覆盖建锁。
- 原始一期完整基线和候选在归档清理后缺失。当前公开基线 11.22.0-20261211-modelparts1 的 manifest 含 18,459 项、14,868,953,005 字节，已核对清单摘要，未取得全部文件。浏览器使用当前前端、已发布 11.22.0、同版本原始 M47 记录和 11.4.0.138-r5，验证 M47、T-34、116-F3、科技树、XI stock/top 和副武器绑定。Caddy 事务演练使用小型测试包。尚未验证新构建的真实候选。

## 一次性准备

1. 维护者为受保护的 main 工作流配置独立的 Linux x86_64 runner 组，标签 wg-assets。限制组只允许运行已审核的本工作流。禁止 PR 或其他非可信代码访问同一主机、凭据和缓存。GitHub Environments 分别为 wg-check、wg-dry-run、wg-publish、wg-recover，只允许 main 部署。前三者配置只读 WG_STATUS_KEY。后两者分别配置各自的 WG_ROLE_KEY，禁止复用，两者能力不同。不要配置同名仓库级写密钥。
2. 按[准备固定工具](../../deploy/assets/README.md#准备固定工具与样本)在 runner 和接收端准备 Linux Python 3.12 虚拟环境、固定 Agent Git 对象、二进制及 build.json。构建环境为 `/opt/wotb-wg/venv`。额外安装系统 libarchive（需 7zip 支持），执行 `python -m pip install --only-binary=:all: --require-hashes -r tools/wg-assets/acquisition-requirements.txt`。固定系统镜像版本和网络出口。工具变更须重新验收。Windows 辅助取证仅使用受限的非系统盘目录。
3. 在 runner 维护者控制的 `/etc/wotb-wg/runner.json` 中配置以下初始值。实际路径必须是 runner 独占的 0700 持久卷，位于 checkout、公共挂载、静态根之外。设置操作系统磁盘配额。示例为保守预留，尚待实测调整。

```json
{"root":"/srv/wotb-wg-automation","quota_gib":300,"distribution":"private","plan":1}
```

4. 固定工具放在卷内 agent/。由维护者从可信已安装 release 提供只读的 `baselines/<manifest SHA-256>/`，含 version.json、manifest.json 和所有文件。使用锁定的 asset_release.py verify --pack 目录 --full 验证。首次以已确认的旧默认同时固定资源和差异基线，后续可直接使用上次保留的候选 pack。已有目标始终复用原基线及 expected-old。经批准的显式重规划需记录原因并在两侧同步递增 plan。
5. 缓存使用独占 lease。downloads 按规范化清单键保存已验证前缀。snapshots 使用同卷改名，构建前后重算全部输入。sources 保存来源清单和三语补充。state、audit 保留小型索引及运行证据。正常退出清除工作目录。下次容量检查清理超过 72 小时的失败目录和临时下载。空间紧张时按修改时间回收超过 7 天的快照与 14 天的候选，保护待发布引用及最近两个已发布候选。未引用的长期审计、来源记录和人工基线由维护者归档。全新构建额外预留 130 GiB，复用预留 40 GiB。首次使用前应以完整演练测量峰值与超时。
6. runner 的 `/etc/wotb-wg/ssh_config` 仅配置固定别名 wg-origin 的 HostName、User、Port。通过独立渠道核验主机指纹并写入同目录 known_hosts。三个专用公钥在源站强制绑定不同命令，示例见下。受限服务账号无任意终端或管理员权限，禁止转发，密钥与配置文件只由维护者写入。禁止从请求读取角色、命令、URL 或服务器路径。

```text
restrict,command="/opt/wotb-wg/venv/bin/python -I /opt/wotb-wg/repo/deploy/assets/wg-receive.py status" ssh-ed25519 <status-public-key>
restrict,command="/opt/wotb-wg/venv/bin/python -I /opt/wotb-wg/repo/deploy/assets/wg-receive.py publish" ssh-ed25519 <publish-public-key>
restrict,command="/opt/wotb-wg/venv/bin/python -I /opt/wotb-wg/repo/deploy/assets/wg-receive.py recover" ssh-ed25519 <recover-public-key>
```

7. 源站使用受信任的固定干净 Git checkout，origin 指向本仓库，保留历史并允许获取最新 main 到 Git 对象目录。工作树、受限命令和策略禁止上传账户改写。固定源站为 https://assets.wotbtools.com，已有数据根 `/srv/wotb-assets` 必须具备 .publish.lock 和 bin/asset_release.py。接收端另建 `/srv/wotb-wg-receiver`，仅服务账户可读写，内有 agent/ 及接收暂存空间。接收包上限 32 GiB，并检查归档大小三倍以上的空余空间。源站 release 卷也需预留容量。角色共享同一受限服务账号时必须逐公钥绑定 forced command。为服务设置进程时限、内存和磁盘配额，拒绝来自客户端的环境覆盖。
8. 维护者创建 `/etc/wotb-wg/publish-policy.json`，root 所有，服务组只读。初始 enabled 为 false、generation 为 1、plan 为 1、grant 为 null。policy 和 deployed_consumers 分别是规范化 policy() 与 LOCK["consumer_contract"] 的 SHA-256。后者必须由实际部署前端的构建证据核对，不能从 main 推断。只有已确认生产前端兼容才写入实际值。策略及消费者身份可在对应可信 checkout 计算。

```bash
PYTHONPATH=tools python -c 'from wg_policy import fingerprint,policy,LOCK; print(fingerprint(policy()), fingerprint(LOCK["consumer_contract"]))'
```

## 资格与启停

- 公开安装需要两端独立部署、逐字节相同的 `/etc/wotb-wg/distribution.json`，并在源站策略 grant 固定其 id、sha256。维护者核实授权主体、原始文件、覆盖范围及有效性，建立撤销同步。契约 wg-distribution-v1 必填 id、issuer、reference、status、channel、platform、scope、localizations、policy、first、last、valid_from、valid_until。状态需为 approved，范围须覆盖 WOTB.WW.PRODUCTION、windows、public-wgc-vehicle-pack-including-baseline、en/ru/zh-Hans、策略摘要与两端包含的四段 build 区间。时间用带时区的 ISO 8601。私有输入不可就地升格。
- 只接受经验证的官方完整 7z 来源。保留旧安装证据的私有检测可用 installed-private 和真实 wgc-game-info。wgc-acquisition 指向 wgc-acquisition-v1，绑定 method、channel、build、manifest、input 与 supplements 各语言摘要。lock-source 和 build 共用快照与来源观测。完整名册摘要覆盖逐 ID 的 nation、stem、localId、标签和来源位置。排除清单由固定策略物化。变更后须复审策略和授权。
- 在配置隔离环境并完成验收前保持 WG_RUNNER_READY 未设置。设为 true 后每日 UTC 02:17（上海 10:17）执行，时段通过工作流 cron 调整。默认 check。WG_DOWNLOAD_ENABLED=true 后运行 dry-run。再设 WG_PUBLISH_ENABLED=true 才申请 publish。手动 Run workflow 默认为 dry-run，可指定当前 build，也可用 dry-run 复核留存的旧 build 和候选。手动 publish 仍受同一宿主门禁约束。
- 在 runner 上安装 Caddy 2.10.2、curl、GNU coreutils 和 util-linux。dry-run 与 publish 对待验证或待发布的候选都执行离线全包验证、diff 和隔离 HTTP 读回。每次在本次私有工作目录新建回环源站，挂入固定基线，通过真实 install-candidate 事务校验指定版本、关键资源和旧默认。只有 verified 回执中的候选、release、manifest、内容摘要和旧默认全部匹配才允许上传。接收端复核这些身份并记录隔离操作 ID。网络失败、错误回执或超时均会阻断生产请求。排障查看 runs 下本次任务的 isolation.log。已发布目标的日常对账和历史缓存复核无需重新安装。首次浏览器验收和完整故障演练见[既有演练命令](../../deploy/assets/README.md)。
- 源站在私有暂存区验包后复核实时资格，通过后先持久化 journal，再把新包移入 releases 并关联 dataset。资格不符时移除暂存副本，旧默认不变。审批与环境验收齐全后，维护者才可设置 runner distribution 为 approved，并在源站本地以管理员运行以下命令。启停与最终切换使用同一把锁，每次改变 generation。已持锁的事务先完成或安全恢复，等待中的旧代次会被拒绝。

```bash
/opt/wotb-wg/venv/bin/python -I /opt/wotb-wg/repo/deploy/assets/wg-receive.py control enable "审批与验收记录编号"
/opt/wotb-wg/venv/bin/python -I /opt/wotb-wg/repo/deploy/assets/wg-receive.py control disable "事故编号"
```

## 故障与审计

- Actions 只上传单份摘要报告。关注失败的 Actions 通知和运行 ID，在私有 audit 和 runs 中查明阶段。运行端对相同失败合并错误注解，Actions 本身的失败提醒仍遵循订阅设置。禁止上传原始授权、候选或安装数据。NO_UPDATE 只说明来源清单未变。ALREADY_CURRENT 还要求宿主确认当前身份、成功回执、实际包和 HTTP。
- RECOVERY_REQUIRED 时 check 和 dry-run 不写生产。用手动 recover 指定现存 operation 和 reason。无 journal 只读已有回执。COMMIT_UNKNOWN 要先核对回执与当前身份。verified 落盘后失败只重验并清理。提交前恢复须匹配旧版、目标和别名。外部更改或旧包损坏时保留现场。不要在未结事务期间替换 helper。
- 安装改名后、verified 前失败，先恢复并读回旧默认，再持锁回收。仅限本次 journal 记录的新 release，须匹配暂存目录的设备号和 inode、完整版本身份和全包校验，且无指针引用。先将目录移入私有 `.wg-discard-<operation>` 再删除。中断时保留 journal，使用同一 operation 恢复。旧日志没有归属证明时保留目录，已存在的 release 不参与回收。身份或引用冲突时保留现场供维护者核对。
- 成功回执落盘后的额外检查如需回退，按[反向 default 事务](../../deploy/assets/README.md)使用原回执中的旧正式版为目标、本次候选为 expected-old，重新验包和读回，关联两次 operation。禁止借 recover 重发。保留旧 XI 和别名。调查 hold 后记录复验结果，维护者可执行 control clear-hold 并附原因。该动作保持关闭。外部替换默认时还需人工对账归档旧自动发布记录，不能仅删除 hold 文件重新推送。
- 历史审计在无生产凭据、无源站写能力的离线隔离环境执行 `python tools/wg_update.py historical --index <可信索引> --candidate <只读目录> --report <独立报告>`。索引由维护者提供 repository、revision、checkout、原锁文件摘要 lock、candidate.json 摘要 receipt、python 和 tool_root。使用完整干净历史提交与原始锁定工具。自动批准的历史候选还须提供 archived_grant（归档授权原件的受控绝对路径）及 validated_at（来自可信验收记录、含时区的原验证时间）。历史 checkout 的 audit-archive 按当时的政策、授权字节摘要、构建区间与时间核验，离线主机无需当前生产授权。缺少对应历史入口或证明时拒绝审计，普通 verify、安装和推广继续核对当前授权。历史结果仅供审计，current_promotion_eligible 恒为 false。缺失原始历史材料报告 HISTORICAL_VERIFICATION_UNAVAILABLE。
