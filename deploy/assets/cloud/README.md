# 官网资产视图 g2

官网使用 `https://assets.wotbtools.com/web/g2`。用户仍从官网「数据版本」菜单选择，URL 只需 `data=`。显式 `assets=` 优先于本地 `wotb_asset_base`，空值清除覆盖。原 `/cloud`、旧 Web 和原生根路径保持不变。

## g1 与 g2 并存

`g2.env` 绑定 `11.4.0.138-r5-20261214-ot12-complete1`，包含 19,065 个文件。manifest 为 3,214,618 字节，最大 JSON 为 18,761,497 字节的挂件索引。正式默认仍取自 current。两代共用同一规范 dataset ID，CI 核对两份配置与 Caddy 的 ID 一致。每代网关仅挂载自身私有目录，各自校验版本和清单。缺少其中一代时，该代请求失败，不能转到另一代或原生同 ID 路由。

`/web/g1` 保留原有 lightfix3 索引、网关和目录。首次发布 g2 的 `versions.json` 前（包括创建目录后中断），常规发布仍更新 g1。显式激活 g2 后仅更新 g2 目录，g1 目录作为旧页面的兼容快照保留。需要回退前端时使用原 g1 镜像及基址，核对正式默认仍与 g1 目录一致；若正式目录已变更，先用原 g1 发布工具按锁重投影，再回退。不得把旧索引写入 g2。

## 发布边界

- 公开配置 `g2.env` 固定一个规范 dataset 的 release、manifest 原始字节摘要、content_digest 和版本文件摘要。展示名仅用于目录。Caddy 与投影工具使用同一文件。已公开的覆盖不得原地改绑，换包请用新一代路径或新规范 ID。
- Caddy 去掉 `/web/g2` 后，`/versions.json` 只读 Web 目录，匹配覆盖的 `/v/<id>/*` 连同版本前缀交给资产机私网代理。其他版本和历史别名仍走 datasets，未选版本走 current，diffs 走本机，旧 compare/v1 返回 410。下载和原生服务继续走各自原路径。
- 网关择取自 WotbTools `1d3df562ba5e67435fdc97a260843fe85e0d2033`。只代理冻结索引中的目标前缀。JSON 和 PB 直接读阿里宿主 `diffs/input-objects/v1/<前两位>/<sha>.gz`，解压后校验长度和 SHA-256。其余读清华云盘 `objects/<前两位>/<sha>`。两类各限 16 个并发，JSON/PB 解压限 20 MiB，超过 4 MiB 的索引另限 2 并发。目录、版本、清单与普通样本的探针仍限 4 MiB。主副站替换前还必须经 g2 以 256 KiB 分块读取 `attachments/index.json`，按清单长度和 SHA-256 校验并拒绝截断、超长或错件。大文件激活时做全量哈希，传输前检查状态、编码、长度、Range 和 HTML 错页，流中出错断开连接。不会在发出 200 前重算整包哈希。
- 目录缓存 60 秒，版本和默认资源 300 秒，保留 Origin 与压缩协商。磁盘缓存按 dataset 和内容摘要分桶，完整 URL 区分旧同 ID 请求。对象缺失或损坏、上游错误返回 502，未就绪、索引无效或限流返回 503，未登记路径 404，错误禁止缓存。无跨发布回退，不返回临时下载地址。不要将分享令牌、私有索引或重定向 URL 写入仓库、公共路径或日志。

## Owner 上线顺序

