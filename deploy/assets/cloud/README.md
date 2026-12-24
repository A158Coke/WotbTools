# 官网资产分流

官网构建基址为 `https://wotbtools.com/cloud`。浏览器与比较 Worker 共用 `frontend/src/scene/assetRoute.ts`，按包内路径选择地址，无需手动设置资产源。

- 目录、JSON、PB，以及 `tank_images/`、`cover/`、`ui/` 下的 WebP 直连 `https://assets.wotbtools.com/web/g2`。正式版读本机文件，OT12 与上一版超测读本机内容寻址库。旧别名 `11.4.0.130`、`11.4.0.138` 的小文件使用规范 ID `11.4.0.138-r5`，避免读到原生旧包。
- 模型、场景、地图底图、纹理、音频等保留 `/cloud`，普通 GET 由 TX1 指向云盘。分流只对该生产基址生效。其他自定义基址不变。
- 发布时先根据冻结清单把冻结绑定引用的上述 WebP 按原始字节摘要写入与 JSON 相同的 gzip 对象库，逐文件校验解压后的长度与 SHA-256。先更新阿里 g2 服务与含根路径路由的 Caddy 配置，再发布前端。主副站门禁核对正式版根路径与版本路径的封面和索引，并检查冻结绑定封面的摘要、类型与 `X-Wotb-Asset-Source: ali-small`；同时回读根路径目录与原生路由的冻结身份。回退时先恢复上一版前端，保留本机对象。

`data=` 选择版本，`assets=` 可清除本地覆盖。Android 和 Windows 原生代理保持原地址；阿里根路径在已发布 `web-views/g2/versions.json` 时把 `g2.env` 主绑定与已激活的 `g2.d/*.env` 附加绑定 ID 交给 g2 网关，并令根 `/versions.json` 返回同一份 g2 合并目录，因此旧版原生客户端无需更新即可读取当前 OT12 与上一版超测；投影或附加绑定自身的激活标记缺失时，对应 `/v/<id>/*` 与根目录一起回退本机目录数据集。云盘保留所有文件，旧版资产目录与 g2 继续用于兼容和回滚。

## TX1 发布与核验（含旧页面兼容路径）

前端替换前，`web_view.py check --base https://wotbtools.com/cloud` 先验证目录、默认版本和已配置的 g3 投影。完成后最多同时检查三个独立的数据集。每个数据集使用自己的 HTTP 客户端，依次核对 Web 资源、适用的 g3 资源与原生清单。单次检查同时只读取一个大索引，给其他请求留出容量。任一数据集失败，检查命令退出并阻止替换。单独检查 g1、g2 或 g3 时仍按顺序执行。

运行 `bash deploy/test-caddy-route-inventory.sh` 可用 Docker 中的 Caddy 和本地模拟上游核验 TX1 的转发行为。测试覆盖主站与 www 的跨域预检、完整 GET 的空响应体 302、Range 的 206 与 Content-Range、HEAD、未知路径及非许可来源。测试不跟随重定向，也不读取线上资产。发布时仍需核对实际网关和云盘返回的内容。

