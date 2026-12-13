# Android version.json 契约

位置：`https://wotbtools.com/download/android/version.json`（同源静态文件）。

以下是字段结构示例，不代表当前 production 版本或门槛。当前源码版本读取
`android/gradle.properties`，线上版本与门槛读取这份 manifest。

```json
{
  "schemaVersion": 1,
  "latestVersionCode": 2000000,
  "latestVersionName": "2.0.0",
  "minSupportedVersionCode": 2000000,
  "nativeBridgeVersion": 2,
  "sourceSha": "<40-char commit sha>",
  "apkUrl": "https://wotbtools.com/download/android/wotbtools-android-v2.0.0.apk",
  "sha256": "<64-char lowercase hex>",
  "publishedAt": "2026-01-01T00:00:00Z",
  "releaseNotes": "• 修复回放场次筛选；• 改进版本变更页键盘焦点"
}
```

增量字段可选。`apkSizeBytes` 是签名目标 APK 的实际字节数。发布端生成的 `patches`
最多包含四条从不同正式基线直达同一目标的补丁，按 `fromVersionCode` 升序写入。条目包含 `fromVersionCode`、`fromSha256`、
`algorithm`（`xdelta3-vcdiff`）、`url`、`sha256` 和 `size`。客户端仍以完整 APK 的
`sha256` 为最终身份；缺少或无效的增量字段只使用完整 APK。历史 staging evidence 不补造字段。

`releaseNotes` 自 5.8.2 起由 `docs/android/releases/<版本>.md` 的「## 更新内容」小节生成：
publish 从 immutable tag target 读取该小节，并由 verifier 回读 production 逐字比对；缺失、
为空或超过 1200 字符会在 stage/publish fail-closed。不要直接手写 manifest 的这个字段。

Stage 依次考虑 preflight 冻结的当前 production、目录中明确优先覆盖的 5.12.0，
以及受审历史目录中其余最近的合格版本。基线需要至少 4.0.0 且早于目标版本，独立于目标的
`minSupportedVersionCode`。每条补丁绑定基线版本和原包 SHA，客户端只使用完全匹配的条目。
5.12.0 的客户端可读最多 32 条，整组拒绝包含重复基线或任意非法条目的列表。

基线按包名、版本、签名和 SHA 核验，用 xdelta3 3.2.2 的 `-A -a -S none`
编码并重建到同一原始签名目标。准入门槛是 `patchBytes * 10 <= targetBytes`。
窗口外、未通过校验或未完成分发的基线使用完整 APK。

已发布、同一签名证书的历史 APK 样本（本机 xdelta3 3.2.2 `-A -a -S none`，设备为测试 APK 内实际 JNI）：

| Base → target | 目标完整包字节 | 补丁字节 | 占比 | 生成（主机） | 重建 API 26 x86 32 位 / API 34 ARM64 翻译 | 目标 SHA-256 |
|---|---:|---:|---:|---:|---:|---|
| 3.29.0 → 3.30.0 | 203737234 | 4932144 | 2.42% | 1.06 s | 4.69 s / 3.74 s | `636e029736284e76752065ecfb1e850ba9ca77d082d4e1a0c3a3eda5c530db0b` |
| 3.30.0 → 3.31.0 | 203737938 | 4532034 | 2.22% | 0.86 s | 2.51 s / 4.47 s | `8b1b748ff223c05e4700bec8b3c363f801820d715f61cdfb2d80749b5b67facb` |
| 3.30.0 → 3.32.0 | 203738834 | 4584770 | 2.25% | 0.99 s | 4.27 s / 1.24 s | `cd00d0c2fda31b3d418b093c994586c8eed2b6b90d8b2e659054b05713c5c0bf` |
| 3.31.0 → 3.34.0 | 203744302 | 4187279 | 2.06% | 0.95 s | 4.06 s / 1.02 s | `5d0b4784e71e19ebcbfc54075b0ad12a7957f5bd36af5c618adec5ad28f8e09c` |

