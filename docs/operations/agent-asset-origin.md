# Agent 3D 静态资产源（asset origin）

> 何时查阅：部署 / 排障 Agent 3D 功能（全场回放、装甲查看器、坦克百科、射击复现）
> 的静态资产取用，或需要更换资产源（origin）时。

Android 历史 APK 的原生远端源、公开下载结果与生产 floor 见[消费者核验记录](android-agent-consumers.md)。

## 边界：运行时不绑定任何基础设施

Playback / Tank Viewer / Armor Viewer / Agent Data 的资产访问只有一条通路：

```
消费方（playbackScene / tankViewer / armorViewer / agentData / replaySource）
    |
    v
assetProvider.bytes|json|url('<logical asset path>')
    |
    v
assetBase()  ← 解析出的 asset origin
    |
    v
配置的 remote asset origin（静态服务器 / 对象存储 / CDN / 镜像皆等价）
```

消费方不含任何主机名、bucket、CDN 或 fallback 决策（`frontend/src/scene/assetProvider.ts`
是唯一边界）。**更换 origin 不需要改任何消费方代码**——改部署配置并重新构建镜像即可。

基础设施选择只出现在本文件与部署配置里，不出现在应用契约中。

## 当前状态

| 项 | 值 |
|---|---|
| Web 资源基址 | `https://wotbtools.com/cloud`，见[发布、验证、缓存与回滚](../../deploy/assets/cloud/README.md) |
| 版本目录 | Web 使用 `https://assets.wotbtools.com/web/g2/versions.json`；阿里根 `https://assets.wotbtools.com/versions.json` 优先返回同一份已发布的 g2 合并目录（未激活 g2 时回退磁盘 `versions.json`），供原生客户端选择版本；每个游戏版本在 `/v/<dataset-id>/` 下 |
| Dataset 通道与别名 | 本机 dataset 列表与正式默认以磁盘 `/srv/wotb-assets/versions.json` 为发布基准；对外根目录优先投影 g2 绑定行。`current` 指向默认 dataset（根路径与未选择 dataset 的客户端继续读取它），超测等预览通道仅在显式选择时使用。旧 dataset ID 可通过 `dataset.sh unlink --dataset <旧 ID> --redirect-to <新 ID>` 指向最新规范 ID 以保持旧书签兼容，并避免多层别名链 |
| Dataset 路由 | `deploy/assets/Caddyfile` 提供 `/versions.json`（`max-age=60`）与 `/v/<dataset-id>/...`（`max-age=300`），根路径继续服务 `current`；`g2.env` 主绑定（`WEB_DATASET`）在已发布 `web-views/g2/versions.json` 时于根 `/v/<id>/*` 交给 g2 网关，根 `/versions.json` 也优先返回同一份 g2 合并目录；`g2.d/*.env` 附加绑定（由 `WEB_PREVIOUS_DATASET`、`WEB_PREVIOUS_ACTIVATION` 与配置文件共同声明）还须对应 `web-views/g2/bindings/<name>` 激活标记存在（公开路径经 `current` 符号链接指向状态目录），未投影时继续读取旧本机数据集；旧布局迁移用 `web_view.py migrate --root /srv/wotb-assets --pin deploy/assets/cloud/g2.env` 把旧投影与旧标记原字节迁入状态并原子改接链接。投影缺失时主绑定与根目录一起回退本机目录数据集。该配置是 Stack 的 tracked 依赖：合并后经 `asset-origin` 指针分支 → Komodo Stack redeploy 生效；验证用 `deploy/assets/verify.sh https://assets.wotbtools.com` 与 `python3 deploy/assets/cloud/web_view.py check --base https://assets.wotbtools.com/web/g2` |
| Web 资产包位置 | 浏览器直连阿里 g2 读取 JSON、PB、车辆和地图封面、UI 图标。TX1 按私有快照将其他普通 GET 跳转到清华云盘，Range 由 TX1 转发。云盘保留完整备份 |
| Android 新版本 origin | Native `AgentAssetProxy` 直连 `https://assets.wotbtools.com`；`/agent-assets` 本机路径保持不变，`/agent-assets/v/<id>/...` 原样透传 |
| COS legacy origin | `https://wotbtools-assets-1478073677.cos.ap-shanghai.myqcloud.com`；旧 APK 与临时回滚使用，桶和对象暂不删除 |
| 包完整性 | 抽查 14 条关键路径全部 `200`（GLB / 碰撞 / tank JSON / 封面 / tanks.pb / models.pb / 底图 / 小地图 / 地形 bin / terrain.json / 场景 GLB / 地表分层 / 卷积贴图） |
| CORS | Alibaba Web origin 已验证允许 `https://wotbtools.com` 与 `https://www.wotbtools.com`，并支持浏览器 `GET,HEAD` |
| HTTP 行为 | HTTPS、Range/206、ETag/304、Content-Type 与缓存头均已验证 |
| Android | 资产基址 = 本机路径 `/agent-assets`（`ANDROID_ASSET_BASE`），新版本由 Native `LocalRuntimeServer` 路由到 `AgentAssetProxy`，使用原生 `HttpURLConnection` 直连 Alibaba 并做 ETag 磁盘缓存；不依赖 CORS，也不经过生产网关。旧 APK 可继续访问其编译时 COS origin；旧 gateway identity 的 `/agent-assets` 兼容反代保持指向 COS |
| COS 桶列举 | `/` 返回 `403`（仅列举被拒，属预期）；匿名对象读为旧 APK 与回滚保留 |
| 本地开发 | **未覆盖** `http://localhost:*`——本地 dev 直连 Alibaba origin 时 GLB/JSON 的 `fetch` 会被 CORS 拦截（见下"本地开发"） |
| Web 配置 | `.github/workflows/frontend.yml` 与 `.github/workflows/frontend-replica.yml` 将 `ASSET_BASE_URL` 固定为 `https://wotbtools.com/cloud`，主副实例替换前均验证目录、正式默认、冻结身份与两类对象 |

## 配置来源与优先级

`frontend/src/scene/assetBase.ts`：

1. `?assets=<url>` URL 参数（开发/运维 override，非空时持久化到 localStorage）。若它已经是
   `/v/<dataset-id>` 的完整基址，则原样使用，不再叠加 `?data=`
