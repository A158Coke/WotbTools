# Windows 四运行时实验

四组共用 #728 场景、前端、WASM 和资产，比较 Edge、Chrome、Tauri/WebView2 和 Electron。宿主的本地应用协议用于测兼容性；固定回环源用于给四组提供相同的渲染负载。报告需分别标明两种模式。使用真实 Keycloak 的登录验收需要无认证替身的发行构建。

实测数据按设备独立保存。[60 Hz 单 GPU 设备](results/2026-12-01/README.md) · [240 Hz 双 GPU 设备](results/2026-12-01-hybrid/README.md)

## 输入与次序

1. 在 Windows x64，准备含已核验 WASM 的同一份 release 前端，保存完整产物、Git SHA 和文件摘要。若使用 #1138 的切场修复，四组必须包含同一提交。使用同一 #728 预览服务提供固定数据版本，记录 URL 与数据清单摘要。
2. 在读候选性能结果前登记设备、显示刷新率、电源、驱动、运行时、主对照、呈现参数、回放和运行顺序。保存主机清单原件。记录独立的 OS/驱动缓存条件，每轮使用新 profile。建立 Edge/Chrome 基线与同构建重复噪声，再冻结正式决策规则。
3. 两个宿主的打包和启动分别见 [Electron](electron/README.md) 和 [Tauri](tauri/README.md)。记录实际应用包 SHA-256、运行 EXE SHA-256、所加载前端入口 SHA-256。进程、安装包、前端源码和公共 bundle 各有独立身份。
4. 使用 `scratch/run.mjs` 的同一场景驱动程序交错启动四组。每个实验窗口独占前台；停止构建、安装和其它 GPU 基准。每个 `--run-id` 唯一。公开的标准 fixture 可直接从仓库读取，维护者原始回放只留在获授权设备上。

以 `follow-mid` 的一次 Edge 采集为例。从任意新建的原始数据目录运行。下例假定已设置 `$repo`、`$commonSource`、`$entryDigest`、`$testedArchive` 和 `$protocol` 的实际值。

```powershell
$env:ORIGIN = 'http://127.0.0.1:5190'
$env:DATASET = '11.22.0'
$env:BENCH_ASSET_ROOT = "$env:ORIGIN/__assets/v/$env:DATASET"
$env:BENCH_SOURCE_ROOT = $commonSource
$env:BENCH_ENTRY_SHA256 = $entryDigest
$env:BENCH_ARTIFACT = $testedArchive
$env:BENCH_POWERSHELL = (Get-Command pwsh).Source
$driver = Join-Path $repo 'docs/research/testing/3d-perf-728/scratch'
node "$driver/run.mjs" follow-mid 1 --runtime=edge --repetition=1 --run-id=block1-edge --secs=60 "--registration=$protocol" --sample-memory
node "$driver/analyze.mjs"
node "$driver/summarize.mjs"
```

`--runtime=chrome` 选择 Chrome。桌面宿主需要在独占的新窗口加载登记的 origin，另外提供 `--cdp-port-file=<本轮 DevToolsActivePort>` 与 `--root-pid=<宿主 PID>`。宿主的启动方负责关闭这一窗口。`--runtime` 默认使用 score，`--diagnostic` 开启已有探针，`--probe-control` 用于评估画布读回带来的额外开销。

## 评分和原始证据

`out/` 包含每轮的原始 rAF 时间戳、回放推进、画布样本、身份、终止原因，以及选择采样时的 Windows 进程 CSV。失败轮、超时和缺失字段参与结果解释。内存采样覆盖指定浏览器整实例，或宿主和它的子进程。观察进程的 CPU 开销单列。

在已登记的 `follow-mid` 单倍速 score 命令上加 `--sample-memory --soak-seconds=1800` 可在同一个窗口执行 30 分钟循环。5 秒一次的回放推进、每轮回跳和画布抽样写入独立 JSONL；短评分与长测各自记录 UTC 起止时间。可从本目录运行 `node ../scratch/windows-memory.mjs <run.json> 3000`，程序从相邻 CSV 逐快照合计整树私有提交并取末五分钟中位数。3000 是本实验预登记的最大采样间隙毫秒数；时长、覆盖或进程身份不足会给出不可用原因。

