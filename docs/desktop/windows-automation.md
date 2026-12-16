# Windows 客户端自动化与诊断

开发与验收使用独立的 Windows x64 内部客户端。它在包内工作台导入真实回放，调用同一套 WASM 解析器、资产代理和 WebGL 渲染器。普通客户端、安装器、真实登录和发布验收见 [Windows 发行说明](windows.md)。

## 准备环境

需要 Windows 10 22H2 或更新版本、支持用户 ACL 的本地磁盘、Windows PowerShell 5.1、PowerShell 7、Git、Python 3、Node 24 和仓库锁定的 pnpm。以下命令在仓库根目录执行。请把 `F:\WoTBTools\replay-lab` 换成有足够空间的测试目录。构建输出目录必须尚不存在。要比较多组结果，请复用一次构建。

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$root = 'F:\WoTBTools\replay-lab'
New-Item -ItemType Directory -Path "$root\tmp","$root\inputs" -Force | Out-Null
$env:TEMP = $env:TMP = "$root\tmp"
$env:PYTHONUTF8 = '1'
$pin = Get-Content deploy/agent/source.json -Raw | ConvertFrom-Json
$wasm = Join-Path $root $pin.artifact.asset
curl.exe -fsSL --retry 2 --proto '=https' --proto-redir '=https' -o $wasm "$($pin.repo)/releases/download/$($pin.artifact.release)/$($pin.artifact.asset)"
if ((Get-FileHash $wasm).Hash -ne $pin.artifact.sha256) { throw 'Wrong WASM archive' }
python scripts/agent-wasm-artifact.py ingest $wasm $pin.ref $pin.artifact.release "common/assets/wasm/$($pin.ref)"
npm --prefix desktop/windows ci --ignore-scripts --no-audit
pnpm --dir frontend install --frozen-lockfile
$v = node -p "require('./desktop/windows/release/runtime.cjs').electronVersion"
$zip = "electron-v$v-win32-x64.zip"
curl.exe -fsSL --retry 2 --proto '=https' --proto-redir '=https' -o "$root\$zip" "https://github.com/electron/electron/releases/download/v$v/$zip"
node desktop/windows/testing/build.mjs "$root\$zip" "$root\internal"
Copy-Item desktop/windows/testing/example.json "$root\full.json"
```

构建脚本在解包前核对发行工具锁定的 ZIP SHA-256，使用 Vite 的 `windows-testing` 模式和 `frontend/dist-desktop`，验证 WASM、前端及安全清单。`internal-build.json` 记录主线或分支提交、工作树是否有改动、宿主、前端、运行时及包目录摘要。运行前复查文件树。只使用自己从可信源码生成的目录，摘要用于核对一致性，不提供签名信任。

## P2 场景快速开始

完成上面的准备后，在仓库根目录使用同一个内部包。请把输出留在单独的本地工作盘，运行账号需要能执行仓库中的 Windows PowerShell 脚本。若在 Job 启动前失败，请检查 Windows PowerShell 5.1 的 `Get-ExecutionPolicy -List` 和工作盘权限。对已核验的本地脚本，可在本次终端设置 `$env:PSExecutionPolicyPreference = 'RemoteSigned'`。启动器只向 Job 继承这一显式值，保留系统和组织策略。

| 配置文件 | 自动流程和验证依据 |
| --- | --- |
| [batch-parse.json](../../desktop/windows/testing/examples/batch-parse.json) | 两份公开样本按真实 FileDrop 规则排序，用实际字节摘要、文件大小和本地文件元数据关联输入，分别核对解析、汇总参与状态和 worker 退出 |
| [armor-viewer.json](../../desktop/windows/testing/examples/armor-viewer.json) | 冻结数据集 11.22.0_2。T-34 的两套配置后切换到第二辆车，核对两个模型、模块、实际提交、画面和销毁 |
| [map-viewer.json](../../desktop/windows/testing/examples/map-viewer.json) | 同一数据集的 karelia、fort，low 画质俯视，核对地图、变体、地形、场景、提交、画面与旧任务清理 |
| [version-compare.json](../../desktop/windows/testing/examples/version-compare.json) | 内部合成包 compare-v1，按固定 manifest 和内容摘要读取，缺文件返回 404。真实计算摘要、车辆 42 和地图 9001 的 100 → 120 字段变化，并验证左右画面 |
| [compare-live.json](../../desktop/windows/testing/examples/compare-live.json) | 线上冻结版本 11.22.0_1 → 11.22.0_2 的摘要。两份版本都须可读，身份变化需要重新审查样本 |

示例的输入路径相对配置文件。以下命令把示例复制到工作盘时同时转换相对路径。将 `$name` 换成表中不含扩展名的文件名即可串行运行其他场景。

~~~powershell
$name = 'batch-parse'
$source = Resolve-Path "desktop/windows/testing/examples/$name.json"
$config = Get-Content $source -Raw | ConvertFrom-Json
foreach ($item in $config.files) {
    $item.path = (Resolve-Path (Join-Path (Split-Path $source) $item.path)).Path
}
$config | ConvertTo-Json -Depth 12 | Set-Content "$root\$name.json" -Encoding utf8
$run = node desktop/windows/testing/cli.mjs run --config "$root\$name.json" --detach | ConvertFrom-Json
node desktop/windows/testing/cli.mjs status --run $run.dir
# 任务结束后复算
node desktop/windows/testing/cli.mjs report --input $run.dir --verify
~~~

v2 只用于上表四种场景。默认 `controlMode=automatic`，交互测试使用 `ui` 并由 Playwright 操作真实控件。仅支持 `status` 和 `stop`，暂停及恢复会收到 rejected。旧包仅支持 v1。旧回放任务、回放性能对照和归档复算继续走 v1。v2 不支持跨运行 `report --compare`。每次切换单独记录 selectionId、attempt 和 sessionEpoch，真实加载或配置代次在阶段明细中。批量任务遵守产品文件限制，文件标识与输入元数据须可区分。相同文件名、大小、修改时间的输入会在导入前被拒绝。

每份 v2 报告保留逐次尝试的 `entries`，包括失败后恢复的第一次失败。`execution` 是运行终态，`outcome` 还核对证据完整性，`validation` 表示用例断言结果。受控失败或取消时可以同时看到失败的工作负载和通过的 UI 断言。真实错误、缺失必要证据或未命中故障均不能作为正常完成。最终以外层命令退出码和 `result.json` 为准，它还检查 Job 成员和回环监听是否关闭。每份报告包含 `requests.csv`，另按任务生成 `per-input.csv`、`per-target.csv` 或 `comparison-cases.csv`。

批量报告中的 `input.terminal` 只描述单份文件的解析结果。必需依赖失败时，已解析成功的文件仍为 `ready`，但 `batch.finalized` 记录 `phase=failed`、失败原因、`committed=false` 和 `participation=excluded`。即使每份文件都已解析，整批仍判失败。缺少已启动 worker 的终止记录或同批结果互相矛盾时，报告标记证据不足。

装甲与地图在有效画面后观察 `staticMs`（默认 5000 毫秒）。静态画面无需变化。采样口径为进程树，不能将内存分摊给同一画布的左右两侧。采样不足三次时标注 insufficient-samples，保留实际读数。批量任务的 GPU 和帧率不适用。清理后读数取自业务释放与进程退出之间，不能据此判断泄漏。

## 一次导入十份公开样本

[示例配置](../../desktop/windows/testing/example.json) 对应[公开清单](../research/testing/3d-perf-728/issue-1138/corpus.md)前十份，按清单顺序存成 `inputs/01.wotbreplay` 至 `inputs/10.wotbreplay`。已有副本可以直接用。下列可选步骤只从清单的固定提交获取缺少的样本，并核验哈希。

```powershell
$rows = Get-Content docs/research/testing/3d-perf-728/issue-1138/corpus.md |
  Where-Object { $_ -match '^\| [0-9]+ \|' } | Select-Object -First 10