2. `?data=<dataset-id>` URL 参数（选择某个游戏版本 dataset，持久化到 `wotb_data_version`）
3. `localStorage.wotb_data_version`（单浏览器 dataset 选择）
4. **生产构建默认 `VITE_ASSET_BASE_URL`**（由主 Frontend 与 TX2 replica workflow 的 `ASSET_BASE_URL` 输入注入，普通用户走这条）；未选 dataset 时读 origin 根 = 服务端 `current`
5. 均未设置 → 未配置：`assetProvider` 抛错，3D 视图显示"未配置资产源"提示

`?assets=`（显式空）用于**清除 override**，回落到生产构建默认。`?data=` 为空 = 默认
dataset（删除持久化选择）。

### 数据版本（dataset）

国际服 Windows 的离线入口为 `tools/wg-assets.py build`。probe 核验来源并提出样本锁，candidate 从已冻结的 Data 生成车辆、研究、PB、弹种和运行时详情，按固定 release 复用已校验的资源。每个候选有独立的 dataset 和 release 身份、输入输出清单、M47 来源证据及逐车差异。一期按锁定的 WGC `11.22.0.6639` 做独立复跑和隔离验收。安装、公开回读、默认切换和中断恢复的操作步骤见 [WG 车辆资产候选](../../deploy/assets/README.md#wg-车辆资产候选)。

资产面按游戏版本维护，而不是只保留一份 `current`：

```
/srv/wotb-assets/
  releases/<release-id>/          # 不可变
  datasets/<dataset-id> -> ../releases/<release-id>
  current -> datasets/<default-id>
  versions.json
```

- 前端在侧边栏顶部 logo 下方提供显式下拉选择（移动端在「更多 → 显示设置」）；切换写入 `?data=` 并整页重载
- `versions.json` 是选择器唯一数据源；`default` 对应 `current`，旧客户端继续读根路径；选择器把所有带 `variant` 的超测/预览通道统一排在常规版本上方，每组内部按版本号降序（`<id>-previous` 与当前同版本项相邻且当前项在前）
- 发布/回滚/目录重建由 `deploy/assets/dataset.sh` 完成（`flock` + 原子符号链接 +
  上游 `WoT-Blitz-Agent` 仓 `tools/asset_release.py` 校验），详见 `deploy/assets/README.md`
- 存储去重：`objects/<sha[:2]>/<sha256>` 保存唯一内容，release 树为对象硬链接（Caddy
  静态伺服不变）；迁移/发布/gc 用 Agent 仓 `tools/asset_store.py`，见
  `docs/asset-store.md` 与 `deploy/assets/README.md`

### 数据版本覆盖范围

**资产包内的运行时数据一律经 `assetProvider`（Web / Android）或 `androidAssetBase()`（Android map2d
OTA）解析**；禁止直接读 `ANDROID_ASSET_BASE` / `VITE_ASSET_BASE_URL`，也禁止手拼
`/glb|/tank|/map|/cover|/research|/tank_images|/data|/tread|/suspension` 路径。
守卫：`frontend/src/data-version-wiring.test.js` 扫描全部 `src`（含 `.vue`），
任何绕过 `assetProvider` 的字面资产路径、直接常量引用都会失败。

跟随 dataset 切换：

- `tank/{id}.json`（含车级 `mechanics`）、`data/tank_cache.json`、`data/shellKinds.json`、`data/tankMechanics.json`（机制三语文案）
- `glb/{id}/*.glb`（3D 回放 / 坦克查看器 / 装甲查看器）与 `suspension/`、`tread/`
- `map/{key}/**`（scenery / terrain / ground / lighting / IBL）
- `cover/`、`tank_images/`（含 `crops.json`）
- `research/**`（配置器 / 科技树 / 模块）
- `ui/**`：客户端 UI 单图元素（国家旗帜 / 勋章 / 技能图标 / 锦标赛 / 大厅图标，2026-11-25 起）。
  坦克目录 25 条素材（9 条 `flag_tank-tree_*@2x` 国籍筛选/页签旗 + 9 张 `flag_tutor-tank_*`
  封面布旗 + 7 条类别/车种图标）经 `/ui/flags/**`、`/ui/lobby-icons/**` 取用；封面用布旗作
  整幅背景（位于坦克图下层，科技树节点卡同用），筛选与科技树国别页签统一 `flag_tank-tree_*`
  （2026-11-27 起；origin 文件集不变）；bundle 内不再保留 `tank-catalog` 图片。
- `map2d/`：Web 地图预览在显式选择 dataset 时 dataset 优先、bundled 兜底；Android OTA
  overlay 走 `/agent-assets/v/<id>/map2d/`

静态 / 随前端打包（**不属于 dataset**，切换不会改变）：

- `frontend/src/data/mapImages.js`：Web 2D 战术底图 canonical（离线 + 逐图校准）；
  BattlePlayback / MapOverview 仍用 bundled；MapPreview 在显式选 dataset 时优先 pack `map2d`
- `frontend/src/vehicle-models/assets`：Tier X dedicated hull/turret webp（演示层资产）
- `frontend/src/assets/tank-portraits`：Tier X 车型图
- `common/research/icons/**`：配置器物品/技能/弹种图标（非图标 data 随 dataset 的 `research/**`；
  图标本身随前端打包）
- `common/tankopedia-tier*.json`：回放本地计算 / HoF / 车型映射的静态参考（不是版本化坦克
  数值；运行时数值来自 `tank_cache` / `tank/{id}.json`）
- `/map-3d-local/**`：本机 2.5D 地图诊断夹具
- WASM parser pin：按 WotbTools 构建固定，与 dataset 正交

缓存与切换语义：

- 切换 = `location.assign` 整页重载；`assetProvider` / `agentData` / `replaySource` /
  `researchCatalog` 的模块级 Promise 缓存随页面重置
- Android `AgentAssetProxy` 磁盘缓存 key = 完整请求路径（含 `/v/<id>/`），不同 dataset 不串
- 查询已从目录移除的版本时，Android 将上游 `/v/<id>/version.json` 的 404/410 传给选择器，并清除旧的版本元数据缓存，选择器据此回到默认版本。临时网络故障沿用缓存；无缓存时返回 502，保留用户选择。
- Android map2d localStorage 索引按 dataset 隔离（`wotb.map2d.index.v1:<id>`；未选择时保留旧键）
- map2d OTA 仍是“不降级”通道：dataset 的 map2d 旧于包内内容时不会覆盖 bundled
  （防 APK 升级后回退）；这是刻意策略

## 部署：接线

官网按包内路径分流。Android 使用阿里资产域名根路径；已发布 g2 投影时，根路径上的绑定 ID 与目录由阿里 Caddy 转给 g2 网关及 g2 目录，因此未更新的旧 APK 也能读取当前 OT12；投影缺失时两者一起回退本机目录数据集。仅变更 Web 视图时不改原生配置。Web 由 tracked workflow 配置；Android publish readiness 从已验证 immutable release tag 的 `AgentAssetProxy.kt` 解析候选 origin，并由 `android_contract.py` 的 `REVIEWED_REMOTE_ASSET_ORIGINS` 做 allowlist 校验。下列步骤用于**更换生产 origin**：

1. 在 `.github/workflows/frontend.yml` 与 `.github/workflows/frontend-replica.yml` 中将 `ASSET_BASE_URL` 更新为同一公开 origin：

   ```
   ASSET_BASE_URL = https://wotbtools.com/cloud
   ```

   必须 `https://` 开头且**不带结尾 `/`**；`frontend.yml` 的 "Validate production
   asset origin" 步骤 fail-closed 校验 HTTPS 与无尾斜线格式。

2. **触发一次 Frontend 工作流**（新 commit 或 `workflow_dispatch`）。资产源与 Sponsor 内容指纹均是构建期输入，
   已计入镜像身份：`identity = sha256(source SHA + "\n" + ASSET_BASE_URL + "\n" + sponsor_fingerprint)[:12]`，tag 为
   `sha-<identity>`（沿用既有 `sha-<12 hex>` 契约）。因此**只改 `ASSET_BASE_URL` 或 Sponsor pin 也会
   得到新 tag、必然重建**——不会被"镜像已存在"复用而停留在旧 origin。复用检查与该镜像的
   发布校验都会按 bundle 内容自证 source SHA、origin 与 Sponsor 内容一致（见下"发布边界"）。

3. 若同时更换原生资产域名，Android 同步更新 `AgentAssetProxy.kt` 中实际使用的远端 origin 常量、`scripts/android-release/android_contract.py` 的 `REVIEWED_REMOTE_ASSET_ORIGINS`，以及对应的 origin 解析测试；增加 Android 版本号。release readiness 必须继续从已验证 staged tag 源码解析 origin，不要在 workflow 中写死当前生产 origin。`ASSET_BASE_URL` 只包含公开 origin，**不放任何密钥**。

### 发布边界（frontend image，TX2 本机构建 → Tencent TCR）

Frontend 镜像在 **TX2** 上由本机构建脚本 `deploy/tx/build-frontend-from-gitee.sh`
构建并发布至 Tencent TCR，随后由 **TX1**（`.github/workflows/frontend.yml`）与 **TX2**
（`.github/workflows/frontend-replica.yml`）分别按 immutable digest 拉取部署（详见下节），当前流程是：

1. **TX2 本机构建**：从 Gitee 取得 exact SHA 的源码后在 TX2 构建镜像（不写 registry）。
2. **发布前验证本地 image identity**：对**任何 registry 写入之前**的本地产物验证
   source SHA / `ASSET_BASE_URL` / WASM / 期望静态文件（`verify_frontend_image`）。
   WASM 不是"文件存在 + magic"而是 **commit-addressed 身份核对**：从该 source commit 的
   `deploy/agent/source.json` 读 `ref` 与 `artifact.release`，要求镜像内恰好只有
   `/wasm/<ref>/`，其 `fingerprint.json` 的 `upstream_commit` / `tag` 与之一致，
   且 stable `/wasm/wotb_replay_wasm.js` 不存在。
3. **发布 immutable tag 到 TCR**：`docker push` 每次超时 600s、最多 3 次、
   仅瞬态失败重试；对 immutable tag 幂等（registry 内容寻址，重试只补传未完成的
   blob），超时或预算用尽即 fail closed。
4. **查询远端 digest**（`lookup_remote_digest`）：immutable tag 已存在（reuse 路径）时
   不重建，直接 `docker pull` 该 `image@digest` 并跑同一套 `verify_frontend_image`。
5. **下载并复检**：新建发布路径在 push 后也按 `image@digest` 执行 `docker pull`，对
   **下载后的产物**再次运行 `verify_frontend_image`；发布不可读或复检失败即 fail closed
   （发布 run 终止，不产生可部署的 digest 输出）。
6. **生产部署使用经过验证的 digest**：TX1 通过 `TX_FRONTEND_IMAGE_REF=...@sha256:...`
   部署该 digest，TX2 由 `frontend-replica.yml` 解析同一 immutable tag 并按 digest 部署
   （见 `docs/operations/ci-supply-chain.md` §5）；frontend 不再发布或依赖 `latest`
   （旧 GitHub runner 构建与 `crane cp -> :latest` 流程已退役，不作为当前流程描述）。

主站和副站在替换前都用 `web_view.py check` 核对官网资产，时限为 90 秒。直连检查在目录、默认版本和 g3 身份通过后，并行检查至多三个绑定。每条链仍验证重定向、实际模型、Range 及清单一致性。每个检查进程同时只下载一个挂件索引。任何异常或超时都阻止替换。排查时先对照工作流中的失败步骤和公网版本，再按[官网资产分流说明](../../deploy/assets/cloud/README.md)复测。

### TX2 本机构建车道（build-frontend-from-gitee.sh）

- GitHub 是 release authority，不再承担 Frontend Docker build / TCR 大镜像上传；
  独立同步 owner（`gitee-mirror.yml`，不参与发布 run）把 exact GitHub SHA 同步到 Gitee，
  GitHub 侧只把 TX builder 脚本、轻量 Agent WASM archive（`deploy/agent/source.json` 锁定）
  与可选 pinned Sponsor bundle 暂存到 **TX2**。
- `deploy/tx/build-frontend-from-gitee.sh` 在 **TX2** 上复用 production Gitee clone 的 host build lock
  （与 TX1 Business API 缓存及锁分离，并与 TX2 主机维护锁 `/opt/wotb-tx2/.deploy.lock` 互斥）；source 物化只从 Gitee main 历史取得
  requested exact SHA：保留 12 次 × 15 秒等待模型，等待耗尽即 fail closed，
  不使用源码 bundle 或 TX→GitHub 后备。
- 随后创建 exact-SHA worktree、用 SHA256 验证 WASM、在 TX2 构建镜像，并在任何 registry 写入前
  校验 source SHA / `ASSET_BASE_URL` / WASM / 静态文件；推送至 TCR 后，由 **TX1**（`frontend.yml`）与
  **TX2**（`frontend-replica.yml`）分别按经过验证的 `...@sha256:...` digest 部署。

### 前端边缘 nginx 与 SPA 缓存契约

- 两份前端配置均将 `/download`、`/download/android`、`/download/windows`（含尾斜杠）精确匹配至不缓存的 SPA HTML。Android 清单、APK 及 Windows 信任记录仍由静态路径提供，缺失时源站返回 404。Caddy 继续负责公网 APK/VCDIFF 分发。

- 线上边缘配置是 `deploy/tx/nginx/frontend.conf.template`（Caddy 终 TLS 后整站转
  `wotb-frontend:80`，由 frontend 镜像的 nginx template entrypoint 渲染）；镜像内的
  `deploy/nginx/nginx.conf` 只是烘焙副本，运行时被同路径覆盖，**不得据它判断线上路由**。
- **SPA 缓存策略（frontend 部署即生效）**：`location = /index.html` 固定
  `Cache-Control: no-cache, no-store, must-revalidate`（新 bundle hash 部署后立即生效）；
  `location /assets/`（Vite 内容 hash 产物）固定
  `Cache-Control: public, max-age=31536000, immutable`，且 404 不 fallback 到 index.html；
  `location ~ ^/wasm/[0-9a-f]{40}/`（commit-addressed Agent WASM）同样 immutable——URL 即
  内容身份；只锁 40 位 commit 目录，不给 `/wasm/` 根目录统一 immutable（stable 路径已废除）。
  改缓存头会影响用户能否看到新前端版本/新引擎，改动需在 `?view=hof-admin` 等页验证。
- 反向代理路由：`location ^~ /api/ai/` 反代到 `${AI_UPSTREAM}`（Yecao ai-service
  `10.20.0.2:8089`，仅 WireGuard，不重写 path），固定 `proxy_read/send_timeout 1120s` +
  `proxy_buffering off` + `gzip off`（SSE）；其余 `/api/` 120s 且显式 `gzip off`，没有按 IP 限流的回放专用 location
  （preview/export/performance/processing/export jobs 均已删除；真实 IP 信任由
  `deploy/test-nginx-real-ip.sh` 守护）。`TX_AI_UPSTREAM` 与 `TX_BACKEND_UPSTREAM` 一样在
  `deploy/tx/deploy.sh` fail-closed。
- 静态资产压缩：两份前端 nginx 配置仅对静态 HTML/JS/CSS/JSON/XML/SVG/WASM 启用 `gzip on` + `gzip_vary on` + `gzip_proxied any`（`gzip_comp_level 5`、`gzip_min_length 1024`），由 `deploy/test-nginx-android-route.sh` 在 `generic` / `tx` 双配置容器内结合 `Via: 1.1 Caddy` 校验响应头、gunzip 一致性及 `/api/`、`/api/ai/` 的 `gzip off`。

### 验证（不需要凭据——公开读）

```bash
B=https://assets.wotbtools.com
curl -sI "$B/index.json" | head -1                                  # 期望 200
curl -sI "$B/data/tank_cache.json" -H "Origin: https://wotbtools.com" \
  | grep -i access-control-allow-origin                             # 期望回该 origin
```

线上：打开站点 → 坦克百科 / 全场回放出图出模型；DevTools Network 中 GLB / JSON 请求
指向该 origin 且为 200、无 CORS 报错；"未配置资产源"提示消失。

## research 资产包数据语义（canonical 摘要）

- **数据源是本机客户端解析**：上游 WoT-Blitz-Agent 仓 `tools/export_research_loadout.py`
  重导出，版本锚 `meta.json.gameVersion`；不是 BlitzKit。
- **BlitzKit（BK）可参考范围**（2026-10-27 用户第二次裁定）：除隐蔽系数外均可参考，
  隐蔽/技能数值仍以客户端为准。**四项不照抄（BK 数值不得直接采用，
  一律以客户端解析结果为准）**：无角色的 1.05 兜底、火药 +30%、
  漏电台/油箱重量、124 号装备。
- **物品可用性按客户端 `vehicleFilter`**：同一 include 块内所有条件 AND
  （如 ration = 6-10 级且苏联）；`<isAbility/>`（战斗内技能）不进装配池；
  `ids` 规则用模块条目键补出的 `nation:stem`。过滤结果只决定物品池，
  不参与数值公式。
- **乘员语义分域**：`crew-skills.json` 的「全部技能 7 级」是回放/AI 投影口径；
  百科配置器使用客户端 `avatar.xml` 导出的 `skills.json`（20 项技能 class 归属 +
  per-level 效果参数，默认 0 中性基线，1–7 级切换，效果全局生效）。两套语义
  不得互相套用；技能数值只读 `skills.json.effects`，禁止在组件里写死百分比。
- **Vite 不监听 `common/`**（在 `frontend/` 之外）：重新导出图标数据后必须重启
  `pnpm run dev`；资产包由 `serve_asset_pack.mjs` 直接读磁盘，替换后刷新即可。

## 发布：生成与上传资产包

资产包由上游 `WoT-Blitz-Agent` 生成（本仓不产出游戏资产）：

```bash
# 需游戏客户端在场（地图注册表源）
wotb-agent dump-map-index > map_index.json
python scripts/export_asset_pack.py --map-index map_index.json   # 产物 release/asset_pack/
```

产物布局（契约 §13；`manifest.json` 附全量 sha256）：

```
index.json                     # 数字 id → key/space/display（前端一次性装载）
glb/{tank_id}/{model,collision}.glb
tank_images/{id}.webp
data/{tanks.pb,models.pb,tank_cache.json,data_version.json,tankMechanics.json}
map/{key}/{ground,mini}.webp  terrain.u16.bin  terrain.json
map/{key}/{scenery.glb,ground.layers.json}  map/{key}/ground/*.webp
```

旧 APK 保留已有 COS 对象。禁止把新资产发布到 COS 桶根目录。清华云盘保留完整备份，阿里小文件对象库与 TX1 快照按同一清单发布。

- **COS 读权限**：为旧 Android 客户端与临时回滚保留匿名读。Android `AgentAssetProxy` 从阿里匿名读取，Web 使用 `/cloud`。
- **CORS（Web 端必需）**：`assetProvider.bytes()` / `.json()` 走 `fetch()`，跨域需要 CORS
  响应头。Alibaba Web origin 允许 `wotbtools.com` 与 `www.wotbtools.com` + `GET`/`HEAD`。
  封面图经 `<img>` 加载不需要 CORS，但 GLB / tank JSON / terrain 都走 `fetch`——
  "只配了图片可用"是常见误判：封面能出、模型和地形全挂。
  把站点换到新域名/新端口时，**必须同步加 CORS 规则**。
  Android 不受此约束：请求经 `AgentAssetProxy` 在原生层发起（CORS 是浏览器机制），
  因此桶白名单**不需要**也不应放行 App 本机 origin（3.0 起 `http://127.0.0.1:21653`，2.x 为 `appassets.androidplatform.net`）。
- **缓存**：文件名不含内容哈希。用较短 `Cache-Control` TTL，或换包时切换路径前缀
  （如 `/v3/`），否则用户会长时间命中旧包。Android 侧由 `AgentAssetProxy` 的
  ETag 条件请求 + 本机缓存自管，不依赖对象缓存元数据。

### 本地开发

CORS 未覆盖 `http://localhost:*`，本地 dev 直连该 origin 时 GLB/JSON 会被拦。两种做法：

- 用本地镜像：把包放本地静态目录，`VITE_ASSET_BASE_URL`（或 `?assets=`）指向它；
- 或给桶加一条 localhost 的 CORS 规则（仅开发便利，注意不要放宽到不可信源）。

## 凭据与安全

**前端与 CI 都不需要桶凭据**：`ASSET_BASE_URL` 是公开 origin，浏览器匿名 GET。
上传凭据只用于**发布侧**（生成包 → 上传），不属于运行时链路。

- **绝不提交凭据进仓库**：本仓是公开仓库，提交即等于泄露。凭据也不要写进 Issue /
  PR 正文或评论——只走本地环境变量或密码管理器。
- 交付/轮换走**安全渠道**（企业 IM 私聊、密码管理器），不要发到公开群、工单或聊天窗口。
- 当前发布凭据归属子账号 `100053279232`（`wotbtools-asset-publisher`），权限为**该桶整桶
  读 + 写（含上传、分块上传、删除）**——含删除，属较高权限，仅限可信范围使用。
- 该密钥可能同时被既有发布流水线使用：**禁用或轮换会同时影响对方与原有业务**，
  需提前约定更换窗口。
- 上传脚本从环境变量读取凭据（`COS_SECRET_ID` / `COS_SECRET_KEY`），不落盘、不入库。

## 炮口预设的本地回放验证

在仓库根目录用 Node 24、前端依赖和本机 Chrome 或 Chromium 运行。发布目录需要已核实的 `version.json`、`manifest.json`、`gun-effects/index.json` 和索引引用的全部炮口 GLB。先验证清单摘要，再按清单核对索引和模型的大小与摘要。若从另一个快照提取单个样本，只有字节与目标发布完全一致时才可用于这个检查。

```sh
node frontend/scripts/browser-attachment-rollout.mjs --muzzles /path/to/release
```

浏览器从第 3 秒发射，比较连续播放与按逆序清空重建后的 RGBA 缓冲，检查并发两发、到期退役、回到发射前及销毁。报告按文件列出层数、采样次数、可见次数与无可见像素的相对时刻 `emptyAt`。任一预设不完整或所有样本都不可见时输出 `review` 并退出 2。清单不符、无绘制提交、重建结果不同或 WebGL 出错时直接失败。固定相机和背景只用于同环境复验，无法判断原生客户端效果或实际命中。

## 挂件候选包验证

按数据集分批启用挂件前，先上线能读取两种入口的消费端。保留原发布的完整索引和对象。对每个拟切换的数据集单独核对以下两份输入。

- 回退基线目录包含已核实发布身份的 `version.json`、`manifest.json` 和 `attachments/index.json`。检查清单摘要、索引摘要和旧文件的清单引用。默认只查旧包引用。双包检查还需要旧包原始的 `attachments/parts/`。
- 候选目录是 Agent 导出的 `attachments` 目录，包含 `inventory.json`、`index.json` 和 `parts/`。保留导出的原始字节。检查索引与所有引用的 GLB 摘要、装配位置、已有状态及变体、场景与动画的归属。

用 Node 24 和已安装依赖的 `frontend` 在仓库根目录运行。两种浏览器模式都需要本机 Chrome 或 Chromium。

```sh
node frontend/scripts/verify-attachment-rollout.mjs /path/to/previous-dataset /path/to/candidate/attachments --browser
node frontend/scripts/verify-attachment-rollout.mjs /path/to/previous-dataset /path/to/candidate/attachments --compare-browser
node frontend/scripts/verify-attachment-rollout.mjs --camouflage /path/to/candidate/camouflage --browser
node frontend/scripts/browser-attachment-rollout.mjs /path/to/sample/sample.json
```

`--browser` 只渲染候选。`--compare-browser` 额外按旧发布清单核对每份回退 GLB 的大小、摘要、场景和动画归属，再分开渲染两包。两份报告分别位于 `rollback.rendering` 和 `rendering`。相同相对路径可能对应不同字节，禁止把两包放进同一个目录。

退出码 1 表示输入、兼容性检查或浏览器执行失败。退出码 2 表示报告为 `review`，需核对新增的部分支持标记、首帧零绘制或条带采样无有效索引的记录。退出码 0 表示所选检查通过。命令只做本地验证，不上传文件或改动版本目录。

- `newPartial` 按挂点统计原有入口从完整支持变为部分支持的次数。旧部件没有状态时，以旧默认入口与候选各可选状态逐一比较，不重复计算默认入口。装配级 `partial: true` 对整套生效，状态级布尔值优先于部件级标记。
- `candidate.support` 按 GLB 场景统计上游可选的 `wotbPreviewSupport`。旧包不带此记录时 `scenes` 为 0，不能据此推断全部支持。检查来源、标记、未绑定通道及粒子诊断。浏览器的 `rates` 单独记录速率粒子按朝向展开后的预期网格、实际构建数、隐藏数和首帧颜色绘制提交数。构建缺失或可见网格未提交时查看 `missingRates`。提交绘制不能证明每个像素可见。
- 对可选的 `wotbNestedRates`，只接受版本 1。先部署支持该字段的消费端，再分数据集启用资源。浏览器报告中的 `rates.nested` 统计已构建的子发射网格，`rates.children` 是各场景累计的子粒子实例数。每个不同出生时刻选择一层，镜头对准首个出生点，开关子发射器并比较颜色缓冲，再从 10 秒后倒带读回。检查 `nested[].samples` 与 `changed`，没有像素差异的场景需要复核。该检查不能证明逐粒子视觉等价。`rates.invalid` 单列不符合契约的嵌套层或容器数量。即使非法朝向无法产生预期网格，也必须出现在 `missingRates` 并触发复核，其他有效层继续显示。
- `addedPartial` 统计新增挂点或原有状态列表之外新增的受限状态。两组任一非空均需复核。已存在且未变化的部分支持不计入这两组。
- 浏览器按文件和场景去重，在合成挂点上单独加载每个部件，逐个指定变体并显式展示车库专用部件。此步骤不验证车辆所有模块组合、完整车库或真实命中。
- 在挂件报告读 `candidate.limitations`，在涂装报告读 `limitations`。每条对应实际 GLB 文件和场景编号，附状态、来源、是否有未决动作、未绑定通道数和非零受限粒子计数。同一个场景可能叠加多种限制。按文件和场景去重后再统计，不能把原因次数或共用同一模型的车辆数当作场景数。旧包缺少源诊断时仍要单独查索引和实际绘制。
- 先部署支持新字段的消费端。遇到 `wotbAttachmentRelayPeriod`，部件按首轮与重复段独立采样。周期和片段时刻须一致。遇到成对的 `countSegments` 和 `countVariationSegments` 时，按层时间计算每个完整步的发射数，不能将容量上界直接当作常量速率。`rendering.rateBirths` 记录可见曲线层的实际实例数，并核对首尾出生附近的像素贡献和倒带结果。缺少预期像素变化时要求复核。`unchanged` 列出没有像素差异的采样秒值，`detail` 同机位提高四倍分辨率重验，`isolated` 再排除其他网格。后两项只用于定位，不能清除原始组合画面的复核标记。该检查不提供原局的随机数或车速观测。
- `rendering.droppedCurves` 按场景、父节点、层序号列出超出顶点着色器预算而舍弃的曲线。短尺寸曲线在常规表放不下时可换用每轴 8 键的表，两轴都不超过 8 键才可用。仍需降级的场景计入受限清单。`meshBirths` 与 `spriteBirths` 分层记录 `layerChecks`，任一被抽取的层没有回调观测时要求复核。
- 调试曲线层时，如果放大后仍没有颜色变化而单独绘制有变化，检查 `rateBirths[].occlusion`。工具在同一时刻、机位和距离下，先找到能恢复颜色差异的不透明网格，再反向只加回该网格。两项对照均成立时记录网格、父节点和材质。另从水平相反方向等距复验，记录 `oppositeVisible`。该诊断不证明唯一因果，也不代替整车原机位的检查。
- 用 `browser-attachment-rollout.mjs /path/to/sample/sample.json` 调试单个导出时，清单所列场景必须覆盖模型并通过轨道验证。带有蒙皮归属的单次延迟启动片段按实际时钟比对启动点、片段中部及结束前的姿态，再逆序采样。不会越过未知的片尾回调生成预期动作。
- `rendering.partialScenes` 记录浏览器报告为受限的文件、场景和状态。挂件的 `runtime.scenes[].registrations` 逐挂点、状态和变体核对登记声明与回退状态。相同判断按车辆归组。共用同一文件和场景的登记只绘制一次，有完整声明时优先用它实测。回退未实跑时 `rollback.partial` 为 `null`。未声明的限制、相对回退新增的限制，或受限总数与逐场景明细不符时都要求复核。已有声明且回退不变的限制保留记录。
- 对单件首帧零绘制，`companions` 按登记、状态、挂点和文件组合选择真实装配复测。只组合入口唯一的同挂点部件。即使组合有绘制也保留单件记录，按源开关解释，不能直接据此启用。
- `--camouflage` 读取完整涂装导出目录中的 `inventory.json` 和 `index.json`。逐登记检查预设的全部选择器，按文件和场景去重绘制。单独的 `sample.json` 模式适用于 Agent 的 `--sample` 导出。检查含定时透明度变化的 `fades`，覆盖重入、重叠、淡出保持及倒带。此时不使用生产资产服务。
- `motion` 根据每个动画的 `extras.wotbMotionBinding` 核对源轨道、目标节点和通道。缺失目标和完全没有绑定的骨架分开统计，未声明该字段的旧动画不计入。独立核验所有 glTF 动画与场景的归属。schema 2 还要用当前场景网格实际引用的蒙皮和 `skins[].extras.wotbJointUids` 逐关节重建预期目标。只有在完整核对后才能将当前骨架之外的通道计入 `outsideSkinChannels`。其中的非有限值另列 `nonFiniteOutside`，不能流入动画采样器。
- `wotbPathStripes`、`wotbNestedRates` 与 `wotbMaterialFade` 的扩展需配套查看器。前两者分别在 `paths` 和 `nested` 中按来源及材质分组读回像素。单次关节拖尾使用整个有效窗口内的七个等分内点，`transparent` 单列所有有效顶点透明度均为零或没有顶点的时刻，仍校验开关前后及倒带结果。任何组没有可见样本，或任一可见样本无像素差异，均需复核。
- 按场景检查卸载后渲染器统计的几何体和纹理数是否恢复。对包含条带的场景，`history` 记录中距离机位的绘制索引数。脚本按相同目标时刻核对两个实例在连续播放、前跳、倒带和换相机后的条带顶点。空索引需要检查细节层级和发射时间。两包分别检查各自的时序一致性，画面等价仍须人工确认。

核对[验证记录](../research/scene-motion.md#挂件资源包切换与回退)和产品验收结果后，按已有资产发布流程切换已验收的数据集。索引和 GLB 必须属于同一份发布。回退时将对应数据集恢复到保留的旧发布，重新打开查看器并核对版本、状态列表、播放和卸载。不要单独替换某个共享 GLB 或让两个版本同时驱动同一部件。

### 切换前核对旧版与候选

同一版本号可能对应不同的商店构建和 SmartDLC 槽位。先固定待替换的发布身份和原始字节。三类资源分别运行，只读本地目录。每次只给一个完整的候选目录，不要在里面放报告。使用 Node 24、当前检出的前端依赖和本机 Chromium。

```sh
node frontend/scripts/verify-appearance-transition.mjs /release attachments /candidate/attachments --browser
node frontend/scripts/verify-appearance-transition.mjs /release camouflage /candidate/camouflage --browser
node frontend/scripts/verify-appearance-transition.mjs /release garage /candidate/garage --browser
```

- `/release` 需要已从目标发布核实的 `version.json`、`manifest.json` 与相应子目录的 `index.json`。涂装还要取同一发布的 `camouflage/{catalog,patterns,masks,icons}.json`。旧版媒体文件先检查清单引用。挂件使用 `--browser` 时还要提供全部旧版 `attachments/parts/*.glb`，两包都会实际读取、验证和绘制。涂装和车库只绘制候选。去掉 `--browser` 只做文件和场景检查。
- 给 Agent 导出器传入匹配构建的常规本地化和匹配槽位的动态本地化目录，两者分别用 `--localizations` 指定。外观登记不变时也需要核实原有文案是否保留。候选必须保留原始 `inventory.json` 和全部登记文件。拒绝链接、漏列、多余文件和字节不符。涂装使用 Agent `--runtime-from` 生成的运行目录。完整源导出仅用于离线追溯。挂件检查完整 `effects/` 引用，含场景、几何、动画和图集。
- `transition` 记录回退清单、双方索引、候选清单摘要，以及按相对路径统计的文件变化。文件计数和字节总量均不含清单自身。区分 `missingKeys` 与按真实选择器得出的 `lostChoices`。`lostLabels` 列出既有语言字段缺失或变空的条目，允许正常翻译更新。另查投影外观、车辆绑定、图案、缩小纹理、封面、图标、预设和状态。车库单独查入口、默认选择、锚点与既有缩略图。`newPartial` 对照已有状态，`addedPartial` 列出新增受限状态。`previousState` 为 `default` 时，旧版只有静态预览，为 `null` 时，旧版没有对应预览。挂件的装配差异、受限状态和运行时诊断见 `scenes`。`scenes.fromStatic` 是 `scenes.newPartial` 中用旧静态预览对照新状态的子集，不重复计数。
- 涂装的 `lostMasks` 对照旧版 `masks.json` 的键。对摘要有变化的 `vehicles/<id>.json`，请在旧包目录中提供对应文件。工具按旧清单验证它，再按材质名对照带 `decalmask` 的整组绑定，包含 PBR 遮罩、通道和缩放。删除、改变或新增冲突行都会进入 `changedMaskBindings`。`changedVehicleInputs` 单列 `vehicle`、`vehicleTiling` 和 `textureTransform` 的变化，这些字段分别影响外观覆盖选择、平铺有效性和部件缩放。缺少变更前的车辆正文时列入 `unverifiedVehicles` 并返回 2，摘要不符返回 1。绑定变化需要结合查看器核实，预设 GLB 的绘制测试不能证明投影涂装完整。
- 返回 1 表示输入或检查出错，2 表示需要复核。返回 0 只说明本次所选检查通过。`sameBuild` 比较发布清单的 `data_version.client_build` 和新旧索引的 `gameVersion`，不证明补丁、动态本地化或素材来源一致。`oversized` 只检查候选 JSON、PB 和清单的 20 MiB 单文件限制。还要对最终完整数据集跑发布校验，检查总清单是否超过 4 MiB。
- 实际切换前保留旧 release、目录和 Web 快照，在隔离环境复演发布、回读和回滚。对照根路径、版本化入口与原生客户端实际读取的版本。涉及旧客户端无法消费的新字段时，先确认旧端仍能拿到兼容包。对当前默认 ID 执行 `dataset.sh link` 会立即改变默认内容，即使省略 `--default` 也不能用于隔离演练。

### 独立预览整包的本地验收

替换现有数据集时，外观包的客户端构建必须与目标发布一致。若只有另一渠道的同版本客户端，先用该客户端的独立冻结快照、对应补丁和本地化完整重建所有模块。另选未使用的数据集 ID、非空 `variant` 和新 release。不能只改版本字段或把新外观塞进旧目录。

在 Agent 导出工具版本与整包一致的环境中，将其 `tools` 和 `tools/wotbtools` 放入 `PYTHONPATH`。由 Agent `export_data_version.py full` 生成带 `version.json` 的本地整包后，使用 Node 24、安装好依赖的前端和下列命令。参数依次为冻结的版本目录、该目录的默认回退包、新预览包、导出时使用的快照清单。

```sh
python tools/scene-motion/verify_preview_release.py \
  /frozen/versions.json /release /work/pack /frozen/snapshot.json \
  --also-catalog /frozen/g2.json --also-catalog /frozen/g3.json --browser
```

- 脚本只读文件，在内存中向每一份目录加入候选。保留当前默认项和所有原有条目，拒绝已占用的 ID、release、缺失预览标记或与默认发布不一致的回退基线。`--also-catalog` 可重复，用于额外核对不同入口的目录。运行前分别获取原生、Web 和云端的实际目录，不能用同一份文件代替不同入口的回读。
- 公开目录省略了旧版别名和部分保留的 release。没有同批冻结的路由清单时，目录模拟只能证明已列条目不变，`routeEvidence` 为 `missing`，总结果至少为 `review`。单次 404 也不能证明路径未占用。
- 有权读取实际部署目录时，可用 `--routes /frozen/routes.json` 传入一个 JSON 数组。按主目录和各 `--also-catalog` 的参数顺序每个入口一项，缺失项写 `null`。每项包含 `catalogSha256`（对同批 `versions.json` 使用 `web_bindings.digest(web_bindings.catalog_bytes(doc))`，对应报告的 `originalSha256`）和三个名称数组 `datasets`、`aliases`、`releases`。从实际目录、Web 绑定和快照收集全部占用名称，包括旧书签的兄弟链接、保留的历史发布以及未列入公开目录的路径。不要传入私有分享地址或凭据，也不要直接从公开目录推导这些数组。即使两个入口的目录相同，也要分别核实别名。清单与目录摘要不符仍待复核。匹配时，候选 ID 或 release 与任一已有路由重名即拒绝。
- Agent 按完整模式核对候选文件和模块。再由 Web 端校验清单格式、总清单及每个小对象的容量。脚本比对候选记录与所给 `snapshot.json` 的原始字节摘要。快照本身的客户端来源、文件验证和补丁适配仍由采集和导出阶段负责。
- 三类外观分别运行上节检查，核对报告对应的回退发布、候选客户端、索引和清单。加 `--browser` 时回退包须备齐旧挂件模型。完整 JSON 报告中的 `review` 和退出码 2 保留需要复核的差异，包括跨构建对照。即使目录模拟成功，也不能据此替换同 ID 的旧包。校验错误或报告不完整时不得使用结果。
- `presets` 按模型文件读取导出器生成的 `model.json`，单列缺少说明及跳过的挂装记录。无匹配挂点时，场景本身可能未标为受限。说明缺失或出现跳过记录时需回看原始场景。
- 该命令不写版本目录、不发布、不改变线上缓存或现有指针。实际开放预览前还要验证候选所在的真实资源入口、版本选择与下线回退、旧安装包兼容、画面和性能。

### 车库、地图及外观包的交叉验证

车库目录应包含 Agent 原始导出的 `index.json`、`inventory.json` 和每个场景的 GLB。涂装包可以使用完整导出或由同一次导出生成的 runtime 目录。正式切换前，单独核对模型文件、索引和数据集来源，运行包不得混用其他版本的纹理。地图使用同一客户端生成的源盘点和 `export_map_glb.py --scenery-only` 目录。

```sh
node frontend/scripts/verify-garage-rollout.mjs /path/to/candidate/garage --browser
node frontend/scripts/browser-scene-playback.mjs /path/to/scenery --maps /path/to/source.json
```

- 车库先对照索引锚点和进场片段，按通道在延时、终点前后和回看位置独立插值。报告的 `visibleMotions` 只统计可见运动组件，不能由这个数推算全部场景的可启动片段。运行阶段检查动画网格是否实际提交。
- `--maps` 由源盘点取得每个地图 ID 对应的文件。第一次登记时冻结本地 GLB 摘要，所有复用的变体都核对同一份字节。该摘要不替代发布清单。单独装配场景不会加载地形，也不生成破坏证据。用 `pool.expanded` 和 `pool.slots` 对照展开与复用数量。核验比较使用同一时钟、纹理和着色器。
- 外观报告分别列出 `rates`、`sprites`、`meshes` 的预期、构建、隐藏和提交数量。`missingRates` 或 `missingLayers` 不为空时仍需复核。`pulses` 记录首次与后续发射的开关像素对照，区分有颜色贡献和透明样本。显式设置 `WOTB_BROWSER_GPU=1` 可在本机 Chrome 使用硬件加速。
- 预览能力按包核对。除了 `wotbMotionClock`、`socketStepPoses`、`singleLoop` 和车库动效，片段的 `frameOffset`、`restartFrame`，粒子的 `motion.schema=2`、`follow.schema=2`、`effectCues`、`socketForces` 和 `parentBurst.sameTick` 也要求实际消费端具备对应能力。核实 Web 和安装包覆盖范围后再决定能否启用候选。未携带字段的历史文件继续走兼容路径。候选验证只读，退出码 2 或未归因的限制均需复核。不能用某一层的成功证明整包可以发布。复跑和已知限制见[场景验收](../research/scene-motion.md#片段重入与粒子出生时间)。
- `rendering.motionPoses` 对照原始访问器插值和实际骨骼。按 `effectCues` 核对启停前、当刻、之后和倒带。`meshBirths` 和 `spriteBirths` 的 `checks` 统计有逐步参考的时钟比较，`samples` 是同机位开关对照次数，`changed` 是影响颜色的次数。可提交但受遮挡、透明或不在当前 LOD 的层不会保证改变像素。按场景检查样本覆盖，不能仅凭总提交数判断画面正确。

## 覆盖与回滚

- 单浏览器覆盖：`https://wotbtools.com/?assets=https://other-origin/`
- 回到生产默认：访问 `?assets=`（显式空，清除 override）
- 回滚：Web 将主 Frontend 与 TX2 replica workflow 的 `ASSET_BASE_URL` 改回上一个 origin 并重建镜像；Android 如需回滚，改 `REMOTE_ASSET_BASE` 并按 Android 版本规则发布新 APK。旧 APK 仍使用编译时的 COS origin，旧镜像 tag 与 COS 对象保留。

## 未来更换 origin

> Web 使用 TX1 分流，Android 使用 Alibaba asset origin；COS 仅保留给旧 APK 与临时回滚。更换 origin 时同步更新两份 Frontend workflow、Android Native 远端 origin 常量、`android_contract.py` 的 `REVIEWED_REMOTE_ASSET_ORIGINS` allowlist、对应解析测试及本文件。Android readiness 会从 immutable staged candidate 源码取值，workflow probe 保持动态，不复制当前 origin；保留旧客户端兼容，直至明确结束退役窗口。

## 相关

- `frontend/src/scene/assetProvider.ts` —— 唯一边界（logical path → origin → bytes/JSON/URL）
- `frontend/src/scene/assetBase.ts` —— origin 解析与优先级
- `frontend/src/scene/assetBase.test.js` —— 优先级与空值语义的回归测试
- 上游 `scripts/export_asset_pack.py`、`scripts/asset_manifest.py` —— 打包与清单
