# Windows 同机实测记录

测试机为 Windows 11 x64 build 26200，Core Ultra 5 225H，内存 33,816,190,976 字节，Intel Arc 130T，驱动 32.0.101.8860，屏幕 60 Hz。当前只发现一块物理 GPU。[设备清单](device.json)

## 打包态兼容性

两组均将相同前端嵌入本地应用，以同一个公开的 `random-battle-example.wotbreplay` 执行。测试核对 CDP browser 进程与实际宿主 EXE 的归属，并验证集合中该文件的解析状态为 `ready`。WebGL2、固定 WASM 指纹、CSP、缺失资源 404 和直接打开 `/sponsor` 均通过。测试前端使用 #728 的鉴权替身。[构建与输入](build-inputs.md)

| | Tauri / WebView2 | Electron |
| --- | --- | --- |
| 宿主和引擎 | Tauri 2.13.0，WebView2 158.0.4370.45 | Electron 45.5.0，Chromium 156.0.8078.109 |
| 受测页面 | `https://tauri.localhost/` | `wotbtools://app/` |
| 实际 EXE SHA-256 | `1d3b4dff067eb3f10b997ef406c7081dd8d13a08c2fb56162a983d4db9749e96` | `231ab12bb3b6dbe647855f969d282920a8544968510f6274311ba06da406a63d` |
| 实验制品 | 内嵌共享前端的 EXE，48,613,888 字节，使用系统 WebView2 | 含 Chromium 和共享前端的便携 ZIP，198,771,005 字节，SHA-256 `7a65b28aff27982b1042b2c24098354896ae1a136f321b0d026dd18aba771f59` |
| 原始结果 | [Tauri 记录](tauri-packaged.json) | [Electron 记录](electron-packaged.json) |

两种制品的分发形态和依赖不同。正式签名安装包、升级、失败恢复、真实登录和生产资产跨域各有独立的验收条件。

复验时，在专用 profile 中启动要测的宿主。Tauri 指定 `--bench`，Electron 指定 `--bench-cdp`，以对应进程给出的 PID、`DevToolsActivePort` 和受测程序摘要运行以下命令，然后关闭该窗口。

```powershell
node ../../packaged-smoke.mjs "--runtime=$runtime" "--cdp-port-file=$portFile" "--root-pid=$probePid" "--host-sha256=$exeHash" "--out=$newEvidenceFile"
```

## 渲染实验

渲染对照使用 #1150 的同一份共享前端、WASM 和资产。60 秒跟随相机、1× 播放、固定中画质、DPR 1，实测绘制缓冲为 959 × 573。Edge 是主要对照。下表为四次通过身份和前台校验的原始窗口，p95 和 p99 均为 rAF 回调间隔，取最近秩并四舍五入到 0.1 ms。[Web 基线登记](web-registration.json) · [原始记录和逐进程内存](web-evidence.tar.gz)

| 浏览器 | 轮次 | 有效间隔数 | p95 | p99 |
| --- | ---: | ---: | ---: | ---: |
| Edge | 1 | 3599 | 16.8 ms | 16.8 ms |
| Edge | 2 | 3600 | 16.8 ms | 16.8 ms |
| Chrome | 1 | 3600 | 16.8 ms | 16.8 ms |
| Chrome | 2 | 3600 | 16.8 ms | 16.9 ms |

Edge 第 3 轮失去前台，原始记录保留为失效轮。已验证的 15 秒循环覆盖定时采样、画布和进程 CSV。采集在交接时停止，已有样本不足以完成预登记的五轮 A/A 或判定桌面收益。

## 下一台机器的起点

1. 使用相同的共享源码、WASM、公开回放与资产版本，重建两个候选并登记该机实际制品摘要。按该机设备、驱动和电源条件重新采集两种浏览器的五轮 A/A；本机数据可以独立复算，不能与另一台机器的候选做配对。运行时评分前冻结噪声和非退化预算。[选型判据](../../selection-protocol.md)
2. 用同一套驱动交错比较四组，完成常规与实际有装甲高亮的高负载场景、30 分钟循环、14 场批次和快速切场，再决定是否选型。原始 #1138 批次留在获授权设备上。复用已有批次驱动时核对每场回放摘要、正确首帧和画布。[#1138 批量切场驱动](https://github.com/A158Coke/WotbTools/blob/ba85801cc4b14d7e12ed1f5470fdce0b4eabf8cb/frontend/scripts/browser-replay-batch-lifecycle.mjs)
3. 在已授权的测试环境，用真实 Keycloak 桌面客户端和准确的 API / 资产 CORS 验证登录、刷新、退出及直接资源读取。两种本地协议的打包烟测覆盖匿名共享回放；真实 OAuth、双 GPU 选择、安装升级和恢复仍待验。选型通过后才进入单一宿主产品化和下载发布。
