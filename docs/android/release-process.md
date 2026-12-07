# Android 发布

## 阿里云候选下载源（#801）

Stage 将同一份签名 APK 写入阿里云和清华。生成的差分也写入两处。客户端与 manifest 继续使用主站的稳定下载 URL，TX 仍将流量导向清华。每个产物分别通过阿里云直链和稳定入口检查 HTTP 200、实际大小、完整 SHA-256 和尾段续传字节。稳定入口还要返回该文件对应的清华分享地址。已有 staging evidence 引用的差分验证失败会阻断重跑；首次生成的可选差分仍可退回全量包。

Stage 在主包回读、建 tag 和 staging 身份核验后，按作业启动时刻计算差分剩余时间。预算扣除 checkout 上限 5 分钟、写入与回读 staging evidence 的 15 分钟，以及步骤切换的 2 分钟。准备差分、两个云端上传、TX1/TX2 分发和稳定入口回读均有独立时限，总和受剩余预算约束。TX1/TX2 经固定主机密钥的 SSH 接收指令，从清华分享地址把差分下载到各自的临时目录，再在宿主部署锁下核验长度和 SHA-256 并原子落位。Staging evidence 仍通过 SSH 传输。预算不足时，首次候选直接生成全量包记录；已有差分记录则明确失败，已有全量包记录可直接复用。

