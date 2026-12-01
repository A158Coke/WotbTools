# Electron 研究宿主

使用官方 Electron 45.5.0 Windows x64 归档和同一份含 pin 对应 WASM 的前端构建。脚本验证上游归档摘要，把应用和 Vite 产物一起放入 Electron 的 `resources/app`。实验目录由运行者指定，产物与原始采样可分别计算 SHA-256。[Electron 发布归档与校验和](https://github.com/electron/electron/releases/tag/v45.5.0)

```powershell
.\stage.ps1 -ElectronArchive D:\bench\electron-v45.5.0-win32-x64.zip -FrontendDist D:\bench\frontend\dist -Destination D:\bench\candidate
$env:WOTB_BENCH_PROFILES = 'D:\bench\profiles'
& D:\bench\candidate\electron.exe --bench-cdp
```

默认窗口使用 `wotbtools://app/`。本地协议提供打包的页面、Worker 和 WASM。窗口启用 sandbox、contextIsolation 和 webSecurity，拒绝新窗口和原生权限请求。每次启动会创建新的 profile。正常模式只需运行 EXE，采样时使用 `--bench-cdp` 开启回环 CDP，从进程日志取得 PID 和 `DevToolsActivePort` 路径。[Electron 自定义协议](https://www.electronjs.org/docs/latest/api/protocol)

四组比较使用同一 #728 预览服务时增加 `--bench-loopback`，该开关只允许载入 `http://127.0.0.1:5190`。此模式可比较共享场景负载。打包路由、CSP、资产跨域与真实登录要在应用协议上另行验证。关闭窗口后可以删除本轮日志中指定的专用 profile。