TX1 的 Caddy 去掉 `/cloud` 前缀并移除 Cookie 和 Authorization，再转给内网 `cloud-assets:8136`。保留独立服务 `wotbtools-cloud-assets-tx1` 和 `wotb_tx_internal` 网络。现役服务来自 WotbTools [固定提交](https://github.com/A158Coke/WotbTools/tree/1d3df562ba5e67435fdc97a260843fe85e0d2033/deploy/assets/cloud) 下的 `deploy/assets/cloud/tx1.compose.yaml`，在主机 `/opt/wotb-tx/deploy/assets/cloud` 管理。部署 Caddy 不会创建此服务。恢复时核对 Git 中 `cloud-assets.py` 的 SHA-256 为 `b587cfb4c1be3f66bc8a5b227480a5c66661a6b2157c3b985a5bdc417f39ddd7`（LF 换行），确认传输模式为 `redirect`，并在启动前检查 `/srv/wotb-cloud-assets/ali-small-v1.enabled` 存在。

- `.json` 与 `.pb` 由 TX1 按快照从阿里 `diffs/input-objects/v1` 取 gzip，核对解压后的长度和 SHA-256。大挂件索引沿用此路径。
- 其余文件的普通 GET 返回无正文、不可缓存的 302，浏览器使用临时地址从清华云盘读取。Range、HEAD 或带条件头的请求由 TX1 处理。临时 URL 不得写进仓库或日志。
- 发布新数据时先备齐云盘完整对象和阿里小文件，再在发布锁内更新正式目录与冻结视图。确认 TX1 候选快照的默认值、各版本身份和状态后，备份旧索引并原子替换 `/srv/wotb-cloud-assets/index.json`。保持同一版本的目录、清单与对象一致，不得把已发布的 g2 绑定改指其他发布。
- 主副站在替换前运行 `python3 deploy/assets/cloud/web_view.py check --base https://wotbtools.com/cloud`。门禁比较阿里正式目录、g2 与 TX1 的版本和默认值，核对正式默认根路径和版本路径的版本文件与索引，用正式清单验证模型。另查超测版本、清单、地图 JSON、模型和流式挂件索引。超测门禁同时回读阿里根 `/versions.json` 与根 `/v/<g2 ID>/` 的版本、清单、地图 JSON、模型和封面，确保原生路径与 g2 使用同一冻结快照；根路径缺失或仍指向同 ID 旧包时失败。仅模型允许跳转一次，必须指向清华云盘该摘要的对象，验证 CORS、长度、SHA-256 和 TX1 的 206 前缀。失败时保留旧实例。
- 分流回滚时先确认 `https://assets.wotbtools.com/web/g2` 健康，恢复使用该基址的主副镜像。若新快照本身有误，先核对现役与备份的发布身份，再原子恢复上一份 TX1 索引。保留新旧对象和兼容入口。

## g1 与 g2 并存

`g2.env` 绑定 `11.4.0.138-r5-20261214-ot12-complete1`，包含 19,065 个文件。manifest 为 3,214,618 字节，最大 JSON 为 18,761,497 字节的挂件索引。正式默认仍取自 current。目录同时保留上一版超测快照 dataset `11.4.0.138-r5-previous`（747 辆，variant `t11r3`）：`g2.d/previous.env` 绑定 schema-2 快照 `11.4.0.138-r5-previous-20261215-complete1`（18,711 个文件，14.31 GB），其独立私有索引位于 `/srv/wotb-cloud-assets/g2/previous/index.json`；JSON/PB 与封面 WebP 位于阿里小文件库，其余对象读取云盘对象库。该绑定让完整上一版超测无需物化本地 release（阿里磁盘无法容纳约 8.44 GB 的云盘独有对象），根路径与 `/web/g2` 均由 g2 网关提供冻结内容。两代共用同一规范 dataset ID，CI 核对 `g2.env`、`g2.d/previous.env` 与 Caddy 的 ID 一致。每代网关仅挂载自身私有目录，g2 代内的每个绑定使用独立索引文件，分别校验版本和清单。阿里根 `/v/<g2 ID>/*` 在主绑定投影存在时交给 g2 网关；附加绑定 `/v/<附加 ID>/*` 还须 `web-views/g2/bindings/<name>` 激活标记与投影同时存在，否则继续读取与旧目录行一致的本机数据集。缺少其中一代或一个绑定索引损坏时，该代请求失败，不能转到另一代或原生同 ID 旧包。 附加绑定激活后，以生效状态中的标记和已发布目录锁定 release 身份。即使该行与本机目录完全相同，也拒绝更换 pin。附加网关以只读方式挂载 Web 生效状态，读取同一状态中的目录和激活标记，校验 release、清单、内容摘要及已登记的私有索引摘要。重启后只要绑定与生效状态不符，该 ID 就拒绝供给，其他绑定仍可用。

`/web/g1` 保留原有 lightfix3 索引、网关和目录。首次发布 g2 的 `versions.json` 前（包括创建目录后中断），常规发布仍更新 g1。显式激活 g2 后仅更新 g2 目录，g1 目录作为旧页面的兼容快照保留。需要回退前端时使用原 g1 镜像及基址，核对正式默认仍与 g1 目录一致；若正式目录已变更，先用原 g1 发布工具按锁重投影，再回退。不得把旧索引写入 g2。

## 发布边界

- 公开配置 `g2.env` 固定主规范 dataset 的 release、manifest 原始字节摘要、content_digest 和版本文件摘要，并用 `WEB_PREVIOUS_DATASET` 与 `WEB_PREVIOUS_ACTIVATION` 声明附加绑定 ID 与其公开激活标记路径；`g2.d/*.env` 各自固定一个附加规范 dataset 的同样字段，文件名即激活标记名（校验其等于指向 `current/bindings/<name>` 的兼容符号链接 `/web-views/<generation>/bindings/<name>`）。展示名仅用于目录。Caddy、网关与投影工具使用同一组文件。`web_view.py serve`/`publish`/`check` 按 `<primary.stem>.d/*.env` 发现附加绑定，并从主 `--index` 同级 `<stem>/index.json` 读取其私有索引。已公开的覆盖不得原地改绑，换包请用新一代路径或新规范 ID。
- Caddy 去掉 `/web/g2` 后，`/versions.json` 只读 Web 目录，匹配覆盖的 `/v/<id>/*` 连同版本前缀交给资产机私网代理。根路径 `/versions.json` 优先返回同一份 `web-views/g2/versions.json`（未激活 g2 时回退 `versions.json`），根 `/v/<g2 ID>/*` 在同一投影文件存在时交给 g2 网关；`/web/g2/v/<附加 ID>/*` 与根 `/v/<附加 ID>/*` 还须对应 `web-views/<generation>/bindings/<name>` 激活标记存在。投影文件与标记都位于不可变状态目录 `web-views/<generation>/states/<state_id>/`，`current` 符号链接是唯一原子生效点；公开路径 `versions.json -> current/versions.json` 与 `bindings/<name> -> ../current/bindings/<name>` 均经同一 `current` 解析，Caddy 只检查这两个单一公开路径，不存在双重判定的跨切换顺序窗口。旧版常规布局在首次迁移（重载前 `migrate` 或首次 `publish`）中先建状态，再把旧投影与旧标记原字节对应的路径原子替换为上述符号链接，各步前后内容一致；未投影的附加配置因标记缺失继续由本机 datasets 提供旧版，直到 `publish` 一次切换 `current` 同时生效目录与标记；投影或标记缺失时与根目录一起回退本机 datasets。其他版本和历史别名仍走 datasets，未选版本走 current，diffs 走本机，旧 compare/v1 返回 410。下载和原生服务继续走各自原路径；错误响应禁止缓存。
- 网关择取自 WotbTools `1d3df562ba5e67435fdc97a260843fe85e0d2033`。只代理冻结索引中的已绑定前缀。JSON 和 PB 直接读阿里宿主 `diffs/input-objects/v1/<前两位>/<sha>.gz`，解压后校验长度和 SHA-256。配置 `WEB_IMAGE_PROBE` 的绑定也从该库读上述三类 WebP，按 image/webp 返回原始字节，缺件报错。g1 仅绑定主 ID 且不启用 WebP 本机读取。其余读清华云盘 `objects/<前两位>/<sha>`。绑定读取失败时仅隔离该前缀并继续由健康绑定提供服务，后续请求重试失败绑定，对象恢复后自动回读，不永久缓存瞬时失败。两类各限 16 个并发；可选封面与 UI WebP 使用独立的并发预算，不与必需 JSON/PB 抢占槽位；JSON/PB 解压限 20 MiB，超过 4 MiB 的索引另限 2 并发。目录、版本、清单与普通样本的探针仍限 4 MiB。g2 每个绑定的独立探针以 256 KiB 分块读取 `attachments/index.json`，按清单长度和 SHA-256 校验并拒绝截断、超长或错件。大文件激活时做全量哈希，传输前检查状态、编码、长度、Range 和 HTML 错页，流中出错断开连接。不会在发出 200 前重算整包哈希。
- 目录缓存 60 秒，版本和默认资源 300 秒，保留 Origin 与压缩协商。磁盘缓存按 dataset 和内容摘要分桶，完整 URL 区分旧同 ID 请求。对象缺失或损坏、上游错误返回 502，未就绪、索引无效或限流返回 503，未登记路径 404，错误禁止缓存。无跨发布回退，不返回临时下载地址。不要将分享令牌、私有索引或重定向 URL 写入仓库、公共路径或日志。

## 阿里 g2 发布顺序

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

3. 审核上述摘要。将验证通过的 index.json 和 index.sha256 安装到独立私有目录 `$P`，仅允许管理员写，容器 65534:65534 有目录遍历权与文件读权；附加绑定 `g2.d/<name>.env` 的私有索引安装在 `$P/<name>/index.json`（同样配对 `.sha256`）。保持小文件 CAS 的挂载目录稳定。通过现有受控 Stack 流程准备 `python:3.13-slim` 和 `caddy:2.10.2-alpine`，确认 Komodo 配置依赖已同步并重建 Stack（auto_pull=false、admin off）。asset-origin workflow 只推进源码。先确认版本路由与小、大对象可读，再激活 Web 目录。配置变更需重建，替换同身份索引时对文件作原子替换，摘要不一致期间返回 503。 升级旧版常规布局时，在重载 Caddy/g2 前先运行 `python3 "$B/cloud/web_view.py" migrate --root "$R" --pin "$B/cloud/g2.env"`，把旧投影与旧 `bindings/` 标记原字节迁入 `states/<state_id>/`，并原子改接 `current`、`versions.json -> current/versions.json` 与 `bindings/<name> -> ../current/bindings/<name>` 链接；核对迁移前后投影与标记摘要一致后再重建 Stack。即使顺序颠倒先启动新 Caddy，旧布局的常规 `versions.json` 与旧 `bindings/` 普通文件仍保持同一份冻结内容，不会混用旧本地包。
4. 将下列**审阅时**的 SHA-256 固定下来。首次 Web 目录尚不存在时 WEB_SHA 取 `absent`。目录和资源配置必须来自同一审核版本。出现冲突先重新核对现场，不自动更新预期值重试。`--expect-web` 在无附加绑定时为 4 段；存在附加绑定时按主绑定、附加绑定文件名字典序追加每份 `PIN_SHA,INDEX_SHA`（例如 `$LEGACY_SHA,$WEB_SHA,$PIN_SHA,$INDEX_SHA,$PREVIOUS_PIN_SHA,$PREVIOUS_INDEX_SHA`）。

```bash
sha256sum "$R/versions.json" "$B/cloud/g2.env" "$B/cloud/g2.d/previous.env" \
  "$P/index.json" "$P/previous/index.json"
if test -f "$R/web-views/g2/versions.json"; then sha256sum "$R/web-views/g2/versions.json"; fi
bash "$B/dataset.sh" catalog --expect-web \
  "$LEGACY_SHA,$WEB_SHA,$PIN_SHA,$INDEX_SHA,$PREVIOUS_PIN_SHA,$PREVIOUS_INDEX_SHA"
bash "$B/verify.sh" https://assets.wotbtools.com --web
```

5. `dataset.sh` 用已有 flock 和 WG 操作保护。启用后 link、default、catalog、unlink 和 rollback 都先校验本地目录。除下述正式默认回滚外，再核对每个绑定私有索引、目录条目、版本文件、manifest 全表的路径、长度和摘要；`publish` 先把合并目录与附加绑定标记（`bindings/<name>`，含发布身份与索引摘要）写入 `web-views/<generation>/states/<state_id>/`，再以单次原子替换 `current` 符号链接同时切换目录与两条资产路由。未切换前旧状态完全保留，切换后新状态完全生效；进程中断在任意一侧都不会产生目录与路由混用，遗留未引用状态目录可核对清理。`web-views/<generation>/versions.json` 与 `web-views/<generation>/bindings/<name>` 分别是经 `current` 指向状态目录的兼容符号链接；旧版常规投影与旧 `bindings/` 普通文件在 `migrate` 或首次 `publish` 时原字节迁入状态并原子替换为链接。冲突或缺件保留上次 Web 目录并恢复本地指针和目录。release-log.jsonl 的 prepared 记录包含本地与 Web 前后摘要、主配置、主索引与状态摘要，存在附加绑定时另有逐绑定配置与索引摘要。WG 操作使用原 recover-candidate 流程。禁止手改公共目录或另起无锁写入者。
6. 阿里 g2 公网检查无重定向、正式 current 与旧源一致、目标身份正确、根路径目录与原生路由一致、两类样本均通过 SHA-256 后，先更新 TX1 对应快照，再运行或重跑相同审核 SHA 的 Frontend 与 Replica。两边在替换前都执行限时检查，未通过保留旧实例。核对 TX1/TX2 的发布 SHA 和基址。用无痕普通入口选超测、看车和 Picada、刷新、切回正式，记录关键请求后再处理 Issue。

## 阿里 g2 回滚

先按既有部署流程恢复主副旧镜像与旧基址，核对默认版本。保留 g1 和 g2 路由、已验证绑定、分享和对象服务已打开页面。确需恢复快照时只恢复同一发布的已验证副本，核对当前摘要后走以上受控流程。正式默认回滚使用 `dataset.sh rollback --dataset <正式 ID> --release <旧发布>`。仅当回滚目标是生成后目录的默认版本时，脚本在原发布锁内复用现有 Web 目录的超测条目，要求 ID、release、manifest_sha256、content_digest、标签与配置一致且条目有效。仍执行正式包全量校验、本地目录校验和替换前摘要检查。此时审计记录中 rollback_default 为目标 ID，index 为 null，表示未读取私有快照；已投影主绑定与已激活附加绑定的行和激活标记保留并核对，超测路由不变，私有索引离线时返回 503；仅加入配置、尚未投影的附加绑定不参与回滚校验、不被激活且不阻塞正式默认回滚，其遗留激活标记会移除。普通 link、catalog、切换默认与非默认版本回滚仍须核验快照。临时停用保留专用路由并明确失败，永久撤销须在专用路径保留 410 和目录撤销记录。不得删除匹配规则让本地同 ID 旧包接管。

### 上一版超测的新快照

g3 保留 g2 的 OT12 主绑定，上一版使用独立的私有索引和发布状态。旧 Web 包继续使用 g2。新版 Web 从 g3 取目录和上一版小文件，并用 `/cloud/v/11.4.0.138-r5-previous-20261216-full1/` 读取该发布的二进制。TX1 只追加该前缀，保留既有目录和路径。

先验证同版候选包及公开对象，再安装 g3 的两个索引与摘要和网关配置。使用 `WOTB_WEB_GENERATION=g3 dataset.sh catalog --expect-web …` 在发布锁下校验两份绑定并切换投影。原生目录优先读取 g3，由同一状态内的附加标记接管上一版路径。上线后分别核对根和 g3 的目录、版本与 manifest，以及旧 g2 身份和 TX1 只追加的二进制路径。

两代同时存在时，`dataset.sh` 从同一份本机目录生成两份投影，各自保留冻结绑定及索引标记。独立状态迁移先用旧状态接入共享指针，两个公开目录再通过 `web-views/current` 一次切换。TX1 就绪门禁校验 g2 本身；原生目录使用 g3 身份时，另外核对明确固定的 g3 与原生版本、清单、探针文件及 TX1 的 release 专用二进制路径。

## WG 2.0 预览版

`12.0.0.20` 对应 WGC `12.0.0.6852`，车辆参数与更新模型来自该客户端，地图、车库、挂件和部分外观复用 OT12。g2、g3 使用同一份车辆预览，均在各自的 `wg20/index.json` 和 `index.sha256` 安装校验过的私有索引。别名和正式默认不变。两代绑定只在各自目录和 `bindings/wg20` 同时生效时接管，原生入口使用 g3，g1 不提供此预览。缺少标记返回 404，索引不符由网关隔离，不读同名磁盘目录。

先核对清华云盘对象、阿里小文件、两份私有索引及 TX1 候选，保留切换前的两代状态与 TX1 索引。部署审核过的资产栈后，先让 TX1 提供版本路径，再按 g2、g3 顺序分别发布，第二次按第一次发布后的状态重新核对预期摘要。每代均要核验主绑定、previous、wg20 三组配置与索引。完成后核对 TX1 目录与 g2 一致，原生目录与 g3 一致。运行三处 `web_view.py check`，检查 2.0 选择、刷新和切回正式默认。回滚先恢复原来的两代目录状态，再恢复 TX1 索引，已上传对象保留。

## 暂存并回读云盘对象

`stage_objects.py` 只向指定资料库的 `/wotbtools-assets/public/objects` 补齐 schema 2 快照引用的对象，不激活索引或切换发布。使用前确认资料库 UUID 与公开分享指向同一个 public 目录，并在发布锁下执行。凭据由运行环境通过 `TSINGHUA_CLOUD_TOKEN` 注入。私有索引、分享标识和凭据均不入库。

Agent 的 `prepare_cloud_origin_inventory.py` 生成冻结目录。以下命令优先读取 `upload/objects/<前两位>/<摘要>`。缺少本地文件时，只按 `sources.json` 中与索引同摘要的公开路径从 `assets.wotbtools.com` 读取。使用 `prepare_cloud_asset_snapshot.py --content-addressed` 生成完整本地副本时，省略 `--sources`。

```sh
python3 deploy/assets/cloud/stage_objects.py \
  --library "$LIBRARY_UUID" --share "$PUBLIC_SHARE" \
  --index "$SNAPSHOT/index.json" --objects-root "$SNAPSHOT/upload" \
  --sources "$SNAPSHOT/sources.json"
```

工具按摘要去重，先核验来源，再从公开分享完整回读并核对长度和 SHA-256。已存在的对象只读。仅当查询明确返回 404 且上一次写入没有被明确拒绝时，才可重新请求上传链接，单个对象最多尝试 4 次。重试只改变 multipart 请求头长度。读取中断时最多读 3 次。内容不符、限流导致无法回读或对象状态不明时停止，先核对摘要和云盘状态再续跑。工具不会发出覆盖请求。并发写入仍可能导致云盘生成同名冲突副本，应避免同时运行多个上传任务。

上传响应只取 HTTP 状态。即使响应体不可读，已收到的 403 等明确拒绝仍然生效。离线验证运行 `python3 deploy/assets/cloud/test-cloud-transport.py`。发布前仍需完成正式的目录校验、网关验证和切换流程。