$data = Get-Content "$root\full.json" -Raw | ConvertFrom-Json
for ($i = 0; $i -lt $data.replays.Count; $i++) {
    $item = $data.replays[$i]
    $file = Join-Path $root $item.path
    if ($rows[$i] -notmatch 'https://github\.com/([\w.-]+/[\w.-]+)/blob/([a-f0-9]{40}/[^)]+\.wotbreplay)') { throw 'Missing fixture' }
    $url = "https://raw.githubusercontent.com/$($Matches[1])/$($Matches[2])"
    if (!(Test-Path -LiteralPath $file)) { curl.exe -fsSL --retry 2 --proto '=https' --proto-redir '=https' -o $file $url }
    if ((Get-FileHash $file).Hash -ne $item.sha256) { throw "Wrong fixture $i" }
}
$data.scenario = 'quick-switch'
$data.PSObject.Properties.Remove('naturalCount')
$data | ConvertTo-Json -Depth 8 | Set-Content "$root\quick.json" -Encoding utf8
$data.scenario = 'single'
$data.replays = @($data.replays[8])
$data.order = @($data.replays[0].id)
$data | ConvertTo-Json -Depth 8 | Set-Content "$root\single.json" -Encoding utf8
```

**复跑完整连播**只需要一条命令。

```powershell
node desktop/windows/testing/cli.mjs run --config F:\WoTBTools\replay-lab\full.json --detach
```

`--detach` 返回的 `runId`、`dir` 和 `status` 表示监督器已接管，最终结果看 `status.json` 的 `runExitCode`。去掉该参数则等待执行、收尾与报告生成。用相同命令分别传入 `single.json`、`quick.json` 和 `full.json`，串行执行以免多实例互相争用 GPU。

| 场景 | 本例的完成条件 |
| --- | --- |
| `single` | 新进程只导入第 9 份，核对摘要、首帧、有效画面、两次以上时钟与提交序号推进，短播至相对时钟 15 秒 |
| `quick-switch` | 新进程一次导入十份，逐份满足相同的短观察条件后切换 |
| `full-playback` | 新进程一次导入十份，前八场 1× 自然到尾并提交本场尾帧，同进程进入 9、10 做短观察。删除 `naturalCount` 后每轮全部自然播完 |
| `manual` | 等待真实界面操作，保留导入、身份、实际场景和采样记录。没有自动选场或结束断言，可用 `stop` 收尾 |

`replays` 中的 ID 和摘要必须唯一。清单内路径、`runRoot` 与 `internalBuild` 相对于配置文件解析。沿用 FileDrop 的扩展名、文件数、单个大小和总量限制。UI 会排序，执行器按每个实际 File 计算摘要，与解析成功的 `sourceId` 建立映射，再独立核对 3D 解析器的 `observedReplaySha256`。单场的 `replay-001` 和批次的 `replay-009` 可以是同一回放，跨组以完整摘要匹配。重复播放用 `order` 重复引用，`rounds` 重复整个顺序。50 场可按需配置，提前检查磁盘空间和观测预算。

## 任务控制与隔离

```powershell
$cli = 'desktop/windows/testing/cli.mjs'
$run = Join-Path "$root\runs" '<runId>'
node $cli status --run $run
node $cli pause --run $run
node $cli resume --run $run
node $cli stop --run $run
```

- `status` 读取原子快照，`ageMs` 与 `stale` 用于识别过期记录。控制命令可附 `--command-id <UUID>` 重放查询同一确认。`accepted` 表示收到，`applied` 表示动作已应用，终止后的资源回收仍要看任务终态。
- 暂停会停止播放时钟和新场调度，网络、加载保护、系统采样及独立心跳继续。启动、加载、无进展、心跳和退出分别受 `timeouts` 控制。默认加载总限时 180 秒，应用自身还有 120 秒无进展保护。播放上限默认按实际时长除以倍速后取两倍再加 60 秒，可用 `playbackHardMs` 覆盖。
- `0` 表示达到目标，`1` 表示失败、停滞、崩溃或证据不完整，`2` 表示配置、环境或必要能力不足，`3` 表示主动停止。`completed-degraded` 表示已播到目标且有降级，`failOnDegraded: true` 可要求无降级。`requiredCapabilities` 可要求 `gpuMemory`、`hardwareRenderer`、`jsHeap` 或 `privateCommit`。
- 降级与工作台的 `assetDegraded` 状态一致。只有可选资源问题时，`scene.assetWarning` 将问题保留在报告中，不触发降级判定。实际降级仍会产生 `scene.degraded`，交互测试核对页面提示。
- `foreground` 为普通可见窗口，`background` 用 `showInactive` 且不可聚焦，`offscreen` 无系统窗口，帧率上限 60。`continuous-test` 在内部实例关闭后台节流并保持当前 3D 面板活动，有窗口时另启用 [Chromium 的遮挡调度测试开关](https://chromium.googlesource.com/chromium/src/%2B/refs/heads/main/ui/base/ui_base_switches.h) `disable-backgrounding-occluded-windows`。`product-default` 保留原有策略。原生可见、最小化、焦点、DOM 可见性、渲染循环回调和真实帧提交分别记录，遮挡未知。测试不发系统鼠标或键盘事件。
- 长测时可以在其他应用中工作，建议让后台测试窗口保持打开，避免主动最小化。实测最小化后即使页面仍报告可见，时钟也可能明显放慢。
- 外部监督器使用仅当前用户可访问的运行目录和随机认证管道。辅助程序先挂起新进程，加入本次匿名 Windows Job 后再恢复。持有者监视监督器句柄及控制通道，异常退出时关闭唯一 Job 句柄。常规收尾先停止调度并释放业务资源。不会按进程名批量结束程序。
- 每次生成新的 `profile`、缓存、日志、崩溃和临时目录。`cacheMiB` 设置 Chromium 磁盘缓存预算，`telemetryMiB` 默认 256 MiB，另外保留有限的终态写入空间。系统文件缓存、CDN、驱动缓存和系统写入不在控制范围。自定义协议资产使用 `no-store`，网页磁盘写队列不适用。
- 内部桥只向本窗口的受信主页面提供清单文件。仅已核对的本地文件获得 3D 能力，认证依旧为未登录，网络与资产可用性检查照常执行。拒绝业务写入，不复制普通用户令牌。使用真实资产代理会产生正常的只读资产下载流量。

## 诊断与复算

```powershell
node $cli report --input $run
node $cli report --input $run --verify
node $cli report --input $run --out "$root\share"
node $cli report --compare $singleRun $quickRun $fullRun --out "$root\comparison"
```

最后一条的三个变量是三次运行各自的 `dir`。报告生成器只读本地原始材料，无需启动 Electron、联网或开启服务。`--verify` 从事件和采样重新计算再与已有汇总比对。进程异常退出后仍可生成部分报告，序号缺口、尾行截断或终态缺失会让报告命令返回非零。若修改分析算法，请在新目录复算并保留原始报告。

| 文件 | 内容 |
| --- | --- |
| `manifest.json` | 构建、输入别名、场景参数、环境和预算 |
| `events.ndjson` | 带 producer 序号、单调时钟、UTC 和接收时间的事件，含对时误差、原生状态、版本、加载、请求与播放 |
| `process-samples.ndjson` | 本次进程树的 PID、创建时间、角色、私有提交、工作集、各 LUID 的 GPU 读数与不可用原因 |
| `render-samples.ndjson` | 已实际提交的帧序号、单调毫秒、相对播放秒数和帧间隔毫秒，按块追加 |
| `summary.json`、`per-scene.csv`、`requests.csv`、`report.html` | 脱敏汇总、逐场数据、分次请求和离线报告。对照组额外生成 `comparison.json` |

时间线按各来源自己的单调时钟计算；`queuedAt` 和 `parseStartAt/parseEndAt` 属于 renderer，`startedAt/headersAt/firstByteAt/lastByteAt/bodyCompleteAt` 属于 host。跨时钟对齐使用 `clock.mapping`。同一请求的原生与系统回退有不同编号，路径只保留公开资产相对部分。并行阶段耗时不能累加成加载总耗时。

汇总算法 v2 使用同一 renderer 的单调时间。首帧取提交记录的 `lastRenderAt`，首个有效画面取首份有效摘要对应的 `capturedAt`，各自减去选场请求时刻。一次提交就取得有效画面时，两者可以相同。首份有效画面的采集时间缺失、早于本场提交或晚于事件发出时，首画面耗时留空并标记证据不足。哈希计算与读回耗时单列为 `firstProbeMs`，不会把异步完成通知时间计入加载。

回放实际时长是 `END − START`。等待解析定案后以工作台实际采用的 canonical、scene 或 stream 范围起播，时间跳变、重载和中途跳转不能计作完整播放。只在真实 WebGL 提交之后低频缩小 3D 画布到 32×24 并计算摘要，HUD 不参与。相同画面本身不足以判定死锁。`passive` 不开启 PERF 或额外渲染。`detailed` 启用现有详细分析并保留 [5,15) 秒的 CPU、上传和 GPU 计时，可能改变空闲绘制。GPU 分项和仅代表被计时的渲染阶段。

稳定窗口按相对回放时钟 [5,15) 秒分桶。每项覆盖率至少 80%，系统指标至少三个有效样本，按最近秩法取分位数。短窗、暂停、跳转和采样缺口会限制可比性。用有效提交间隔总时长计算 FPS，≥50 与 ≥100 毫秒的长帧另列分母。记录全场采样峰值和结束前最近有效值。切场后约两秒的读数可能已覆盖下一场加载，报告会标明。

工作集可能重复计算共享页。GPU 指标使用 GPU 进程在各适配器上的归属计数，完整进程明细见原始记录。JS 堆只覆盖当前 renderer 的 `performance.memory`，纹理和几何体是数量。缺失读数一律留空或为 `null`。硬件、画质、相机、分辨率、资产、缓存或运行模式不一致时分别看结果。单轮增长只能作为进一步排查的线索。

## 短故障测试

以单场第 9 份为例，在配置中加入下列字段，构建代理会在这次实例内拦住精确匹配的请求。加载总限时可缩短为 `18500` 毫秒。先从正常记录核对路径，若资产版本变化导致未命中，按测试设置失败处理。

```json
{
  "fault": {
    "kind": "body-stalled",
    "selectionId": 1,
    "attempt": 1,
    "assetPath": "/map/amigosville/scenery.glb"
  }
}
```

`headers-pending` 在响应头前停住，原生请求与系统回退分别记录。`body-stalled` 返回响应头和少量字节后挂起。`fail-once` 只让一次请求返回 503。`process-exit`、`missing-metric` 和 `minimize` 不填 `assetPath`，依次用于退出当前 renderer、缺失显存读数以及复测最小化行为。检查应用默认隐藏策略时设置 `activityPolicy: "product-default"`。故障组不并入正常性能统计。

**分享前只使用新的 `--out` 目录并复核内容。** 禁止把整个运行目录打包。`input-map.private.json` 含原始路径，`task.private.json` 含本次控制凭据，profile、截图、崩溃文件和原始日志均留在本机。公开样本的实测结果和限制见[验收记录](../research/testing/windows-automation/verification.md)。

## Playwright 界面交互验证

按上方准备步骤构建内部客户端。短测试直接使用仓库中的公开清单第 3 份和第 5 份，无需下载其余八份。首次运行建议选择新的输出目录。

```powershell
npm --prefix desktop/windows run test:e2e -- --build "$root\internal" --out "$root\ui" --suite replay
npm --prefix desktop/windows run test:e2e -- --build "$root\internal" --out "$root\p2-ui" --suite p2 --software
```

默认 `--suite all` 顺序执行回放和 P2，每例重新创建工作进程、客户端和用户目录。追加 `--case startup` 可单跑启动预检，其他用例使用同名参数。追加 `--software` 与普通 Windows CI 的配置一致。3D 画布仍由 SwiftShader 执行 WebGL，窗口另用软件合成，减少加载阶段的 CPU 争用。启动契约核对 `gpuCompositingDisabled`，每次实景播放核对实际渲染器包含 SwiftShader。普通客户端、硬件测试及独立连播不加这个窗口合成开关。软件渲染只验证功能。


P2 的十个 UI 用例可用 `--suite p2 --case <名称>` 单独复跑。

| 场景 | 用例 |
| --- | --- |
| 批量解析 | `batch-success`、`batch-mixed`、`batch-invalid`、`batch-cancel`。取消等 WASM 已初始化再触发，并验证回到空状态及同进程重导入 |
| 装甲 | `armor-config-switch`、`armor-loading-switch`。校验原位换配置和延迟加载中切车 |
| 地图 | `map-switch`、`map-recovery`。分别验证旧地图取消和必需资源失败后恢复 |
| 版本比较 | `compare-details`、`compare-retry`。合成输入触发真实计算，后者检查单侧 404 后重试 |

下表为 `--suite replay` 的 v1 用例。

显式请求软件渲染的交互任务仍采集进程树、内存和实际画面，不轮询物理显存，原始读数记为 `null`，原因是 `software-requested`。硬件交互和独立连播仍逐次读取可用的 GPU 计数器。

软件渲染下，点击场次选项和确认选中值共用 60 秒上限。失败材料中的 `select` 表示点击尚未返回，`select-value` 表示已经返回并开始核对选中值。每次操作只点击一次。进入 3D 的模式点击、等待自动加载或手动开始、必要的开始点击共同使用另一份 60 秒预算。阶段依次标记为 `open-3d`、`wait-3d-start`、`click-3d-start`（仅手动时）和 `selection-identity`。看到本次目标输入的加载请求就直接核验身份。软件模式下若进入 3D 的点击回执超时，仅在动作游标之后、原预算内取得唯一目标的请求、提交、实测摘要三条有序同场记录，且没有取消、加载失败或证据中断时，才继续核对选场和 3D 模式实际选中状态。`result.json` 的 `modeClick` 保留超时及对应序号。不会再次点击，也不会仅凭回执超时判定切换成功。故障用例随后进入 `fault-hit`。软件渲染下，暂停和恢复也各自给单次点击与按钮标签确认共用 60 秒，记录点击、标签和时钟阶段。暂停必须有两次同场心跳证实时钟不变，恢复必须看到同场时钟继续前进。播放身份、首帧、时钟和退出检查仍按各自的证据判定。

| 用例 | 必须观察到的结果 |
| --- | --- |
| `startup` | 包内主窗口、入口文件、独立 profile、文件控件、未登录状态、窄桥接、截图、回环监听及关闭 |
| `worker-exit` | 启动契约已核对后主动退出 Playwright worker。Job 助手先报告退出码，等待监督器确认后才关闭 Job 并回收进程。助手回送带同一退出码的确认记录，确认上限为 5 秒，超时仍关闭 Job 并记为证据缺失。外层核对本次 runId、worker PID、非零退出、Job 关闭和监听消失 |
| `import-and-play` | 点击选择文件按钮，经 HTML filechooser 导入两份回放，选择场次，切换 3D，核对画面和时钟，再点击暂停、恢复 |
| `select-while-loading` | 第一场场景请求停在响应头前时点击另一场。旧会话取消，同一逻辑请求释放一次，第二场身份、地图、时钟、画面持续正确 |
| `cancel-and-reopen` | 加载时打开文件管理并确认清空，然后重新导入和选场，等待新会话播放 |
| `failure-and-retry` | 故障只命中一次。场景正文停止推进，等待产品自身的 120 秒保护触发阻断错误，通过界面重试并核对恢复 |
| `degraded-retry` | 一次 HTTP 503 使可降级资源失败。先验证仍能播放，再展开降级详情、重试资源并确认请求恢复 |
| `quality-apply` | 在真实设置中由 low 改到 mid 并保存，核对 UI、渲染器配置、分辨率策略、新场景代次和画面 |
| `timeout-evidence` | 原生请求超时后系统回退仍在等响应头，保存对应请求编号、阶段、局部截图和诊断材料 |

表中的回放测试以 `manual` 模式运行。真实控件产生动作，断言从点击前记录的事件位置向后查找，核对输入、来源、实际解析摘要、尝试、场景代次、真实地图下载与解码、时钟和提交序号。清空后界面可能保留 3D 模式，此时直接以重新选场的点击为准。无账户的本地实例通常会自动起播；如果显示开始按钮，则通过按钮启动。

使用 `@playwright/test` 的 [Electron 接口](https://playwright.dev/docs/api/class-electron) 和已校验的发行 Electron。启动入口必须为 `npm run test:e2e`，由监督器先将测试进程纳入 Windows Job。Playwright 的启动器进程和 Electron 主进程可能不同，结合宿主握手、PID 与创建时间核实采样归属。仅内部交互测试允许临时回环调试连接。普通包不依赖 Playwright，不对安装向导或原生文件对话框作本套测试的覆盖声明。

`runs/<runId>` 保存私有原始材料。`evidence/<case>/<runId>` 是按清单导出的验收材料，包含 `result.json`、启动契约、脱敏汇总、离线报告和安全区域的截图。失败时 `failure.json` 提供事件时刻、场次、尝试、错误分类、有限日志类别及截图或不可用原因。默认禁用 trace、视频和全窗口截图。CI 只上传 `evidence`，保留七天。

### 复核切场

`--case select-while-loading` 让第 3 份的 `/map/rift/scenery.glb` 停在响应头，随后通过控件选择第 5 份。可另加一轮 `--case select-after-ready` 作无注入对照，第 3 份实景播放通过后才切换。后者不进入默认九项套件。两者都核对新场 `plant` 的地图下载、解码、真实提交和画面。旧场按完整身份匹配，取消后的发布按渲染器序号核对。仅在无注入对照中，已通过播放验证的旧场允许在选场动作后恢复时间范围并立即撤销。要同时取得 ready 阶段撤销与会话取消两条记录，期间不得出现新的播放进度、提交或跳转。仅对已命中的受控故障跨原生与系统传输保留取消能力，释放来源见 `faultStatus.source`。宿主按场释放不能证明其他请求也已被产品取消。

两种切场都使用独立的新 profile。动作前核对启动时的资产版本，成功后、发起关闭前，通过相同页面只读复查默认同源 `/agent-assets/version.json`。请求禁用缓存，页面限时 6 秒，测试侧限时 8 秒。版本未知、摘要不符或请求路径中的版本冲突会阻止通过。首尾一致只能排查版本漂移，操作系统、驱动及 CDN 缓存不受控制。

- `clock-progress` 在确认画面后用渲染器单调时钟定界。30 秒内，同一场、同一时间范围需要基线和两次回放时间、提交序号同时递增的观测。重复记录不计进展。基线和末点最大年龄为 `progressIdleMs`，默认 30 秒。暂停、跳转、重置或范围变化会中断验证。
- `clock-label` 另有 15 秒。校验原始进度末点年龄时，同一次页面读取也取可见时钟的显示值。若左值已前进，直接用紧邻读取时刻的两条同场观测核对，避免重复定位控件。以初始左值 n 为准，实际时间达到 n + 0.5 秒后，左值必须前进并落在读取前后两次观测的舍入范围内，右值须符合总时长。选中值和场景环境分别见 `selected-value`、`scene-environment`。
- 先读 `result.json` 的 `primaryFailure`、`diagnosis`、`faultStatus` 和各场 `selections`。例如解析超时会保留 `LOAD_TIMEOUT`，另列故障未命中。失败快照截到首次失败信号或抛出断言时已读的位置，按渲染器序号区分同批后续进度，后续推进、加载错误和清理单列在 `afterFailure`。原因未定仍会失败。预期异常用例另核对异常种类和退出条件。
- 从离线报告打开 `interaction.ndjson`。这是白名单摘录，保留关键事件与至多 128 条近期样本，总计不超过 256 KiB。`sourceGap` 表示原始记录有缺口，`projectionOmitted` 和 `budgetDropped` 分别统计筛选与预算省略，`essentialAnchorMissing` 会阻止通过。摘录的序号允许跳跃，完整复算仍使用私有目录。旧报告不补造新字段。

交互测试需要用当前版本重新构建内部包。每次采样都检查 Job 成员和创建时间。只有全部进程身份保持一致，交互任务才复用已核对的父子关系。成员变化时重新查询，身份不可确认时不提供完整合计。内存和启用的 GPU 读数仍逐次采集。

软件渲染交互在渲染器时钟映射就绪后开始进程采样，避免首个样本早于时钟基准。Windows 采样器对每个已确定归属的成员，在同一只读查询句柄上核验创建时间并读取私有提交和工作集。创建时间不符或读取失败的样本不提供完整合计。采样使用 Windows 进程快照，仅提取本次 Job 内的父子关系，再从已握手的 Electron 主进程向下确定统计范围。子进程角色来自宿主心跳，PID 与创建时间同时匹配才采用。尚未收到对应心跳时角色记为 `unknown`，仍按实际进程树计入内存。硬件交互和常规连播保留 CIM 查询。

`process-samples.ndjson` 中的 `topologySource` 区分软件交互快照 `job-snapshot`、现场查询 `cim` 与复用 `verified-members`。`result.json` 的 `topology` 分别汇总为 `jobSnapshots`、`queried`、`reused`，另用 `incomplete` 统计无法提供完整合计的样本数。

软件渲染交互仅将独立的 Windows 采样进程设为 `AboveNormal`。Electron 和 Playwright 的进程优先级不变，采样周期和无响应判据不变。

新版交互报告的 `sampling` 记录停止前的原因 `stopReason`、请求停止时距离上次收到样本的毫秒数 `sampleAgeAtStopMs`，以及已收到样本中最长的采集耗时 `maxSampleMs`。另记采样器实际优先级 `samplerPriority`、停止时距最后宿主消息的毫秒数 `hostAgeAtStopMs` 及停止前监督器相邻检查的最大间隔 `maxTickGapMs`。没有对应观测时为 `null`。最长耗时不包含未回传的采集，不能单凭它推断卡住的调用。故障注入没有命中时仍按 `fault-not-hit` 判失败，可同时查阅停止原因。旧报告没有此字段。

正常交互和受控超时完成后，监督器依次核实页面清理、Windows 最后一次采样完成和宿主退出。可在 `events.ndjson` 中查找 `cleanup.finished`、`sampler.finished` 和 `host.closing`。确认缺失或顺序错误会留下诊断缺口。Job 关闭后，监督器再检查 Electron 的回环监听已经消失。查询失败同样会使测试失败。

故障用例按预期证据判定。`worker-exit` 的受测任务记录为 `crashed`，`timeout-evidence` 记录为 `stalled`，外层用例必须另行核实预定故障和清理结果。遇到环境不可用、断言失败、页面不支持或缺少必要证据时，命令以非零退出，保留首轮失败。常规 CI 不执行十场或五十场长测。