每次回跳后重新采集回放画布的 32 × 24 RGBA 像素摘要，随后约每 5 秒复采。摘要、所属循环和页面采样时间保存在 JSONL 的 `canvas` 事件中。完整循环须观测到像素变化，连续相同摘要超过两个采样间隔加登记容差会中止该轮。跨回跳的画面变化不能给下一循环提供证据。旧采集可从 `finalFiveMinutes.medianPrivateCommittedBytes` 复算历史读数；缺少逐循环动态校验时，`steadyStatePrivateCommittedBytes` 为空。

主指标是逐轮 nearest-rank rAF p95，另列 p99、长帧每分钟、回调 FPS、1% Low 和整应用内存。回调间隔只能说明 rAF 调度；实际呈现、显存与独显归属需要独立证据。同一设备、同一工作负载的回放进度、真实画布尺寸及前台状态均需匹配。短窗口不能证明 30 分钟稳态、批量切场稳定性或安装更新收益。

配对时，采集器和汇总器均核对原始记录中回放画布的 `mainContext.observedRenderer`、上下文存活状态及配对身份。浏览器级 `gpuRuntime.renderer` 可供诊断。仅有浏览器级数据、画布上下文丢失或两处实测值不一致的历史记录保留在未配对表。独显归属还需把本轮 GPU 子进程的 Windows 引擎活动与适配器对应。

## 注册文件

四组共用一个 UTF-8 JSON 文件。驱动将文件的原始字节摘要写入配对身份，换行或字段变化也会开启新的配对组。设备条件取自操作系统和显示设置，回放容差按场景事先登记。每轮在干净 profile、相同实际画布和前台状态下运行。[决策规则](selection-protocol.md)

| 字段 | 填写内容 |
| --- | --- |
| `osBuild`、`cpu`、`gpuInventory`、`driverVersion`、`powerMode` | 非空字符串。登记 Windows build、CPU、全部 GPU、驱动、电源计划及供电状态 |
| `ram`、`refreshRate`、`fov` | 正数，分别以字节、Hz、度为单位 |
| `cacheCondition`、`adapter`、`adapterEvidenceSource` | 非空字符串。写明哪些缓存已预热、实际适配器及外部核验方式。每轮保留原始适配器证据 |
| `contactShadows`、`logDepth`、`replayToleranceSeconds` | JavaScript 布尔值、布尔值、正数。容差同时约束起点和终点，须小于整段预期回放推进量 |
| `sourceSha` | 受测共享前端的完整 Git SHA |
| `artifacts` | 每组登记 `sha256` 和 `entrySha256`，分别对应 `BENCH_ARTIFACT` 文件与实际提供给页面的入口 JS。两个宿主还要登记运行中 EXE 的 `hostSha256` |

以下 PowerShell 使用已核实的设备条件文件和本轮制品路径生成正式注册文件。`$machineJson` 含上表前三行和呈现设置，`$testedWebArchive` 为该次 Web bundle 归档，`$servedEntryFile` 为四组共同回环源的实际入口文件。独立打包模式应将每组的 `entrySha256` 换成各自实际入口的摘要。

每轮通过制品登记校验后，实际提供的入口 JS 的 SHA-256 会进入配对身份。入口摘要不同的记录分到不同组，即使各自与登记的摘要一致。旧记录可按原始的 `servedEntry.sha256` 重算配对身份。缺少有效实测摘要或该摘要与配对身份不符的记录列入未配对表。

