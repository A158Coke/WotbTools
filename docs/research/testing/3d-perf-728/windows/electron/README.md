# Electron 研究宿主

研究宿主默认给渲染进程传入 V8 的 `--max-semi-space-size=8`，限制年轻代每个半区的容量。Worker 也在渲染进程内创建各自的堆。启动时显式传入的 `--js-flags` 优先。调整可能增加垃圾回收频率，应同时核对整进程树内存、帧时间和长帧。

从该次宿主日志取得根 PID 后，可以执行 `.\verify-renderer-heap.ps1 -RootProcessId $hostPid -ElectronExe $researchExe` 核对实际渲染子进程收到的参数。若显式指定了其他半区大小，可传 `-ExpectedMiB`。

使用官方 Electron 45.5.0 Windows x64 归档和同一份含 pin 对应 WASM 的前端构建。脚本验证上游归档摘要，把应用和 Vite 产物一起放入 Electron 的 `resources/app`。实验目录由运行者指定，产物与原始采样可分别计算 SHA-256。[Electron 发布归档与校验和](https://github.com/electron/electron/releases/tag/v45.5.0)

```powershell
.\stage.ps1 -ElectronArchive D:\bench\electron-v45.5.0-win32-x64.zip -FrontendDist D:\bench\frontend\dist -Destination D:\bench\candidate
$env:WOTB_BENCH_PROFILES = 'D:\bench\profiles'
& D:\bench\candidate\electron.exe --bench-cdp
```

打包脚本用项目的 `common/assets/icon.ico` 设置 EXE 资源和窗口图标，完成后重新计算 EXE 的 SHA-256。资源编辑器固定为 Electron rcedit v2.0.0 x64，下载后核验字节摘要。离线打包可传 `-RcEditPath` 指定同一工具。正式签名应在图标写入后进行。[rcedit 官方归档](https://github.com/electron/rcedit/releases/tag/v2.0.0)

默认窗口使用 `wotbtools://app/`。本地协议提供打包的页面、Worker 和 WASM。窗口启用 sandbox、contextIsolation 和 webSecurity，拒绝新窗口和原生权限请求。每次启动会创建新的 profile。正常模式只需运行 EXE，采样时使用 `--bench-cdp` 开启回环 CDP，从进程日志取得 PID 和 `DevToolsActivePort` 路径。[Electron 自定义协议](https://www.electronjs.org/docs/latest/api/protocol)

四组比较使用同一 #728 预览服务时增加 `--bench-loopback`，该开关只允许载入 `http://127.0.0.1:5190`。此模式可比较共享场景负载。打包路由、CSP、资产跨域与真实登录要在应用协议上另行验证。关闭窗口后可以删除本轮日志中指定的专用 profile。

后台功能复验可在 `--bench-cdp` 后追加 `--bench-offscreen`。研究宿主创建隐藏、不可聚焦的离屏窗口，跳过任务栏按钮，绘制上限为 15 FPS。日志记录窗口可见性和离屏帧率。该模式用于解析、路由、切场和画布内容核验；正式帧时间和前台稳态内存继续使用独占前台的实验条件。[Electron 离屏渲染](https://www.electronjs.org/docs/latest/tutorial/offscreen-rendering)

离屏内存观察使用同一个回环源、公开回放、跟随相机和整进程树采样器。用 `--bench-cdp --bench-loopback --bench-offscreen` 启动新宿主，保存其标准输出。然后在本目录运行以下命令。程序核对实际宿主、入口、回放、版本化地图资产、GPU、播放进度和画布；每次观测保留页面真实焦点。单独的 `offscreen-observation` 记录不参与前台区组配对。

```powershell
node ../offscreen-soak.mjs --host-log $hostLog --host-sha256 $exeHash --entry-sha256 $entryHash --out $newEvidenceDir --seconds 1800
```

`observation.json` 记录宿主与场景，`processes.csv` 和 `events.jsonl` 对齐到 UTC。完整窗口从末五分钟的逐快照进程树私有提交量计算中位数，最大允许样本间隙为 3 秒。15 秒可用于验证采集路径。