1. 核对现役 /cloud 的安装来源、索引、权限与工具版本，保留原分享、已验证索引、current 和两份目录。参考 [Agent #114](https://github.com/fanypcd/WoT-Blitz-Agent/pull/114) 的 `84ece294680b356ed51e9d3e85bd8b9c1f635f4e`。准备独立 schema 2 快照，包含内部 versions.json、目标 version.json、manifest.json 和完整文件集。安装同一索引对应的小文件 CAS，包括这三份元数据。私有 default 可以指向目标，官网 default 始终取自正式目录。
2. 在新建私有暂存目录逐对象验证。已有同一发布且完整验证过的快照可直接复用其证明和索引。用受限文件供应分享令牌。示例从仓库根目录运行，以下变量由 Owner 按现场设置。

```bash
set -euo pipefail
B=deploy/assets
R=/srv/wotb-assets
P=/srv/wotb-cloud-assets/g2
python3 "$B/cloud/cloud_assets.py" activate --index "$CANDIDATE" \
  --share-file "$SHARE_FILE" --out "$STAGE/index.json"
sha256sum "$STAGE/index.json" | cut -d' ' -f1 > "$STAGE/index.sha256"
```

3. 审核上述摘要。将验证通过的 index.json 和 index.sha256 安装到独立私有目录 `$P`，仅允许管理员写，容器 65534:65534 有目录遍历权与文件读权。保持小文件 CAS 的挂载目录稳定。通过现有受控 Stack 流程准备 `python:3.13-slim` 和 `caddy:2.10.2-alpine`，确认 Komodo 配置依赖已同步并重建 Stack（auto_pull=false、admin off）。asset-origin workflow 只推进源码。先确认版本路由与小、大对象可读，再激活 Web 目录。配置变更需重建，替换同身份索引时对文件作原子替换，摘要不一致期间返回 503。
4. 将下列四项**审阅时**的 SHA-256 固定下来。首次 Web 目录尚不存在时 WEB_SHA 取 `absent`。目录和资源配置必须来自同一审核版本。出现冲突先重新核对现场，不自动更新预期值重试。

```bash
sha256sum "$R/versions.json" "$B/cloud/g2.env" "$P/index.json"
if test -f "$R/web-views/g2/versions.json"; then sha256sum "$R/web-views/g2/versions.json"; fi
bash "$B/dataset.sh" catalog --expect-web "$LEGACY_SHA,$WEB_SHA,$PIN_SHA,$INDEX_SHA"
bash "$B/verify.sh" https://assets.wotbtools.com --web
```

5. `dataset.sh` 用已有 flock 和 WG 操作保护。启用后 link、default、catalog、unlink 和 rollback 都先校验本地目录。除下述正式默认回滚外，再核对私有索引、目录条目、版本文件、manifest 全表的路径、长度和摘要。只投影一个声明的覆盖。冲突或缺件保留上次 Web 目录并恢复本地指针和目录。release-log.jsonl 的 prepared 记录包含本地与 Web 前后摘要、配置和索引摘要。单文件原子替换之间仍有窗口，异常中断须按摘要核对实际状态，WG 操作使用原 recover-candidate 流程。禁止手改公共目录或另起无锁写入者。
6. 公网检查无重定向、正式 current 与旧源一致、目标身份正确、两类样本均通过 SHA-256 后，运行或重跑相同审核 SHA 的 Frontend 与 Replica。两边在替换前都执行限时检查，未通过保留旧实例。核对 TX1/TX2 的发布 SHA 和基址。用无痕普通入口选超测、看车和 Picada、刷新、切回正式，记录关键请求后再处理 Issue。

## 回滚

先按既有部署流程恢复主副旧镜像与旧基址，核对默认版本。保留 g1 和 g2 路由、已验证绑定、分享和对象服务已打开页面。确需恢复快照时只恢复同一发布的已验证副本，核对当前摘要后走以上受控流程。正式默认回滚使用 `dataset.sh rollback --dataset <正式 ID> --release <旧发布>`。仅当回滚目标是生成后目录的默认版本时，脚本在原发布锁内复用现有 Web 目录的超测条目，要求 ID、release、manifest_sha256、content_digest、标签与配置一致且条目有效。仍执行正式包全量校验、本地目录校验和替换前摘要检查。此时审计记录中 rollback_default 为目标 ID，index 为 null，表示未读取私有快照。超测路由不变，私有索引离线时返回 503。普通 link、catalog、切换默认与非默认版本回滚仍须核验快照。临时停用保留专用路由并明确失败，永久撤销须在专用路径保留 410 和目录撤销记录。不得删除匹配规则让本地同 ID 旧包接管。
