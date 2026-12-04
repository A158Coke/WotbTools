# Windows 基准构建与输入身份

本机在独立、干净的 checkout `ba85801cc4b14d7e12ed1f5470fdce0b4eabf8cb` 构建。这是 #1150 的修复提交。四组使用同一份构建。Node `v24.18.0`，pnpm `12.15.0`，Git `2.54.0.windows.1`。`frontend/pnpm-lock.yaml` 本机工作树字节 SHA-256 为 `fb57f651a9337edabe171765db41d392e15352f5954e6349865d3149a15ad2d5`。锁文件对应的 510 个包全部来自 pnpm store。两个同锁 checkout 通过只在临时目录存在的 junction 共用了本次安装的依赖。

进入 checkout 后，可按以下 PowerShell 命令重建。`$wasmZip` 指 `deploy/agent/source.json` 引用的 Release 附件 `wotb-replay-wasm-v0.5.4.zip`。其 SHA-256 为 `3bbef66d8a6906d53c0b6a0a9f114e1113c4173a0cd6c35d58937af440bf77aa`。本机先验证摘要，再使用项目自带 ingest 校验并展开相同的 WASM 和 JS，本次临时 checkout 复制的是这份已验证的 commit-addressed 目录。

```powershell
$pin = Get-Content deploy/agent/source.json -Raw | ConvertFrom-Json
if ((Get-FileHash -LiteralPath $wasmZip -Algorithm SHA256).Hash -ne $pin.artifact.sha256) { throw 'Incorrect WASM archive' }
python scripts/agent-wasm-artifact.py ingest $wasmZip $pin.ref $pin.artifact.release "common/assets/wasm/$($pin.ref)"
Set-Location frontend
corepack pnpm install --offline --frozen-lockfile
$env:VITE_ASSET_BASE_URL = '/__assets'
$env:WOTB_ASSET_PROXY = 'https://assets.wotbtools.com'
node ../docs/research/testing/3d-perf-728/scratch/dev-server.mjs --build
```

本次 `BUILD_COMMIT`、`SOURCE_DATE_EPOCH` 均未设置。Vite 从当前 Git checkout 读短 SHA 和提交日期。`dist/version.json` 实际写入 `buildCommit=ba85801cc`、`buildTime=2026-12-01T10:03:04.000Z`，后者为 Unix epoch `1796119384`。功能测试所用 `useAuth` / `useBusinessUserBootstrap` 是 #728 固定的浏览器测试替身。真实登录和发布包需另外验证。

工作区内归档的实际命令如下，执行目录为 #1145 worktree。Windows `tar.exe` 版本是 bsdtar 3.8.9。归档路径顺序、mtime 和文件系统元数据沿用这次构建。本次 `baseline-bundle.tar` 的精确字节摘要绑定到实测 run manifest；重新打 tar 时文件 mtime/顺序或版本差异均可能改变归档摘要。核验重建内容应比对归档内每个相对路径、字节数和 SHA-256，以及入口、Worker、WASM 的加载记录。

```powershell
tar.exe -cf tmp/baseline-bundle.tar -C tmp/baseline-1138/frontend/dist .
```

| 实测对象 | SHA-256 |
| --- | --- |
| 实测 tar 归档 | `9d0fcb86d43fd7ffc29dd735b6efe1f0fc39385ca9e5df026db3c7ca16bcd68d` |
| `assets/main-BfYLL_ZE.js` | `e2cfb7255c3b673aa2410e6df56252a83e6f63310154bb5be6389f2841a1abaf` |
| `/wasm/ac1715a55797e2bc6809c23194e98ccf7755950c/wotb_replay_wasm_bg.wasm` | `464ae43b29d7b7e252129ece96d5da12ade37e8b2cfae7a0af55f1d31f5f3f3a` |
| `common/fixtures/replays/random-battle-example.wotbreplay` | `917d99b36273805a13dbd9e7199f2e9388a39b398390c16e654b33859a661477` |
| 带 `/__assets/v/11.22.0` 前缀实际读取的 `version.json` | `39d759fb1de962abe752caa080b25ed3258992462a14c13b3353564ee211e01f` |
| 数据发布方 `content_digest` | `f2a4509aa248df248e3fbd61c51b60f46484c6487e5ede58e2d31e6e55686016` |
| Web 重复实验登记 JSON | `a93db8b08dff1ee100d32e50a0a81ca5138f4b74752ed84dfcd76fd8b7cc09e5` |

正式采集由 127.0.0.1:5190 提供以上同一 `dist`。`WOTB_ASSET_PROXY` 指向 127.0.0.1:5191 的只读公开资产缓存。缓存仅完整写入固定版本路径的成功响应，带 SHA-256 的高度场请求需与实收字节摘要一致。`tmp/public-asset-cache/asset-identities.jsonl` 留有上游 URL、大小、摘要和首次采集时间。预热后重建专用干净浏览器 profile。`/map/rift/decals.json` 是上游可复现的可选 404；主场景核验 terrain、scenery、跟随车辆与非空、持续变化的画布。没有控制 OS 文件缓存、驱动 shader 缓存、显示器亮度和温度的实验条件应保留在报告中。