```powershell
$config = Get-Content -LiteralPath $machineJson -Raw | ConvertFrom-Json -AsHashtable
function Digest($file) { (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() }
$entry = Digest $servedEntryFile
$config.sourceSha = (git -C $commonSource rev-parse HEAD).Trim()
$web = @{ sha256 = Digest $testedWebArchive; entrySha256 = $entry }
$config.artifacts = @{
  edge = $web
  chrome = $web
  electron = @{ sha256 = Digest $electronPortableArchive; entrySha256 = $entry; hostSha256 = Digest $electronExe }
  tauri = @{ sha256 = Digest $tauriExe; entrySha256 = $entry; hostSha256 = Digest $tauriExe }
}
$config | ConvertTo-Json -Depth 8 | Out-File -LiteralPath $protocol -Encoding utf8NoBOM -NoClobber
```

对照开始前保存该 JSON、完整 bundle 与宿主制品、原始 Web A/A 文件和噪声判据。每次采集保留 `out/<name>.json`、请求的进程 CSV、启动参数及候选 PID。脚本会核对实际读取的文件、入口、WASM、Worker、数据版本、相机、回放区间和画布。`--speed` 通过实际播放器菜单选择倍速，位置参数 `1` 表示 CPU 原速。请求的档位不存在时，采集器记录菜单可用值和失效原因。只有有效、身份一致、轮次一致的原始记录才能用于四组比较。

四组在上传回放前监听 CDP Worker target，同时临时观察原生 Worker 的入口 URL 与首条消息是否到达。后者用于捕获可能来不及进入 CDP 目录的解析 Worker，观察器只保存入口和应答状态，在计时间隔前撤销。按已观测入口请求实际分发字节并计算摘要。`scoreStartedAt`、`scoreEndedAt` 是同一页面时间原点上的 UTC 时间，可用于筛选进程 CSV。报告保留实测 DPR，配对时将与请求值相差至多 `1e-6` 的浮点读数归一。画布像素宽高仍逐值比较。

## 换机续测

在目标 Windows 电脑上重新登记操作系统、GPU、驱动、电源和制品，预热同一版本资产。首轮使用上面的 Edge 命令。Edge 和 Chrome 各做五次同构建重复，分别保存原始文件。新的实验目录和 run-id 可以保留已失败或中断的记录。按目标机 A/A 波动和产品判据冻结预算后执行四组交错。[选型判据及补轮规则](selection-protocol.md)

| 轮次 | 同一前台窗口依次运行 |
| --- | --- |
| 1 | Edge → Tauri → Chrome → Electron |
| 2 | Tauri → Chrome → Electron → Edge |
| 3 | Chrome → Electron → Edge → Tauri |
| 4、5（需要补轮时） | Electron → Edge → Tauri → Chrome，然后 Edge → Tauri → Chrome → Electron |

每次从新 profile 启动；Tauri 使用 `--bench-loopback`，Electron 使用 `--bench-cdp --bench-loopback`，共同服务固定在 `http://127.0.0.1:5190`。为每组设置实际归档的 `BENCH_ARTIFACT`，向 `run.mjs` 传当次的 `--runtime`、`--run-id` 和同组的 `--repetition`。对每个宿主额外传本轮 CDP 文件及宿主 PID。读取结果后关闭本轮窗口，再启动下一组。

30 分钟内存测试在已登记的 `follow-mid 1 --speed=1 --secs=60` 评分命令中追加 `--soak-seconds=1800 --sample-memory`，保留 JSON、相邻 CSV 与 soak 事件文件。以 `node "$driver/windows-memory.mjs" <本轮JSON> 3000` 计算最后五分钟整进程树的 private commit；各指标和异常按时间窗单列。[长测判据](selection-protocol.md)

高负载场景 `rec-scoped-high-a1` 使用 high 画质、录像者相机和装甲高亮。对 `random-battle-example` 从回放 95 秒起用 30 秒墙钟。登记计划要求 1× 与 6×；固定前端 `ba85801cc` 提供 0.5×、1×、2×、4×、8×，6× 在该构建上缺测，其他档位分别报告。先用 `--diagnostic` 确认实际车辆 GLB、录像者相机和本窗口 `frameStat.armorCallFrames > 0`，另外核实被高亮目标与距离，再按相同设置进行无 profiler 评分。原有 `rec-scoped-a1` 使用 mid 画质。
