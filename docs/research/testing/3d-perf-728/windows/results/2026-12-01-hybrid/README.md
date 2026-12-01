# Windows 双显卡同机实验

测试机运行 Windows 11 x64 build 26200，i9-14900HX，内存 34,070,192,128 字节。内屏为 2560 × 1600、240 Hz，接通电源，使用高性能电源计划。机器配备 Intel UHD Graphics（32.0.101.6881）与 NVIDIA RTX 4060 Laptop（32.0.16.1074）。当前会话的 DXGI LUID 用于对应 Windows GPU 引擎计数器，重启后需要重新枚举。[设备与制品登记](registration.json) · [DXGI 清单](dxgi-inventory.csv)

## 输入和宿主

沿用 #1150 的共享前端 `ba85801cc4b14d7e12ed1f5470fdce0b4eabf8cb`、公开的 `random-battle-example`、WASM `v0.5.4` 与资产版本 `11.22.0`。按[共享构建说明](../2026-12-01/build-inputs.md)准备前端，使用 Node 24.11.1 和 pnpm 12.15.0。此次实际加载的入口、WASM 和版本清单摘要均与上台机器一致。制品归档具有本轮自己的身份。资产通过回环只读缓存提供，浏览器每轮使用新 profile。OS 文件缓存和驱动 shader 缓存未单独清空。

- Electron 45.5.0 使用已校验的 Windows x64 归档及项目的 `stage.ps1`。记录中的 `sha256` 对应包含宿主、Chromium 与前端的未压缩 tar。EXE 字节与上一轮一致。[打包态记录](electron-packaged01.json)
- Tauri 2.13.0 使用 Rust 1.100.1、`x86_64-pc-windows-gnu` 与 MinGW-w64 GCC 16.2.0 构建。以 `TAURI_CONFIG` 指向同一份前端，执行 `cargo build --locked --release`。该目标需要 `WebView2Loader.dll`。归档命令为 `tar.exe -cf tauri.tar -C target/release wotb-tauri-probe.exe WebView2Loader.dll`。WebView2 实测版本为 158.0.4370.45。[打包态记录](tauri-packaged01.json)

两个宿主均在各自应用协议下通过公开回放解析、WebGL2、WASM 指纹、缺失模块 404、CSP 与直接访问 `/sponsor` 的检查。用于性能研究的共享前端包含 #728 认证替身。真实账户登录和更新安装另需验证。

## Web 基线

Chrome 158.0.8127.37 使用跟随相机、中画质、1× 速度、1280 × 720 CSS 视口、DPR 1，实际画布为 959 × 573。画布请求 `high-performance`，五轮有效记录的主 WebGL2 上下文都报告 Intel UHD。表中 p95 和 p99 对应 60 秒窗口的原始 rAF 间隔，按最近秩计算。[基线原始数据](web-baseline.tar.gz) · [候选评分前冻结的 Chrome 波动](chrome-noise.json)

| 有效轮次 | 间隔数 | p95（ms） | p99（ms） |
| --- | ---: | ---: | ---: |
| 1 | 10,511 | 8.4 | 12.5 |
| 2 | 10,482 | 8.4 | 12.4 |
| 3 | 10,520 | 8.4 | 12.4 |
| 4 | 10,557 | 8.4 | 12.5 |
| 5 | 10,058 | 8.5 | 12.5 |

Chrome 的五次有效 p95 最大差为 0.1 ms。第 4 轮首次采集记录了焦点中断和 rAF 截止超时，第 5 轮首次尝试记录了隐藏页面。两次失效记录均随包保留。冷预热曾因下载资产超时失败，随后使用同一公开来源预热成功。

主对照 Edge 的 Windows 用户策略 `UserDataDir` 指向日常资料目录，启动器指定的临时 profile 没有得到调试端口。依据账户配置保留要求，本机 Edge 缺测。任意三组差值只能用于本机对 Chrome 的描述性比较，无法判定相对 Edge 的发布收益。另一台 60 Hz 机器的数据独立保存在[原实验记录](../2026-12-01/README.md)。

从新的空目录展开证据包后，运行 `node <repo>/docs/research/testing/3d-perf-728/scratch/analyze.mjs` 可复算原始时间戳。基线包包含 17 个文件，SHA-256 为 `53643ca885599f178709f0bc8f3ce14a3b2c75b09f85379c0be9478553251442`。
