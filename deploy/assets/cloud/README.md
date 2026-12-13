# 清华云盘资产代理

独立的 HTTPS 资产入口 `https://<代理域名>/cloud`。同一份私有快照索引控制公开路径和文件摘要。网关可代理云盘正文，也可在直下模式让浏览器从云盘下载普通 GET 正文。TX1 启用小文件分流时，`.json` 和 `.pb` 从阿里资产服务器供给，其余资产继续从清华云盘供给。清华云盘保存完整快照。

## TX1 现有域名

生产入口为 `https://wotbtools.com/cloud`，由现有 TX1 Caddy 接入。下文第 1–3 步完成快照验证后，在 TX1 上启动代理服务：

```bash
docker compose -f deploy/assets/cloud/tx1.compose.yaml up -d
```

该 Compose 只启动 `cloud-assets`，默认使用直下模式，并加入 Caddy 已有的 `wotb_tx_internal` 网络。服务不监听宿主公网端口。通过现有 Caddy Gateway 发布流程部署 `deploy/tx/Caddyfile`，再用下文第 5 步的命令将基址替换为 `https://wotbtools.com/cloud` 做公网回读。浏览器测试链接为 `https://wotbtools.com/?assets=https://wotbtools.com/cloud&data=<dataset-id>`。未配置已验证索引时资产路由返回 `503`。

## 准备与启用

1. 在 Agent 仓对已 stamp 的不可变 release 执行下列命令。可以重复传 `--pack` 加入多个 dataset，输出位置与源 release 同卷，以便建立硬链接。

   ```bash
   python tools/prepare_cloud_asset_snapshot.py \
     --pack /path/to/releases/<release-id> --default <dataset-id> --out /path/to/new-snapshot
   ```

2. 用清华云盘客户端上传快照的 `upload/` 目录。给这个目录创建专用的只读公开分享，启用下载，并记录 `/d/<share-id>/` 中的标识。目录只包含预期公开的资产。保留原目录层次，每次发布用新的目录和分享，避免在使用中的快照内覆盖文件。
3. 在所选代理服务器创建 `/srv/wotb-cloud-assets`（或设 `WOTB_CLOUD_CONFIG_DIR`），仅将准备工具生成的私有 `index.json` 传过去，先命名为 `candidate.json`。保留一份上一期已验证的 `index.json` 用于回滚。在 WotbTools 仓根运行：

   ```bash
   python3 deploy/assets/cloud/cloud-assets.py activate \
     --index /srv/wotb-cloud-assets/candidate.json \
     --share <share-id> --out /srv/wotb-cloud-assets/index.json
   ```

   `activate` 逐文件从云盘完整回读并验证 SHA-256。启用小文件分流时再从阿里回读快照中的小文件。校验全部成功后原子替换索引，服务自动加载。
4. 使用 TX1 时按上文启动服务。独立部署时让代理域名直接解析到所选服务器，确认宿主可访问 `cloud.tsinghua.edu.cn:443`，并在 80/443 可用时执行：

   ```bash
   WOTB_CLOUD_HOST=<代理域名> docker compose -f deploy/assets/cloud/compose.yaml up -d
   ```

   已有 HTTPS 网关的服务器可在其管理下运行 `cloud-assets.py serve --bind 127.0.0.1 --index /srv/wotb-cloud-assets/index.json`，复用本目录 Caddyfile 的 `/cloud/*` 路由和 CORS 设置，将反代目的地改为 `127.0.0.1:8136`。若网关在容器中，将 Python 服务加入该网关可访问的内部网络。服务端口无需暴露到公网。
5. 部署后走公网逐件回读，并验证真实请求的 CORS 与 Range：

   ```bash
   python3 deploy/assets/cloud/cloud-assets.py verify-public \
     --index /srv/wotb-cloud-assets/index.json --base https://<代理域名>/cloud
   curl -fsS -D - -o /dev/null -H 'Origin: https://wotbtools.com' \
     -H 'Range: bytes=0-0' https://<代理域名>/cloud/index.json
   ```

   Range 应返回 `206`、`Content-Range` 和允许该 Origin 的 CORS 响应头。浏览器用 `?assets=https://<代理域名>/cloud&data=<dataset-id>` 选择该入口，`?assets=` 清除覆盖。