每组重建结果均与正式 target SHA 一致；按表格顺序目标与单份补丁合计临时字节分别为 208669378、
208269972、208323604、207931581；客户端还会保留下载副本并按更保守的空间条件检查。设备进程峰值
VmHWM 最高约 101 MiB（API 26）和 143 MiB（API 34，含整个测试进程），时间受缓存影响。相邻版本
3.30.0 → 3.31.0 为导航改动，3.30.0 → 3.32.0 为分页功能；3.29.0 → 3.30.0 的 Agent WASM pin 从
`f0b70592e98adbd6259a2ca786315dac32e65c05` 更新为 `97ce7b55a0ca3e5f22792090504df3c72e73f1c4`，
覆盖一个回放引擎变化。四组均为 GeckoView 158；
2.4.0 → 3.0.0 的系统 WebView → GeckoView 切换正式 APK 公网地址目前返回 HTML，不能用于验证，因此该切换样本和
API 26 ARM 正式包仍未验证，不能把这些数据外推成所有更新均满足该策略。
4.0 首发没有符合条件的 base。Stage 为每条候选数据分别校验阿里云、清华云盘、
TX1/TX2 与 stable 公网下载。新候选发布通过全部门禁的补丁子集，包括合法的空列表。
已固定不可变 staging 时，任何已列补丁无法恢复或验证都会阻断发布。
TX2 换树保留补丁，每节点补丁总量上限为 1 GiB。