首次双写前按[资产源操作说明](../../deploy/assets/README.md#android-candidate-download-origin)准备受限 SSH 上传身份、目录与 Caddy 服务。缺少必需配置会阻断发布。Publish 在首次上传生产清单前，按指定版本的已核验 APK 和 staging 差分清单复核两个下载源。既有全量包证据缺少大小字段时，从已核验 SHA 的 APK 读取实际大小。

生产试切另按 [#801 实施方案](https://github.com/A158Coke/WotbTools/issues/801#issuecomment-7197531164) 记录带宽、费用与余量，取得 GO 并验证回滚源。

## 给当前正式版本补发差分

在 `main` 上手动运行 `Release / Android`，选择 `mode=backfill`。将当前正式版本填入 `version`，将差分起始版本填入 `baseline`。起始版本需要有经过审核的正式发布证据并已登记到 `contracts/android-delta-baselines.json`。例如，目标填 `6.1.0`，起始填 `5.12.0`。默认预演会下载、核验两份正式签名 APK 并验证差分重建结果。确认后勾选 `apply_backfill`，通过同一发布队列正式执行。

执行时先核对两台 TX 的当前清单和不可变 staging 证据，再验证重建 APK 逐字节匹配、收益门槛和补丁分发。两台 TX 各自落位一份追加证据，绑定原始 staging 字节的 SHA-256、目标 APK 和补丁身份。随后在各自的宿主部署锁内检查清单原始 SHA-256，原子追加单条差分，并回读两台 TX 和公网。APK、tag 和原始 staging 记录保持原字节。生产版本已前进、清单存在其他差异、已到四条上限或有同基线的不同补丁时会阻断。

若一次写入只完成一台 TX，可以用同一对版本重跑。流程只接受两台清单相同，或两份清单仅相差此次追加的同一补丁。对同版本重跑正常 Publish 时，两台 TX 的生产清单须与公开入口一致，每条额外补丁须有两台 TX 上一致的追加证据和制品。

## 版本与 Bridge 契约

`android/gradle.properties:wotbVersion=X.Y.Z` 是**当前源码**版本，
`versionCode=major*1_000_000+minor*1_000+patch`。stage 阶段以它为准，不接受版本覆盖；
publish 阶段的候选版本由显式 `version` 输入决定：自动续跑传入 stage 解析出的同一版本，手动 recovery 由操作者显式给出（见下节）。
当前源码版本为 **6.1.0 / 6001000**，见 [6.1.0](releases/6.1.0.md)。Native Bridge v4。仓库变量 `ANDROID_MIN_SUPPORTED_VERSION_CODE` 已预设为 `6000000`；Publish 写入 production `version.json` 并回读通过后正式生效。6.1.0 不抬门槛。
`contracts/android-native-bridge.json` 是协议 SSOT；Gradle、Native 与前端声明必须一致。

Android JVM 测试在 Gradle 依赖解析之外单独下载 Robolectric 框架包。测试进程使用 Maven Central 的 `repo.maven.apache.org` 入口，Robolectric 继续校验框架包的 SHA-512。

当前 Native Bridge 为 **v4**：可信本地 origin 是 LocalRuntimeServer 的固定 loopback
`http://127.0.0.1:21653`，transport 是 GeckoView 内置 WebExtension（`android/app/src/main/assets/gecko-bridge`）。
前端随 APK 打包、与 Native 同版本发布，当前只声明 `[4]`；`guard_bridge_covered` 采用动态门槛语义——
当生产 `version.json` 的 `nativeBridgeVersion` 小于候选 `bridgeVersion` 且前端不再支持旧 bridge 时，
要求 `ANDROID_MIN_SUPPORTED_VERSION_CODE >= new_code`（强制旧 bridge 客户端升级至该候选版本），
当生产与候选 bridge 版本相同时不因 bridge 守卫额外抬升门槛。该守卫在 **stage preflight 与
publish 两处都执行**：涉及 bridge cutover 或 major 抬升时，floor 必须在合并（触发自动 stage）之前设好，
见下节「强制更新门槛（minSupportedVersionCode）的抬升」。删除方法、改变参数/字段类型或变更可信 origin 等
breaking 变更须递增 `bridgeVersion` 并同步 Native/FE。版本已经产生 immutable tag、immutable origin APK
或 staging evidence 后不能复用；修改 runtime 必须选新版本。

## 发布说明（更新内容）

每个递增版本的发布记录 `docs/android/releases/<版本>.md` 必须包含一个非空的二级小节
`## 更新内容`，用简体中文写 2-5 条用户能感知的变化；发布时该小节是
`version.json:releaseNotes` 的**唯一来源**，其余小节（例如 `## 发布记录`）不进入 manifest。
HTML 注释和围栏代码块不是发布内容：解析器先排除它们，再定位小节；清理后为空的列表项也会丢弃，所以用注释占位不能通过校验。Markdown 标记会被剥离成纯文本，该小节渲染后上限 1200 字符；缺失、为空或超限一律 fail-closed。

校验点分布在五个脚本：PR 的 `test-release-identity.sh` 会在发布记录存在时校验小节；stage 的
`stage-04-preflight.sh` 在产生任何不可变候选前对缺失或为空直接阻断，并在 `prod_equal_ok` 重跑时
同样比对 production 的 releaseNotes；publish 的
`publish-09-write-version-json.sh` 从 immutable tag 读取同一小节；`publish-10-verify-version-json.sh`
回读 production 并逐字比对；`publish-06-preflight.sh` 在判定「已发布且元数据一致」时也解析
immutable tag 的同一小节并与 production 逐字比对（JSON 字符串级逐字节相等，包括首尾换行），
缺失、为空或不一致时不再返回 no-op 成功。
因此新版本没写小节会在 stage 阶段失败；已产生 tag 的版本不能 repoint，只能发更高版本。

历史版本不回填；从 5.8.2 起本要求生效。5.8.1 及更早的记录没有该小节，因此对它们的
stage 或 publish 已发布重跑都会 fail closed（不再得到 no-op 成功），需要变更时只能发更高版本。站点只展示中文原文，
不翻译为 en/ru，这是当前轻量方案的已知限制。Agent 在递增 `wotbVersion` 时必须同时写该小节，
空着会导致发布失败。

## 版本号递增规则（major / minor / patch）

每个改动 Android 运行时的 PR 递增 `wotbVersion` 时，按**变更等级**选位，而不是一律 +1 patch；强制更新门槛默认只随 major 抬升（用户明确指令的 patch/minor 例外见下）。

| 等级 | 适用变更 | 示例 | 强制更新门槛 |
|---|---|---|---|
| **major** | breaking change（含 Native Bridge wire breaking、普通用户路径需要新客户端才能正确工作的公共或运行时关键数据/接口契约变化）、重大功能、删除功能、中大型 bug 修复 | `X.0.0` | **必须抬到该 major 的 `X.0.0`**：`ANDROID_MIN_SUPPORTED_VERSION_CODE` = `X×1_000_000`，随 publish 写入 |
| **minor** | 增加中小功能 | `X.Y.0` | 不抬，保持现值（旧客户端只收到可选更新提示） |
| **patch** | 小 bug 修复 | `X.Y.Z` | 默认不抬、不强制升级；用户明确要求强制更新时为例外（见下） |

**HTTP API 只维护当前一版**：服务端不为旧客户端保留第二端点、版本协商、fallback response 或兼容 validator，客户端跟随 API。`/api/admin/**` 这类 admin-only 内部 API 的 breaking change 不算 major 触发条件，按改动规模选 patch/minor，不抬门槛、不要求全体用户更新；旧管理端在后端部署后失败属于预期行为，需在 release notes 写明，管理员更新 APK 即可。公共 API 或普通用户路径的 breaking change 仍按 major 处理。

**用户指令例外**：用户明确要求把强制更新门槛抬到当前候选时，patch/minor 也可以抬；必须在 PR 描述、release notes 与门槛变更记录写明理由。该例外覆盖 patch 默认不抬门槛的惯例，但不改变 major 的默认义务。

- **归零**：minor 递增时 patch 归 0；major 递增时 minor、patch 都归 0。
- **取最高**：一个 PR 同时含多个等级的改动，按最高等级递增。两次 publish 之间合并的多个 PR 各自在当时的 committed 版本上按自己的等级递增，最终发布版本自然体现其中最高的等级。
- **版本号在候选取得 immutable release identity 时才被消耗，不是每个 review commit 都消耗**：`wotbVersion` 固定的是**发布身份**，不是提交序号。同一个尚未形成 immutable identity 的 PR / release candidate，在 code review、CI 或 pre-merge 测试过程中发生的修复**不因此自动递增 patch**，保持在**原计划版本**。
  一旦下列**任一**条件成立，候选版本即被锁定（version identity consumed），此后任何会改变该 staged Android candidate / APK identity 的源码或 release input 修改，都必须使用**更高的** `wotbVersion`：
  ① 已创建 immutable release tag（`android-vX.Y.Z`）；② staged APK 已在**任意一台** immutable origin（阿里云、TX1 或 TX2 的 no-clobber 路径）成功落位并通过 SHA-256 核验——**不需要等两台都完成**；③ 已写出 staging evidence；④ production `version.json` 已 publish。
  **注意：不是只有 publish 之后才锁版本**——stage 阶段的 tag / 任一台 origin 上的 APK / staging evidence 同样是 immutable identity。只有这些条件**全部尚未成立**时，同一 release PR 的 pre-release fix 才保留原版本——PR 合并前（还没有 stage）通常不存在任何 immutable identity，review 修复因此不需要 bump。
  清华云盘副本（distribution replica）**不是** identity authority：它是可 `replace=1` 覆盖的分发副本 + origin 冷启动源，上传并核验副本本身不消耗版本（判定源划分见下文「Origin 与分发副本是两个身份」）。但只要**任意一台** origin 已从该副本 seed 并 no-clobber 落位成功，版本即锁定（上列 ②）。
- **锁定后哪些修改必须换版本**：会改变已锁定 Android candidate identity 的修改——Android Native 代码与 `android/app/**`、Android 构建输入（Gradle 配置 / 依赖版本 / 工具链）、进入 APK 的 bundled frontend / WASM / 资产与 Android 专用生成 bundle、Native Bridge contract 与 `bridgeVersion`、以及 tag target 中任何会改变 staged APK 字节或身份的 release input。与已 staged Android artifact 无关的修改——docs-only、Caddy-only、observability-only、无关后端 / 基础设施修复、不改变 staged 字节与身份的 workflow / policy 修复——可以让 main 前进，**本身不消耗新的 Android 版本**（与 Android 无关的 main 前进本身不消耗新的 Android 版本）。已完整 stage 的候选照常按自己的 tag target 发布，并且仍要通过 publish 的 ancestry / 当前 policy / bridge compatibility / minSupported / CORS 等就绪探测 / staged identity 守卫，没有跳过守卫的例外。
  - 允许：候选 X stage 成功 → 仅修改不进入 APK 的部署配置（例如 `deploy/tx/Caddyfile`）→ main 前进 → 部署成功 → publish 已 staged 的 X。自动续跑不等待这次部署：若它在部署完成前运行并因 readiness fail-closed，部署成功后用 `workflow_dispatch(mode=publish, version=X)` 对同一候选做 recovery。
  - 不允许：候选 X stage 成功 → 修改 `GeckoWebRuntime` / bundled frontend / Bridge contract → 仍复用 X。这种情况必须使用更高版本。
- **「版本已锁定」不等于「stage 已完成」**：
  - *version identity consumed*：上列四项**任一**出现即成立；
  - *stage distribution complete*：阿里云、TX1 和 TX2 都落位并核验、两条下载链路回读核验、tag、staging evidence 全部成功。两台 origin 都成功只是 stage 分发要求完成，**不是** identity 首次成立的时点。
- **partial-stage 的处理**：build A → TX1 seed 成功 → TX2 seed 失败 → stage 整体失败。此时候选版本**已经被锁定**——TX1 上已有该版本的 APK（build A 的 SHA）。若随后修改源码得到 build B 仍想复用同一版本，stage 的「Classify origin APK on TX1/TX2」会发现 TX1 现有 SHA ≠ build B 的 SHA → immutable conflict → fail-closed。补齐 TX2 只能对**同一提交**（build A 的源码提交）幂等重跑 stage：main 触发的 stage 只从 `origin/main` HEAD 构建，且 APK 内嵌 `buildCommit`。main 一旦前进（哪怕只是 docs / Caddy 修改），重跑构建出的 APK 字节就不同，TX1 classify 同样 conflict，这时只能换更高版本——这是部分 stage 无法补齐的结果，不是无关修改本身消耗了版本。
- **stage 失败后能否复用同一版本：不能只看 workflow conclusion**（A failed stage may still have consumed the version if an immutable artifact was already materialized），逐项只读检查：
  - tag `android-vX.Y.Z` 是否已存在（`git ls-remote --tags origin android-vX.Y.Z`）；
  - 阿里云宿主公开目录是否已落位；SSH 上传或公网回读超时后也要核对实际大小与 SHA；
  - TX1 origin 是否已有 `wotbtools-android-vX.Y.Z.apk`；
  - TX2 origin 是否已有该 APK（两项都以 stage 日志「Classify origin APK on TX1/TX2」的 SSH 直查结果为准；不要用公网 URL 判断——它被 302 到可覆盖的清华副本）；
  - staging evidence `wotbtools-android-vX.Y.Z.staging.json` 是否已存在；
  - production `version.json` 是否已 publish 该版本。

  全部不存在 → 版本尚未被消耗，可以继续修复并复用；任意一项存在 → 版本已锁：已完整 stage 的候选可以照常
  publish（main 上的无关修改不影响它）；部分 stage 只有在 `origin/main` 仍是原提交时才能幂等重跑补齐；任何会
  改变 candidate identity 的修改都必须使用更高版本。也就是：PR 合并前的 review fix 通常保持原版本；合并后
  stage 一旦部分成功，就可能已经锁定版本，此后改变 Android candidate 的修改不能再复用同一版本。
- **bug 的大小**：中大型 = 影响核心结果的正确性或可用性（回放/统计/判定结果错误、崩溃、无法登录、
  数据丢失等），或旧客户端继续使用会持续得到错误结果；小 = 显示/样式/边缘场景，影响面有限。拿不准时
  由用户裁定——等级决定是否强制全部用户更新，是产品决策。
- **记录**：PR 描述写明所选等级与理由；`docs/android/releases/<版本>.md` 按现行中文元数据格式记录
  `versionName：<版本>`、`versionCode：<versionCode>`、`Native Bridge：v<bridgeVersion>` 与最低支持版本说明
  （major 写明抬升至目标 `versionCode` / 版本，minor/patch 写明保持现值），并包含非空 `## 更新内容`。
- **门槛按发布候选相对线上版本判定（批量发布）**：两次 publish 之间可以合并多个 PR，最终只 publish
  其中最新的候选。门槛义务看**候选 major 与线上 `version.json` 的 `latestVersionName` major** 的比较，
  不看候选自身最后一次递增的等级：
  - 候选 major **大于**线上 major（中间合并过尚未发布的 major）⇒ publish 前必须把门槛设为候选 major 的
    `X.0.0`（`X×1_000_000`）——**即使候选本身是 minor/patch**。例：线上 2.3.3，先合并 3.0.0、再合并
    3.0.1，只 publish 3.0.1 ⇒ 门槛 = `3000000`，旧客户端被强制更新到 3.0.1；未发布的 major 的强制义务
    由最终候选继承，不会因为候选是 patch 而丢失。
  - 候选与线上**同 major** ⇒ 默认不得改动门槛（minor/patch 不强制）；用户明确指令的例外见上（3.14.1 / 3014001；3.14.2 / 3014002；3.15.3 / 3015003）。
  - 包含 Native Bridge wire breaking 时，门槛还须满足 publish 现有的 bridge / cutover 守卫（以守卫为准）。
  - 现有 publish 守卫在 bridge 不变时**不会**从历史推导未发布 major 的门槛要求（只校验门槛 ≤ 候选 versionCode），这一步由操作者按本条执行。也可以选择先 publish 每个 major 再发布后续 minor/patch；在没有更严格的 bridge / cutover 要求时两种做法的门槛结果相同。
- **major 的发布动作（顺序固定）**：① **先把仓库变量 `ANDROID_MIN_SUPPORTED_VERSION_CODE` 设为 `X×1_000_000`** → ② 合并候选 PR → ③ 合并到 main 后由正式 workflow 自动执行：Android 自动 stage，以及该 PR 一并带来的基础设施改动（如 Caddy）→ ④ stage 成功即由 `Android Auto Publish` 自动请求 guarded publish（显式 `version=<候选>`、`auto_publish=true`）；它**不等待**基础设施 workflow → ⑤ publish 的 runtime readiness 是真正的 gate：基础设施未就绪时 fail-closed、不写 `version.json` → ⑥ 基础设施成功后对同一 immutable candidate 做 recovery publish，并回读 production `version.json`。真机测试不是这一步的审批门：stage 的技术门与 publish 现有守卫才是发布条件，真机冒烟 / 回归按「Rollout 与验证」在 rollout 之后执行。变量必须在合并/stage **之前**设置——stage preflight 本身就跑 `guard_min_supported` / `guard_local_first_cutover` / `guard_bridge_covered`，floor 没到位会 fail-closed，所以它不只是 publish 的前提。随候选 PR 一起改的基础设施**只能**在合并后由 main-only 的正式 workflow 部署（`caddy.yml` 的手动 dispatch 也只接受 `refs/heads/main` 且做 freshness 校验），不要求、也不允许在合并前部署——不要手工 SSH 改生产、不要从 PR 分支复制文件、不要放宽 workflow 门禁。
- **发布说明**：继承门槛的 minor/patch 候选在 `docs/android/releases/<版本>.md` 的最低支持版本说明中写明抬升至 `X000000`（继承未发布的 `X.0.0` 门槛）。

## Agent 版本比较数据门禁（5.8.0+）

5.8.0 起 APK 内置「版本变更」页。各版本门禁按随包页面使用的数据通道检查。

- `android-stage` 在 preflight 分类之后、构建/签名/落位之前执行 `scripts/android-release/steps/check-agent-diffs-ready.sh <origin> <wotbVersion>`；
- publish readiness（`publish-08-api-readiness.sh`）对 staged 版本再执行一次；
- 6.1.0 起从正式版本目录选出默认比较对，校验两侧公开版本戳、manifest SHA-256 及清单中的 `index.json` 和 `data/tank_cache.json`。Worker 比较时继续逐文件校验实际输入。
- 5.9 至 5.14 使用版本目录、在线摘要和两侧版本戳。5.8.x 校验相邻版本静态 `/diffs` 的索引、摘要和版本戳。低于 5.8.0 的版本跳过该门禁。

## 两阶段发布（stage → publish）

`.github/workflows/android-release.yml` 的默认 mode 是 `stage`。正常路径是 main 合并后自动 stage，stage 成功后 `android-auto-publish.yml` 自动派发 `mode=publish`（显式 `version` = staged 版本，`auto_publish=true`）；手动 `workflow_dispatch(mode=publish, version=X)` 是 recovery / rerun 入口。`stage` 的版本权威是当前 checkout 的 `android/gradle.properties`；手动 stage dispatch 要求 dispatched SHA == 当前 `origin/main`。`android/gradle.properties` 变更或 `android-v*` tag 也可触发，tag 入口要求 tag 名与 committed `wotbVersion` 一致。

| 阶段 | 行为 |
|---|---|
| stage | 校验 source/version/contract 与 **cutover 守卫**（`guard_min_supported` + `guard_local_first_cutover` + `guard_bridge_covered`，因此 major/bridge cutover 的 floor 必须在合并/stage 之前设好）→ 构建完整 Android bundle → 签名 APK → 核验 APK 内容、签名和 SHA → 阿里云不可变安装和回读 → 上传清华副本（distribution replica，可覆盖，不锁定版本）→ **TX1、TX2 依次从副本拉取 seed（逐跳 SHA-256，no-clobber 落位；任意一台落位即消耗版本号）** → 公网回读核验 → immutable APK/tag/evidence；不写 production version.json |
| publish | 自动续跑（`auto_publish=true`）或手动 recovery（`workflow_dispatch(mode=publish, version=X)`）：X 的 immutable tag 决定候选 → 核验 tag target 源码、evidence、APK 字节与内嵌 bundle → Keycloak/API/资产就绪探测 → 两条下载链路验证 APK 和已记录的差分 → 最后上传 version.json；不重建、不重新签名 APK。自动续跑在开始执行时先判定是否已被更新的 Android candidate 取代 |

stage 的 APK 门禁顺序是：APK 内容/签名 → bundled frontend/WASM/Agent pin → SHA-256 → 公网回读。publish 的顺序是：`version` 非空且合法 → （自动续跑先判最新 Android candidate）→ tag target 源码 → staging evidence → APK badging/SHA/bundle manifest → 当前 main ancestry/policy → Keycloak/API/资产就绪 → 双源分发验证 → 依次上传两台 TX 的 `version.json`。首台上传后发生错误时版本可能已公告，应逐一读取 TX1、TX2 与公网 manifest，核对版本、SHA 和差分列表，按相同候选向前补齐。已发布版本的 no-op 不能证明两台均已补齐。

生产版本较旧时继续，相同版本验证元数据和 SHA 后 no-op，较新则拒绝回滚。Tag 不得 repoint；已有 APK SHA 不同则拒绝覆盖。已有 staging evidence 必须与该次实际 APK 身份逐字段匹配，重跑保留其原始 `stagedAt`，不能用新身份覆盖旧证据。

失败语义：stage 失败不写 production `version.json`；部分成功可能已锁版本（见上文）；publish 在写 `version.json` 前失败时生产版本保持不变，对同一 X 幂等重跑安全；tag/APK/evidence/版本 mismatch 一律 fail closed；production 已是更高版本时拒绝回滚；证据 404 先确认两台 origin 文件，不能用绕过身份校验的方式手写 `version.json`。

### 自动续跑、调度不变量与手动 recovery

正常路径不需要人工 dispatch：

```text
merge Android version bump
-> 自动 stage（构建/签名/tag/evidence/分发）
-> stage 技术门全部成功
-> Android Auto Publish 自动 dispatch Release / Android(mode=publish, version=X, auto_publish=true)
-> publish 开始执行时判定：main 上是否已有更新的 Android candidate？
     no  -> 既有 publish 安全守卫 -> production version.json（最后写入）-> readback
     yes -> safe skip（不写 version.json，候选保持 immutable）
```

- **候选新鲜度只看 Version-as-Code**：判定依据是 `android/gradle.properties:wotbVersion`，不是「repo main SHA 是否等于 staged SHA」。只改 docs / 后端 / 基础设施的 main 提交不改变版本号，不产生新的 Android candidate，因此不会让唯一已 staged 的候选失去自动发布权；只有 main 上出现**更高版本**时，旧候选的自动发布才让位给更新候选。自动续跑在 publish 开始执行时重新判定，所以排队期间 main 的变化也会被看到。
- **调度不变量由 `android-release.yml` 自己保证**：stage 与 publish 共用 `android-release` concurrency group，并设置 `queue: max`。生产 mutation 仍然严格串行（`cancel-in-progress: false`），但 GitHub 默认的单 pending 槽不会再把请求互相挤掉——任一 stage / publish 请求都不会被后到的自动 publish 取消或替换。`android-auto-publish.yml` 只是薄入口，不承担这个不变量。
- **排队 ≠ 逐个上线**：排队只保证请求不丢失；自动 publish 真正拿到 runner 后才判定一次候选新鲜度，被更新候选取代的旧候选安全 no-op。因此不会把多个历史 Android 版本自动逐个 publish。
- **与基础设施 workflow 没有顺序协调**：`Android Auto Publish` 只观察 `Release / Android` 的 `stage` 结论，**不等待**、也不查询 `caddy.yml` 等其他 workflow。基础设施未就绪时自动 publish 会因 publish 的 runtime readiness fail-closed（不写 `version.json`），待基础设施 owner workflow 成功后再对同一 immutable candidate 做 recovery publish。readiness probe 未覆盖的基础设施改动同样没有调度层保证：必须以 owner workflow 的成功与验证为准，发布后按真机 / production smoke 兜底。
- **手动 recovery**：`workflow_dispatch(mode=publish, version=X)` 保持可用，且不受自动发布的最新候选策略限制——它用于自动 dispatch 失败、publish 因瞬时故障失败后对同一 X 幂等续跑，或操作者明确要发布一个已被更新 main 取代的历史 staged candidate。手动入口仍要通过全部 publish 安全守卫，不能绕过或重建 immutable 身份。

### 构建身份的确定性（stage 重跑 ⇒ 同一 APK）

`frontend/vite.config.js` 的 `buildIdentity()` 把构建身份写进 bundle：`version.json` 与 `define __BUILD_TIME__`（后者内联进入口 chunk，入口内容一变会**沿 import 图级联改名**）。因此 `buildTime` **必须是确定性的**——优先级：`SOURCE_DATE_EPOCH`（unix 秒）→ 当前 checkout 的 commit 时间 → 才回落 wall-clock（此时该构建不可逐字节复现，仅作诊断）。

- **Android bundle**（`pnpm run build:android`，有 .git）自动取 commit 时间 ⇒ 同一 commit + 同输入 ⇒ 逐字节相同的 bundle/APK（stage 重跑不会再撞 immutable conflict）。
- **任何 Docker 构建**（生产镜像由仓库外构建方按本 Dockerfile 构建）必须传 `--build-arg SOURCE_DATE_EPOCH=$(git log -1 --format=%ct)`；`Dockerfile.frontend` 已声明该 ARG 并转 ENV，CI 侧的 `ci-frontend.yml` 已接上。未传时回落 wall-clock，该镜像不可复现。
- 回归锁：`frontend/src/vite-proxy.test.js` 断言 `SOURCE_DATE_EPOCH` 固定 ⇒ `buildTime` 同值。

### APK 公网下载卸载（清华云盘直链）

TX1 出口公网带宽有限且会被 APK 下载打满；APK 随内嵌 bundle 增大（2D 底图与 Web 同字节，bundle 资产约 40 MiB，见 [architecture.md](architecture.md) §2D 底图随包）。stage 阶段以 `TSINGHUA_CLOUD_TOKEN` 把 APK 传进清华云盘 `个人资料库 /wotbtools-android/` 目录（`replace=1` 覆盖同名文件；`reuse=1` 只是幂等令牌，**不是**覆盖开关——缺 `replace` 时同名上传会被改名 `filename (1).apk`，固定下载路径拿不到新副本）。TX1 Caddy 把 `/download/android/*.apk` 302 到该目录的分享直链 `https://cloud.tsinghua.edu.cn/d/909496de42424204ae11/files/?p=/<apkName>&dl=1`，分享链接无过期、不随版本变化，新增版本只需把文件放进目录即可生效。

**两台 origin 的 APK 由该副本 seed**：runner 单独上传清华分发副本，随后 TX1/TX2 各自从分享直链**拉取**。拉取侧四道边界：

1. 就地 `sha256sum -c` 比对 staged SHA，不符即删临时文件并 fail-closed——绝不把坏字节落成 origin；
2. 先写 `*.partial.<pid>` 再同目录 **hard link（`ln`）原子 no-clobber 落位**：nginx 永不读到半截文件，且目标已被并发写入时 `ln` 原子失败、绝不覆盖；
3. `ln` 失败即比对目标现有 SHA-256——与 staged SHA 相同视为「并发进程已放入同一份 immutable 字节」（视为已完成），不同则打印 `immutable origin conflict … refusing to overwrite` 并 fail-closed；
4. 触发条件仍是 origin `apk_absent`（幂等：equal 跳过、清华 `replace=1` 覆盖自愈）。

②③ 一起覆盖了 classify 快照与落位之间窗口内的第三方写入（manual SSH / 恢复脚本等）：「classify 发现 absent」不再是覆盖许可，immutability 由落位本身保证。

**Origin 与分发副本是两个身份，判定源必须分开：**

- Origin identity：阿里云及 TX1/TX2 上的 immutable APK 本体；**任意一台**落位成功即消耗该版本号（见上文「版本号递增规则」的 partial-stage 处理）。stage 的 absent/equal/conflict 分类用 **SSH 直查两台 origin**（远端 `sha256sum`），conflict 仍然 fail-closed。绝不用公网 URL 做该判定——`*.apk` 已被 302 到网盘，副本损坏时公网 URL 会把 rerun 误判成 conflict 直接失败，而能修复副本的清华覆盖上传又被同一失败挡在后面，不可自愈。SSH 探测协议还区分「远端显式回答文件不存在」与「探测本身失败」，后者直接失败本步骤，绝不降级成 absent（否则 seed 会覆盖一个 SHA 不符的 origin 文件，销毁 immutable 冲突证据）。
- Distribution replica：清华云盘。不参与 immutable 判定；stage 先比较「分享直链下载回来 SHA-256 与 staged APK」是否一致，只有不一致或缺失时才用 `replace=1` 覆盖同名文件，并在上传后再次校验；尚在 stage 上传阶段的候选可用该步骤恢复副本；已发布版本使用下文的手动恢复工作流，上传并核验副本本身不消耗版本号。它同时是 **origin 的冷启动源**（两台 origin 从这里 seed）；副本字节若损坏，seed 步骤的就地 SHA 校验会在写入 origin 前拦下（fail-closed），不会污染 immutable 权威。
- 公网 URL（wotbtools.com → 302 → 网盘）只做最终端到端复核，从不作为状态判定源。

- URL 契约不变：`version.json` 的 `apkUrl` 仍是 `https://wotbtools.com/download/android/<apk>`，客户端跟着 302 走；`/download/android/version.json` 与 `*.staging.json` **不在**重定向范围内，仍由 TX1/TX2 前端源站服务（deploy 预检的运行时内容一致性比对不受影响）。
- fail-closed：该云盘部署「上传成功也返回 HTTP 400」是已知怪癖，workflow 不以响应码判定成败，以「分享直链下载回来 SHA-256 与 staged APK 一致」为唯一门禁。stage-17 先探测远端 SHA：匹配则跳过；404/410 才上传；HTTP 200 但 SHA 不符才用 `replace=1` 覆盖；200 空响应、403/429/5xx/传输错误视为「无法确认」，只重试回读，耗尽后失败且不盲目覆盖。每次上传前重新获取 upload-link（失败最多 3 次、3s/6s backoff；Seafile 默认 1h 有效，单次上传上限 45m；`replace=1`，最多 3 次、5s/10s backoff）；每次上传后回读校验（HTTP/传输错误最多 5 次、3s 间隔；HTTP 200 内容不匹配时每个上传最多 2 次完整下载，按内容下载次数单独计数，不受总探测次数影响）。整个 stage 默认 60m 绝对预算（`TSINGHUA_UPLOAD_BUDGET_SECONDS`），且 Android job 在 checkout 后立即记录 `JOB_START_EPOCH`（checkout 耗时计入后续预留）；stage-17 取「210m job 超时 - 已耗时 - 58m 后续预留」与自身预算的最小值，每次 HTTP 操作再按剩余预算收紧，避免 job timeout 先杀进程；每次上传写入前还预留默认 15m（`TSINGHUA_UPLOAD_VERIFY_RESERVE_SECONDS`）给至少一次完整回读，剩余预算不足以覆盖该预留时拒绝开始写入并 fail-closed。诊断只保留 bounded 的 HTTP 状态、curl rc、传输指标和固定错误类别；认证响应正文与 stderr 原文不落日志（只记录字节数），公开回读错误摘要仍脱敏 token 与签名 URL。上传传输失败与分享回读校验失败分别报错；本地 SHA-256 计算失败不得归类为远端内容不匹配。
- 若更换网盘目录或分享链接，必须同步修改 TX1 Caddyfile 的 redir 目标与 workflow 步骤里的 `REPO_ID` / 分享 token，两边一一对应。

### 恢复已发布版本的全量 APK 副本

**5.6.1 历史下载（#1093）**：选择 `target=archive-5.6.1` 并填写 `version=5.6.1`。任务按[原始正式发布记录](https://github.com/A158Coke/WotbTools/actions/runs/44413172551/job/135186546820)核对 tag 和 staging，再从 TX1 取回已签名原包，只回填清华分享目录中的该 APK。官网固定地址完整 GET 的字节数和 SHA-256 以及非首段 Range 均通过后，归档任务结束。其他版本继续使用默认 `target=current`。

**当前生产版本**的官网稳定入口返回错误内容时，从 GitHub Actions 手动运行 `Repair published Android APK`，选择 `main` 并填写当前生产版本。该任务与 Android 发布共用队列，按生产清单、staging 记录和 release tag 核对身份，在 runner 上验过 TX1 原包的大小与 SHA-256 后，复用 stage 的清华上传步骤。从官网稳定地址校验完整 SHA 和 Range 后，以同一份原包写入阿里云并独立回读。TX1 取包最多 30 分钟，阿里云上传及公网回读最多 43 分钟。清华上传按 165 分钟任务的剩余时间扣除 67 分钟，覆盖 checkout、后续两条链路验证与步骤切换。发布清单、签名和源站文件继续沿用原发布记录。

任务使用现有 TX1 SSH 与清华上传 secrets，并要求仓库 Actions variable `TX1_SSH_HOST_PUBLIC_KEY` 存放 TX1 的 Ed25519 **主机公钥**（格式为 `ssh-ed25519 <base64>`，省略注释）。请从已核实的运维连接读取 `/etc/ssh/ssh_host_ed25519_key.pub`。如遇主机密钥轮换，先核实新指纹再更新变量。

### 差分基线与分发窗口

每个新候选最多尝试四个正式基线，优先当前 production 和 5.12.0（#1103），然后按版本倒序从
[`android-delta-baselines.json`](../../contracts/android-delta-baselines.json) 补足不重复的历史候选。
窗口中的版本仍须通过签名、原包身份、重建、10% 收益和全部分发门禁。预算与磁盘空间不足的基线在报告中列出。
较早的基线仍可更新完整 APK。每次尝试固定 `selected-bases.json`，已有 staging 重跑直接复用其完整列表及原始 evidence 字节。

维护历史目录时，从成功的 Publish 日志核对生产回读及两路 APK 校验，从原始 staging、tag 和签名验证核对制品身份。
在 `contracts/android-delta-evidence/` 归档最小证据摘要、提取日期和 GitHub 自动遮罩情况，再将摘要 SHA-256
登记到目录。tag、Stage 记录或候选 APK 单独存在时不能作为正式发布证明。正常发版后评审目录覆盖范围。
5.12.0 真机验收完成后，在目录及发布记录注明移除优先项的原因，再按通常窗口更新。

Android 发布需预先配置仓库 Actions 变量 `TX1_SSH_HOST_PUBLIC_KEY` 与 `TX2_SSH_HOST_PUBLIC_KEY`。
两者均为已通过运维信任路径核验的 `ssh-ed25519 <base64>` 主机公钥，使用现有 SSH 登录 secrets。
Stage 在创建制品前检查主机公钥配置。每个补丁和 staging evidence 使用 run、attempt、副本及制品身份标识的独立 incoming
目录。在 TX 上以部署锁检验大小、SHA 和 1 GiB 限额，安装前预检占用，安装时再次确认。本轮只回收自己创建的 incoming 文件。
Stage 按累计时限处理，当前 production 与优先项各保留一次完整尝试，尾段预留 staging evidence、回读、handoff 和诊断时间。

### 差分诊断与验收

Actions 摘要和附件 `android-delta-<stage|publish>-<run ID>-<attempt>`
按 target SHA、run ID、attempt 关联并保留 30 天。业务 metadata 和诊断报告使用独立路径。
诊断遗漏或 runner 中断时将缺失证据记为未知。

1. Stage 的 `selectedBases` 记录冻结候选、catalog digest 和生产快照摘要。`candidates` 按版本记录编码重建、
   各副本结果及首个失败。`result.patches` 是最终回读的发布子集。重跑已有 immutable 记录须验证全集合。
2. 看候选的 `budget_not_admitted`、`disk_budget_unavailable` 和各副本阶段结果。
   TX 上传失败时该次安装显示 `blocked_by_upload`，另一个节点与必需的 staging 上传拥有独立任务。
   传输的开始/结束、退出码、超时和脱敏 stderr 按尝试记录。
3. Publish 的 `publishPatches` 以基线版本码、基线 SHA 和补丁 SHA 关联两路完整 GET。
   `jobFailureStep` 与 `jobFailureReason` 记录导致 job 终止的门禁。部分提交或回读失败时，按节点原始结果
   核实 TX1/TX2 的实际清单。只有生产回读通过才记录发布成功。
4. 获取受控设备样本可运行 `adb logcat -s WotbUpdate:I DeltaBenchmark:I`，按 `update_delta`、任务 ID 和目标版本关联。先查 `selection` 中的 `parseState`、`parseReason` 和初选原因，例如 `manifest_full_only`、`unsupported_split`、`base_hash_mismatch`、`insufficient_private_space` 或 `delta_selected`。这些事件留在本机。旧任务缺失的原始原因记为未知，`restored` 和进度轮询不重复计入选择。
5. 对差分任务依次核对系统下载的 URL、payload 字节、目标校验与安装。终止下载故障在 `delta_download_terminal.detailReason` 中保留原始受限原因；等待网络仍由系统恢复。回退须分别看 `fallback_attempt`、`fallback_intent_committed` 与 `fallback_enqueued`。全包校验失败不能安装，显式重试沿用该目标的全包。首次从旧版升级运行的是旧 updater，此时以受控请求、字节与安装后版本作证。新事件须在带诊断的基线再观察。

| 诊断中出现的原因 | 运维含义 |
| --- | --- |
| `already_published` / `existing_full_only` / `existing_patch_reused` | 已发布或已有不可变记录。读取原记录判定补丁身份。 |
| `time_budget_exhausted` / `not_reached` / `interrupted_unknown` | 分配时间不足、尚未进入差分或执行中断。若 `completeness=incomplete`，查同一 attempt 的 Actions 步骤。 |
| `no_base` / `base_too_old` / `base_not_older` / `base_manifest_invalid` | 实际快照缺失、版本低于支持下限、版本未早于目标或字段非法。 |
| `base_staging_fetch_failed` / `base_staging_identity_failed` / `base_fetch_failed` | 分别检查 staging 的获取、身份比对和 APK 的获取；重试应使用同一基线。 |
| `base_sha_mismatch` / `base_size_mismatch` / `base_package_mismatch` / `base_version_mismatch` / `base_signature_invalid` / `base_certificate_mismatch` | 基线未通过相应的长度、字节、包或签名身份检查，保留已验证全包。 |
| `tool_fetch_failed` / `tool_sha_mismatch` / `tool_unpack_failed` | 核对固定工具归档的获取、摘要和解包结果。 |
| `encode_failed` / `encode_timeout` / `unsupported_header` / `patch_too_large` | 查看编码结果、方言和实测字节。只有实际超过整数门槛才归为超限。 |
| `decode_failed` / `decode_timeout` / `reconstruction_mismatch` | 候选未完成可信重建，不能进入分发。 |
| `immutable_conflict` / `immutable_unavailable` / `target_identity_failed` | 阻断并核对固定身份；已声明的补丁只能用同字节副本恢复。 |
| `offload_unavailable` / `public_verify_failed` / `manifest_write_failed` / `manifest_readback_failed` | 根据 `steps` 找到具体副本、写入或回读环节。写后验证失败时先回读现网状态。 |

附件只取生产快照的身份字段和原始字节 SHA；完整快照需要从同一时点的可信归档取得。缺失时可以做显式版本配对实验，无法据此断定历史运行选择了哪个基线。

正式验收含 ARM64 物理设备、受支持的 32 位 ARM 覆盖情况、实际请求、增量及最终 APK SHA、下载/重建/校验耗时、覆盖安装后版本与启动。设备 JNI 基准使用 `DeltaApplierDeviceTest`，验收模式传 `-e requireBenchmarkFixture true` 和 `benchmarkBasePath/benchmarkPatchPath/benchmarkTargetSize/benchmarkTargetSha/benchmarkLabel`。同一环境用隔离端点测错 SHA、404、暂停/恢复、损坏 full 与进程重启，不碰正式制品。

#1103 的首个正式验收目标须使用新且未消耗的版本，生产清单须包含正式 5.12.0（5012000）原包 SHA 对应的补丁。
在安装正式 5.12.0 的真机记录实际下载字节、重建校验、系统安装和新版本启动。
另验证一项近期基线的下载路径，其余基线由原始签名包回放和客户端 fixture 覆盖。
将 run/attempt、清单、有序补丁身份及隐去设备标识的日志一起留存。

向 #801 汇报受控样本时列出样本数，按新任务去重。分别计算初选差分数 / 有效初选数、成功进入全包回退的差分任务数 / 初选差分数，并分列 intent 已保存、已入队、已验证和已安装。安装器 intent 或后来观察到目标版本，都不足以单独证明差分安装成功。下载量分列 patch、full、失败前已下载字节与重试；构建及镜像回读单列。未采集到的数据留空。

### 卸载链路体检（offload probe）

`.github/workflows/android-offload-probe.yml` 是 **runner → 上海 COS → TX1 → 清华网盘** 这条链路的 link-health probe。它只取数字，不改变发布路径：`workflow_dispatch` 手工触发，读取 repository-level Actions secrets / variables，与部署/备份共用 `production-maintenance` 队列，并与 `android-release` 用 job 级 `concurrency` **互斥**（两边写同一 Seafile 网盘）。它要求 dispatched SHA == 当前 `main`，不写 version.json / tag / staging evidence，不 seed origin；只在网盘上写一个 `_offload-probe-<run>.bin` 探针对象并**必须确认删除**（`.bin` 不在 Caddy 的 `*.apk` 重定向范围内，即使残留也不会被当成 APK 分发；但删不掉就是红的——scratch-object 契约不允许静默残留）。

它测四段：runner → COS（单流/分片）、COS → TX1（预签名直链 + SHA 校验）、TX1 → 清华网盘（upload-link + multipart `replace=1`）、分享直链回读 + 删除（以 Seafile API file-detail 404 为权威缺席证据；公开直链只作旁证）。缺 COS 凭据时该段跳过并 `::notice::`，其余段照测。判据：两段都 ≥ 2 MiB/s ⇒ 采纳；0.3–2 MiB/s ⇒ 采纳但需调 host 侧并发/超时；< 0.3 MiB/s ⇒ 改由 TX2 推或换对象存储。本探针只测量，发布仍走 `android-release.yml` 的直传路径。

### publish 的候选身份：显式版本，不是当前 main

```text
stage        → 产生不可变候选 X（tag android-vX + staging evidence X + APK X）
publish(X)   → 以 X 为候选发布；当前 main 可能已经走到 Y（Y > X）
```

publish 的 `version` 输入是候选的**唯一**入口（自动续跑与手动 recovery 传的是同一个 staged 版本）：

- `mode=stage`：`version` 必须留空 / 被显式忽略，版本权威仍是当前 main 的 `android/gradle.properties`；
- `mode=publish`：`version` **必填**。GitHub 的 input schema 无法表达条件必填，因此 publish job 的第一步就 fail closed（空值或非 `X.Y.Z` 直接失败），绝不从当前 main 推导候选。
- `auto_publish`：choice 输入，默认 `false`。只有 `Android Auto Publish` 的自动续跑传 `true`；此时 publish 开始前先判定是否已被更新候选取代。手动 recovery 保持默认 `false`，历史 staged candidate 能否发布只由既有安全守卫决定。

由 `version=X` 直接推导 `TAG=android-vX`、`APK=wotbtools-android-vX.apk`、`STAGING=wotbtools-android-vX.staging.json`，再取 tag target 源码（`git archive`）读取 `android/gradle.properties`、`contracts/android-native-bridge.json`、`deploy/agent/source.json`，得到真实的 versionName/versionCode/bridge/Agent pin。工作区的 `android/gradle.properties` **不参与**候选身份。

当前 main 在 publish 里只负责**策略与祖先关系**：ancestry（`tag target` 必须是 `origin/main` 祖先）、`ANDROID_MIN_SUPPORTED_VERSION_CODE` / cutover floor、runtime compatibility（staged contract 必须与当前 main 的 contract 一致，否则 bridge 已前进 → 拒绝）、以及 workflow 代码本身。

因此 X 在 main 前进到 Y 之后仍然可发布，当且仅当：X 的 tag target 是当前 main 的祖先 ∧ X 身份自洽（版本/tag/evidence/APK badging/sourceSha/bridge/Agent/bundle manifest 完全一致）∧ 当前策略允许 X（minSupported、bridge coverage）∧ 生产就绪探测通过。

任何 mismatch（请求版本 ≠ tag target 版本，请求版本 ≠ evidence/APK 版本，APK versionCode ≠ staged 源码 versionCode）一律 fail closed；`version.json` 依旧是最后一次写入。

## Schema 2 staging evidence

公开路径为 `/download/android/wotbtools-android-v<版本>.staging.json`。证据的每个身份字段都由实际 APK 核验，并在 publish 再次验证：

| 字段 | 校验来源 |
|---|---|
| schemaVersion | 必须为 2；schema 1 不被接受 |
| versionCode/versionName | staged 源码 `android/gradle.properties`（tag target）与 `aapt dump badging` 读取的 APK AndroidManifest |
| nativeBridgeVersion | immutable tag 的 bridge contract 与 APK manifest 的支持版本 |
| sourceSha/tag | immutable tag commit、APK bundle 的 buildCommit、当前 main ancestry |
| apkName/apkUrl/sha256 | 确定性发布路径与公开 APK 实际字节 |
| bundleManifestSha256 | APK 内 `assets/web/bundle-manifest.json` 的实际字节 SHA-256 |
| bundleFileCount | APK 中 assets/web 文件数，包含 bundle-manifest.json；bundle 自身 fileCount 不包含它 |
| agentWasmRelease/agentWasmCommit | tag 的 deploy/agent/source.json、bundle 身份与 pinned JS/WASM 文件 |
| runtimeOrigin/apiOrigin/assetOrigin | trusted local origin、生产 API、reviewed 资产源（`/agent-assets` 或 legacy gateway） |
| nativeRuntime | bridge 支持集合、native-auth capability、auth methods 与 auth event，和 tag contract 一致 |
| stagedAt | 格式合法的 UTC 时间，重跑保留 |

Bundle schema 2 的 `files` 清单列出每个内容文件的路径、大小、SHA-256。校验器对 APK 内完整文件集合逐项核验，同时检查 entry/WASM hash、总大小和数量；工作区里的清单不能代替 APK 内容。stage/publish/debug CI 都复用 `scripts/android-release/android_contract.py bundle`。

发布权威是已 staged APK，不是当前 main HEAD：tag target 必须包含在当前 main 历史里，但 main 可以在 stage 完成后继续前进（`stage X` 之后 main 升到 `Y` 仍然允许 `publish(version=X)`；自动续跑只在 main 已存在更高 Version-as-Code 时让位）。Android Vue 已在 APK 内，发布不依赖生产 Web `/version.json` 或 Web build commit；Web 与 Android 是独立发布产物。

### 证据的存续

stage 和 publish 分别在两台 origin 的部署锁内读取证据；公开 URL 经 TX1/TX2 负载，单次 404 不能证明两台均无记录：

- stage 先把它传进各自宿主**不被服务**的中转目录（`/opt/wotb-tx{,2}/android-evidence.incoming`），再由 `deploy/tx/install-staging-evidence.sh` 在**宿主部署锁**（TX1 `/opt/wotb-tx/.deploy.lock`、TX2 `/opt/wotb-tx2/.deploy.lock`）下复制到目标文件系统的临时文件并以硬链接原子落位。已有相同字节时幂等成功，不同字节时拒绝覆盖；安装与 Replica 换树互斥，读取侧不会看到半截 JSON。
- TX2 那棵树由 Frontend Replica 的 `deploy/tx/k7c-sync-runtime-content.sh` 整树替换，而该调用已在 `exec 9>/opt/wotb-tx2/.deploy.lock` + `flock` 内（锁覆盖 sync 的扫描与 swap）。它按设计只复制当前公开面（`version.json` + 该 manifest 指向的 APK），`*.staging.json` 是唯一例外：未发布版本的记录必须整份带走，否则证据在发布前消失，公开 URL 退化成按 origin 掷硬币。只把复制点前移到 swap 前一刻**不够**：扫描结束后、换树前落地的写入仍会随旧树进 `.previous`，互斥才是那个不变量。K7C 侧口径见 [operations/komodo-k7c-frontend-cutover.md](../operations/komodo-k7c-frontend-cutover.md)。
- 不变量由 `deploy/test-k7c-runtime-content.sh` 锁定：静态部分断言 Replica 在同一步里先取锁再跑 sync、stage 只经安装器在锁下落位、证据绝不直接 scp 进被服务目录；行为部分用真实脚本跑真实流程（换树后未发布证据仍在、已发布 APK 不进树、安装器在锁被占住时不可见且不落位、缺锁/缺目录/非证据文件一律 fail closed）。
- 人工执行 sync 必须自备同一把锁（`WOTB_TX_DEPLOY_LOCK_FILE=/opt/wotb-tx2/.deploy.lock bash deploy/tx/with-deploy-lock.sh …`），否则会重新引入与 stage 安装的交错。
- 两台均明确缺失时才创建新证据；任一台已有有效证据时校验其身份并复用原始字节，补齐缺失节点。两台冲突、节点不可达或已有补丁无法验证时停止，不能将既有补丁改成 full-only。
- stage 完成和 publish 前均要求两台证据存在且字节一致，再核验公网回读；缺失或不一致时不要绕过身份校验手工写 `version.json`。

## 发布前真实依赖

所有探测只读且有超时，任何失败都阻止写 production version.json：

1. Keycloak `wotbtools-android` public client 与 private-scheme redirect 可用，认证走 PKCE。
2. `/api/users/profile` 真实 OPTIONS：Origin 为 staging evidence 的 `runtimeOrigin`（3.0 起 `http://127.0.0.1:21653`，2.x 为 appassets），Authorization 等请求头允许，GET/POST/PUT/PATCH/DELETE/OPTIONS 允许；ACAO 必须精确等于该 origin，不能是 wildcard，不启用 credentialed CORS。无 Bearer 的同一路由 GET 必须返回 401 且携带正确 CORS，证明 backend 可达。`deploy/tx/Caddyfile` 同时放行两个 exact origin（`@android` 与 `@androidLoopback`，字段逐一相同，`validate-caddy-config.sh` 对两者做同样校验）；新 origin 的 Caddy 改动必须在 publish 前已部署（自动续跑不等待该部署；未完成时 CORS readiness 会 fail-closed，之后对同一 immutable candidate 做 recovery publish）。
3. APK 资产源是**本机路径** `/agent-assets`（bundle identity 钉死，见 `android_contract.py`），由 Native `AgentAssetProxy` 直连对象存储。publish 从已验证的 immutable release tag 中读取候选 APK 对应的 `AgentAssetProxy.kt`，只接受 Alibaba origin `https://assets.wotbtools.com`（新版本）或 legacy COS origin `https://wotbtools-assets-1478073677.cos.ap-shanghai.myqcloud.com`（旧 staged APK），再对相应 origin 的 `index.json` 执行 GET 并要求返回 JSON object。这样 main 前进不会让旧 staged APK 错探新 origin。Native 资产请求不受 CORS 约束；gateway `/agent-assets` 只服务仍使用 legacy gateway identity 的旧 APK。详见 [资产源运维说明](../operations/agent-asset-origin.md)。
4. `ANDROID_MIN_SUPPORTED_VERSION_CODE` 须满足 cutover 守卫（由仓库变量决定，当前为 `6000000`）且不超过候选 `latestVersionCode`；当前 Native Bridge 为 v4。

Native Bearer runtime 请求头集合为 Authorization、Content-Type、Content-Encoding、Accept；Content-Encoding 用于 AI gzip。跨站 Cookie 和 WebView Keycloak 不属于这条发布链。

## 强制更新门槛（minSupportedVersionCode）的抬升

门槛值来自 GitHub Actions variable `ANDROID_MIN_SUPPORTED_VERSION_CODE`（**不在仓库内**，见
`gh variable list`），但它**只能随一次"严格更新版本"的 publish 写进 version.json**：
`classify_prod` 把 `minSupportedVersionCode` 计入同版本一致性判定，对 production 同版本直接注入
新门槛会得到 `prod_equal_conflict`（fail-closed）——同位改写被刻意禁止，抬门槛必然伴随一次
新版本发布。按「版本号递增规则」，抬门槛默认只在发布候选的 major 高于线上 major 时发生（含继承未发布 major 的 minor/patch 候选），门槛值为候选 major 的 `X.0.0`；用户明确指令的 patch/minor 例外见「版本号递增规则」。最小动作四步（**顺序不可交换**）：

1. 按变更等级递增 `android/gradle.properties:wotbVersion`（major，或同一未发布 major 之后的 minor/patch 候选；Version-as-Code，普通 PR），先不合并；
2. **先把变量设为目标门槛值**（`guard_min_supported` 校验 ≤ 新版本 code）——对 bridge / major cutover 这是 **stage prerequisite**：变量仍是旧 major 门槛时，合并触发的自动 stage 会在 `guard_bridge_covered` 上 fail-closed；
3. 合并 main → 自动 stage（构建/签名/上传/seed/tag/evidence，不写 `version.json`）；若该 PR 同时带有基础设施改动（例如 Caddy），由对应的 main-only workflow 在合并后自动部署。自动续跑**不等待**它：两者并行，publish 的 readiness 会在基础设施未就绪时 fail-closed；
4. 该 PR 合并触发的自动 stage 成功后，`Android Auto Publish` 自动续跑 `mode=publish, version=<新版本>` 写新 manifest（publish 身份核验不变）；自动 dispatch 失败或需要幂等重跑时，仍用 `workflow_dispatch(mode=publish, version=<新版本>)` 做 recovery。真机测试不再阻塞这一步。

设置变量本身**不动** production `version.json`，因此**不会立刻**强制线上旧客户端更新——真正影响客户端的 commit point 仍是 publish 最后写入 `version.json`。但变量设为 `X×1_000_000` 之后，**不要再 stage / publish 任何低于该门槛的旧 major 候选**；这是有意的 cutover。典型后果：`6000000` 提前设定后，仍在队列中的 5.14.1 候选会在 stage preflight 的 `guard_min_supported` 被直接拒绝，不用等到 6.0.0 合并或发布；这类低版本改动应并入当前 major 候选（或后续 6.0.x），不要单独发布。若顺序搞错导致 stage fail-closed，修好变量后对同一版本幂等重跑即可（恢复路径，不是正常流程）——floor 守卫在 stage preflight 就失败，发生在任何 immutable artifact 之前，版本未被消耗。

客户端语义（`UpdateCoordinator.classify` 分类、`MainActivity.onUpdateStateChanged` 投影，读取 `version.json`）：`installedVersionCode < minSupportedVersionCode` ⇒ **强制更新**屏（阻塞入口）；`installedVersionCode < latestVersionCode` ⇒ 仅可选更新提示；其余不动。

现行及历史强制更新门槛记录：

- **6000000（6.1.0，Publish 写入 production `version.json` 后正式生效）**。版本比较改到客户端。退役旧计算端点前回读正式清单核对该下限。
- **5004001（5.4.1）**。Native Bridge v3 → v4 切换及客户端内置 bundle 放宽 dataset id `_` 字符集。
- **5004000（5.4.0，2026-11-14）** —— minor 强制更新例外：旧版（≤5.1.0）内置 bundle 早于 2026-11-11 dataset id `_` 字符集放宽，资产 origin 的 `11.21.0_1` 导致版本列表加载失败，同时配合前端切换至 Native Bridge v4。
- **4001000（4.1.0，2026-11-04）** —— minor 强制更新例外：要求低于 4.1.0 的客户端升级以获取完整场景立体结构。
- **3017007（3.17.7，2026-10-27）** —— patch 强制更新例外：要求低于 3.17.7 的客户端升级以获取隐藏段（盲炮）掉血在二次点亮兑现的血量链修复。

## Rollout 与验证

### 物理 Android 冒烟 / 回归矩阵（rollout 后执行，不是发布前审批门）

物理 Android 测试仍然有价值：它是唯一覆盖真实 GeckoView 渲染、OEM Intent、native auth 生命周期、飞行模式冷启动与本地回放全链路的证据。它不再位于 production `version.json` 写入之前——自动 publish 只取决于 stage 的技术门与现有 publish 守卫，真机矩阵在 rollout 之后对 staged / 已发布版本执行，记录型号 / Android / ABI / GeckoView 版本 / APK SHA / bundle buildCommit / 每项 PASS/FAIL。CI 只构建 debug APK 与 JVM 单测，不覆盖以下真机项：

- **启动与基础运行**：冷启动、飞行模式启动、重启后偏好保留。
- **认证**：QQ 登录 → 回跳 → 登出；登录态刷新；授权中 process death/resume；expired token offline。
- **回放**：单/多文件导入、分享/打开 replay、目录导入、WASM 解析、统计、Rating、2D、3D / Armor / 贴图、连续切换 replay、前后台切换（含系统回收恢复）、断网 / 恢复。
- **导出 / 下载（GeckoView blob 链）**：网页 PNG blob 导出、HoF replay 下载、tournament XLSX 导出 → 保存成功；核对文件内容 / 文件名 / MIME；取消与失败后重试。
- **文件选择 / 导航**：select 打开时页面导航、选项更新后导航、file picker 打开时导航及迟到结果（新页面不可收到旧文件）。
- **更新**：检查更新 → 下载 → 安装（含旧版本覆盖安装当前版本）；外链交系统浏览器；软键盘不遮挡输入。
- **出站网络**：用 PCAPdroid 等免 root 工具观察一次「冷启动 → 闲置 → replay → 3D → 登录」；只应出现 wotbtools.com / 对象存储 / auth / 下载源；出现 Mozilla / Google 服务流量时先用 GeckoView 公开设置关闭，关不掉即按回归处理：修复后用更高版本发布。
- **界面**：fullscreen 进出与 Back、横竖屏、软键盘。

没有物理设备时不能把真机项目标为 PASS；它不影响 automatic publish 是否发生，但矩阵未执行的版本不得声称通过真机验收。矩阵发现回归时按「版本号递增规则」修复并发布**更高版本**，不要改动已 immutable 的 tag / APK / staging evidence。

stage 不探测 API CORS、asset gateway 或 Keycloak client；它们是 **publish** 的就绪前提（publish 的 readiness 步骤会 fail-closed）。随候选 PR 一起修改的网关配置由合并后的 main-only workflow 部署，必须在自动 publish 之前成功。需要重跑或恢复历史候选时，仍使用 `workflow_dispatch(mode=publish, version=<已 staged 版本>)`；该手动入口不受自动发布最新候选策略限制。

`scripts/android-release/test-release.sh` 覆盖版本/幂等分类、cutover floor、schema2 stage/publish roundtrip、每个证据字段被破坏时 fail-closed、APK 文件损坏、真实版本不符、CORS wildcard/credentials/headers/methods/HTTP 错误；同时锁定 publish 不重建与 version.json 最后写入，并覆盖 publish 候选解析（显式 staged 版本优先于已前进的 main、缺版本、未 staged 版本、tag target 版本不符、staged 源码不自洽）。它还覆盖自动发布的候选新鲜度（Version-as-Code 取代判定、docs/backend-only main 前进不误杀、更高版本让位、不可读版本 fail closed）与调度策略（`queue: max`、publish gate 只在 `auto_publish=true` 且执行时生效、手动 recovery 不受最新候选策略限制、单 pending 槽替换模型）。`scripts/ci/test-workflow-contract.sh` 校验 owner 与实际 workflow 接线（含显式 `version` 输入、publish 不读当前 main 版本、version.json 由 staged 身份写出）。

CI 还构建 debug APK，验证本地启动/Bridge/replay 合约及离线 bundle；真机仍负责实际 GeckoView 渲染、OEM Intent、native auth/refresh/process-death、飞行模式冷启动与本地回放全链路。

## 构建约束、运行时升级与回滚

**APK 体积与超时**：release APK 自带 GeckoView（双 ARM ABI）与完整 frontend bundle，约 200 MB 量级。`android-release.yml` 按此设置 stage job 210 分钟、清华上传 `--max-time 2700`、副本与生产 APK 回读 `--max-time 900`、publish job 150 分钟。release APK 若异常膨胀，先回到产品决策（例如只保留 arm64），不要只调超时。

**GeckoView 升级**：只用 stable channel 与精确版本（`android/app/build.gradle.kts` 的 `geckoViewVersion`）。每次升级是一次独立的 Android minor 发布（至少每季度一次；遇关键安全修复立即），升级时同时检查 AAR 的 `minCompileSdk` 与 Kotlin metadata 版本是否要求工具链跟进。

**回滚**：floor 一旦为 `3000000` 或更高，2.x 不再是合法的生产回滚目标；`version.json` 也不能指回 2.x、不能复用已存在的 immutable release tag、不能手工上传 APK。

- **Tier A（首选）**：只换引擎——写一个 System WebView 版适配器，加载同一 `http://127.0.0.1:21653`（AndroidX `addWebMessageListener` 支持 IP + 端口的 origin rule），复用 LocalRuntimeServer 与全部 Native 能力，补 `onRenderProcessGone`。contract 保持当前 v4、前端与 CORS 都不变，因此不触发 bridge gate；发布一个高于当前 production 的新版本，版本等级按实际修复严重度重新分类，floor 按上文版本规则计算；同 major 的 minor/patch 不抬 floor，跨 major 的候选继承对应 major 的强制升级义务。
- **Tier B（最后手段）**：恢复 appassets + WebViewAssetLoader runtime。contract 的 origin 再次改变，必须递增至下一个更高的 `bridgeVersion`（例如 v5）并同步前端声明；发布版本与 floor 按上文 wire breaking 的 major 规则计算，且依赖 Caddy 仍保留 appassets CORS（因此不要急于删除 `@android`）。

## 签名与基础设施

正式版本保持同一 signing key。keystore/口令来自 GitHub Secrets，证书 SHA-256 来自 GitHub Variable；缺失或不匹配均 fail-closed。`/download/android/` 的 bind mount 必须先上线。`version.json` 是唯一强制更新 commit point，必须在上述身份与就绪检查之后作为最后一次上传。