## 内容寻址全量迁移

schema 2 的私有索引把公开路径映射到云盘 `public/objects/<sha[:2]>/<sha>`，保留默认版本、历史 dataset 别名和旧 `/diffs`。迁移时用 Agent 仓的 `prepare_cloud_origin_inventory.py` 冻结阿里目录和发布元数据，`stage-objects.py` 读取冻结清单并只上传云盘不存在的对象。脚本对新上传和已有对象均从公开分享完整回读校验 SHA-256；已有对象哈希不符则停止。资料库的 `archive/` 和发布凭据保持私有。

之后的单包构建使用 Agent 的 `prepare_cloud_asset_snapshot.py --content-addressed`，将 `upload/` 作为 `stage-objects.py --objects-root` 的输入。切换涉及现役其他 dataset 或兼容差异时，把原已发布的路径和元数据一起带入候选索引，再按候选范围验证。

## TX1 小文件分流

先将完整候选同步至清华云盘并验证，再用 Agent 的 `tools/prepare_cloud_small_origin.py` 从同一快照准备并安装阿里小文件。阿里通过 `/diffs/input-objects/v1/<sha[:2]>/<sha>.gz` 提供对象。核对阿里安装报告的待补清单为空，再运行 `activate`。 [双端发布手册](https://github.com/fanypcd/WoT-Blitz-Agent/blob/main/docs/asset-publishing.md#4-清华云盘独立资产入口)

TX1 网关启动时读取索引目录中的 `ali-small-v1.enabled`。启用后网关用索引的 SHA-256 和长度核验阿里小文件，GET 回源失败时返回 502。移走标记并重启网关可恢复全量云盘分发。切换索引后验收 `versions.json` 返回 `X-Wotb-Asset-Source: ali-small`、地图场景普通 GET 返回云盘跳转、模型 Range 返回 206，并跑一组版本比较。

`assets.wotbtools.com` 的兼容切换无需修改 DNS。新的网关服务可随资产 Stack 部署，保留旧服务路由。全量回读和试点通过后，才将已验证索引原子放到资产宿主的 `/srv/wotb-cloud-assets/index.json`。阿里 Caddy 检测到该文件后为资产路径启用云盘网关。暂存索引移出该路径即可恢复原静态服务；在确认能回滚前保留本地原目录和旧版本。Android、Windows 下载和已有比较服务继续使用各自路由，独立验收及切换。

## 无 CDN 直下

设置 `WOTB_CLOUD_TRANSFER_MODE=redirect` 后重建 Compose 服务，或在 `serve` 命令加 `--transfer-mode redirect`。普通 GET 的初始请求仍访问 `/cloud`，网关只返回指向同一对象最终下载地址的 `302`，浏览器从清华云盘获取正文。Caddy 给网关响应提供 CORS，云盘最终 GET 向匿名跨源请求提供 CORS。临时下载地址随请求解析，`302` 禁止缓存。网关继续处理 HEAD、Range 和显式条件请求，所以这些请求仍使用网关出口。网页的显式 Range 无法直下，因为云盘的 `206` 缺少 CORS 响应头。

TX1 部署默认开启该模式，无需开通 CDN。启用前用真实的 JSON、GLB 和贴图验证完整 GET 及加载行为，另用 `Range: bytes=0-0` 确认网关依然返回 `206`。普通 GET 用 `curl -L` 跟随后核对文件 SHA-256。设置 `WOTB_CLOUD_TRANSFER_MODE=proxy` 并重建该服务可回到全量反代。

`/cloud/versions.json`、`/cloud/v/<dataset-id>/...` 与默认 dataset 根路径的正文都取自云盘。schema 2 也提供登记的旧 `/diffs` 文件，动态版本比较仍由其现有服务处理。未启用或索引非法时服务返回 `503`，未登记路径返回 `404`，云盘错误返回 `502`。默认允许 16 路云盘传输，过载时返回 `503`。回滚时原子换回上一份已验证索引，并在回读成功前保留对应云盘共享。