Publish 对正式 APK 和 staging 中每个补丁分别验证阿里云直链和 stable 入口，再上传清单并回读。Stage 和 Publish 各自保留一份运行诊断。公开清单仍只携带客户端需要的更新身份和已验证的补丁。排查空列表、设备初选和下载后回退时，见[差分诊断与验收](release-process.md#差分诊断与验收)。

同一 staged identity 的 `patches`、`stagedAt` 与其他 evidence 字节不可在重试时重算。stage 分别在 TX1/TX2
宿主锁内读取记录，公共负载均衡 URL 的 404 不代表两节点均缺失；任一节点存在有效记录时，先校验版本、
source SHA、APK SHA、bundle 身份与 immutable patch artifact，再复用该记录的原始字节补齐缺失节点。
两节点均明确缺失且没有相反的可信 release identity 证据时，才允许新建 full-only evidence；节点不可达、
记录无效或冲突、既有补丁无法验证均 fail closed，不能把既有非空 `patches` 降级成空列表。
锁内安装采用同文件系统临时文件和原子 no-clobber 落位：相同字节幂等成功，不同字节拒绝覆盖；
stage 和 publish 都要求两节点 evidence 一致并通过远端 artifact 校验。
当前正式版本可通过受控补发流程追加一个已核验的差分。追加条目绑定独立证据，原始 staging 仍保留原始 patch 列表。
完整恢复规则见 [发布流程](release-process.md#证据的存续)和[补发差分](release-process.md#给当前正式版本补发差分)。

`latestVersionCode`、`latestVersionName` 来自 staged 源码（tag target）的 `android/gradle.properties`；
`nativeBridgeVersion` 来自同一 source 的 `contracts/android-native-bridge.json`；`sourceSha` 是生成 APK
所 checkout 的精确 commit。workflow 只有在**两阶段**都通过之后才写入 manifest：

1. **stage**（main 合并后自动）：构建/签名 → 阿里云不可变安装与公网回读 → 上传清华副本 → TX1/TX2 两台 origin 从副本拉取 seed
   （逐跳 SHA-256 校验，见 [release-process.md](release-process.md)）→ 公网回读校验 → 建 tag → 在预算与基线条件满足时生成并重建校验可选增量补丁、分发并核验阿里云/清华/TX1/TX2 → 写并在部署锁下安装 staging evidence
   `/download/android/wotbtools-android-v<版本>.staging.json`（记录 versionCode/versionName/
   sourceSha/tag/apkUrl/sha256/apkSizeBytes/patches/stagedAt 等）；**此时 production `version.json` 不变**。
2. **publish**（stage 成功后 `Android Auto Publish` 自动续跑 `mode=publish, version=<已 staged 版本>,
   auto_publish=true`；手动 dispatch 仅作 recovery）：以 **staged release 身份**为发布权威 ——
   显式版本决定 immutable tag 与 APK/evidence 名，tag target 的源码给出
   versionCode/bridge/Agent pin，再与 staging evidence、线上 APK 字节逐一比对（绝不重建、
   绝不 repoint tag、绝不改 evidence），并校验 Keycloak 的 `wotbtools-android` 可用、staged APK 中的本地 bundle 与
   Native runtime/bridge/Agent 身份一致、生产 API exact-origin CORS 和对象存储可读、
   `minSupportedVersionCode` 覆盖 breaking bridge cutover，
   全部成立后才写 `version.json`（`sourceSha` 记录 **APK 的 staged source**，不是发布当刻的 main
   HEAD）并回读核验。stage 完成后 main 前进不会作废已 staged 的版本：当前 main 只提供策略与
   历史，发布候选来自显式版本；自动续跑只有在 main 已提交**更高 Version-as-Code**
   （`android/gradle.properties:wotbVersion`）时才让位给更新候选，docs/backend/infra-only 提交不改变版本。

因此 `version.json` 是**唯一**的强制更新 commit point：stage 技术门未过、自动续跑被更新候选取代、
或 Publish 在提交前的任一安全守卫失败时，旧客户端继续读上一份 manifest。
开始写入后，副本上传或读回失败可能留下部分提交，按发布诊断中的逐节点结果核实。
真机冒烟 / 回归矩阵在 rollout
之后执行，不再是发布前的人工审批门。协议细节见 [`release-process.md`](release-process.md)。

> 上述 JSON 中的 `minSupportedVersionCode` 仅为字段结构示例；实际值来自 GitHub Actions
> variable `ANDROID_MIN_SUPPORTED_VERSION_CODE`（不在仓库内）。每当发生 major 升级或
> breaking Native Bridge 切换（前端不再支持旧 bridge 版本）时，必须**在合并触发自动 stage 之前**
> 抬升该变量——stage preflight 自身会执行 cutover 守卫，floor 未到位时直接 fail-closed；
> 设置变量本身不写 `version.json`、不强制客户端更新。完整规则见
> [`release-process.md`](release-process.md)「强制更新门槛（minSupportedVersionCode）的抬升」。

| 字段 | 必填 | 说明 |
|---|---|---|
| `schemaVersion` | ✓ | 固定 `1` |
| `latestVersionCode` | ✓ | 由 committed semver 确定，单调递增 |
| `latestVersionName` | ✓ | committed `wotbVersion` |
| `minSupportedVersionCode` | ✓ | 低于该值触发强制更新，与发布版本独立 |
| `nativeBridgeVersion` | ✓ | JSON Bridge contract 版本 |
| `sourceSha` | ✓ | APK source/tag target 的完整 SHA |
| `apkUrl` | ✓ | APK 同源地址 |
| `sha256` | ✓ | APK 完整性校验值 |
| `publishedAt` | ✓ | ISO-8601 UTC |
| `releaseNotes` | ✓（5.8.2 起） | 由 `docs/android/releases/<版本>.md` 的「## 更新内容」生成；纯文本，≤1200 字符 |

production 比较为：候选版本（stage 来自 committed source，publish 来自显式版本的 immutable tag）
大于 manifest 才发布；相同版本核验不可变 APK 与 manifest 一致性后 no-op；候选版本
小于 production 直接拒绝。production Web frontend build 不再是 Android runtime dependency。`forceUpdate` 不属于契约，强制更新由
`installedVersionCode < minSupportedVersionCode` 派生。
